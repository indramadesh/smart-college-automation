// PRD Module 08 — Fee & Finance (FR-FIN-01..05).
const express = require("express");
const rateLimit = require("express-rate-limit");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { badRequest, forbidden, notFound, conflict } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { emitToUser } = require("../../core/realtime");
const { toCsv } = require("../../core/csv");
const W = require("../wallet/wallet.service");
const F = require("./finance.service");
const reports = require("./finance.reports");
const gateway = require("./gateway");

const router = express.Router();

// Wallet-PIN guesses through fee payment are rate-limited like the wallet routes.
const pinLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    keyGenerator: (req) => `finance-pin-u${req.user.id}`,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Wait a minute." } },
});
router.use(withScope);

const STAFF = ["finance.manage", "finance.collect", "finance.read_all"];
const ANY = ["finance.read_own", ...STAFF];
const amount = z.coerce.number().int().positive().max(F.MAX_AMOUNT_PAISE);
const idemKey = z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_.:-]+$/, "Invalid idempotency key");
const page = { page: z.coerce.number().int().positive().optional(), pageSize: z.coerce.number().int().positive().max(200).optional() };
const rs = (p) => (Number(p) / 100).toFixed(2);
const csvSend = (res, name, rows, cols) => {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(toCsv(rows, cols));
};

/* ---------------- Lookups (accountants may lack academics.read) ---------------- */

router.get("/lookups", requirePermission(...STAFF), async (req, res) => {
    const [courses, years, sections, departments, heads] = await Promise.all([
        query("SELECT c.id, c.code, c.name, c.department_id, c.duration_semesters FROM courses c ORDER BY c.code"),
        query("SELECT id, name, is_current FROM academic_years ORDER BY start_date DESC"),
        query(
            `SELECT sec.id, sec.course_id, sec.academic_year_id, sec.semester, sec.name, c.code || '-S' || sec.semester || '-' || sec.name AS label,
                    (SELECT COUNT(*)::int FROM students s WHERE s.section_id = sec.id AND s.status = 'active') AS student_count
               FROM sections sec JOIN courses c ON c.id = sec.course_id ORDER BY label`
        ),
        query("SELECT id, code, name FROM departments WHERE deleted_at IS NULL ORDER BY code"),
        query("SELECT * FROM fee_heads ORDER BY category, name"),
    ]);
    ok(res, { courses: courses.rows, academicYears: years.rows, sections: sections.rows, departments: departments.rows, feeHeads: heads.rows, gatewayEnabled: gateway.isConfigured() });
});

router.get(
    "/students",
    requirePermission("finance.manage", "finance.collect"),
    validate({ query: z.object({ q: z.string().trim().min(2).max(100) }) }),
    async (req, res) => {
        const { rows } = await query(
            `SELECT s.id, s.student_code, u.full_name, c.code || '-S' || sec.semester || '-' || sec.name AS section_label
               FROM students s JOIN users u ON u.id = s.user_id LEFT JOIN sections sec ON sec.id = s.section_id LEFT JOIN courses c ON c.id = sec.course_id
              WHERE u.full_name ILIKE '%' || $1 || '%' OR s.student_code ILIKE '%' || $1 || '%' OR s.admission_no ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%'
              ORDER BY u.full_name LIMIT 20`,
            [req.validQuery.q]
        );
        ok(res, rows);
    }
);

/* ---------------- Fee heads ---------------- */

const headBody = z.object({
    code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/),
    name: nonEmpty.max(120),
    category: z.enum(["tuition", "exam", "library", "lab", "transport", "hostel", "misc"]),
    isActive: z.boolean().optional(),
});

router.get("/heads", requirePermission(...STAFF), async (req, res) => ok(res, (await query("SELECT * FROM fee_heads ORDER BY category, name")).rows));

router.post("/heads", requirePermission("finance.manage"), validate({ body: headBody }), async (req, res) => {
    const b = req.body;
    const { rows } = await query("INSERT INTO fee_heads (code, name, category, is_active) VALUES (UPPER($1), $2, $3, COALESCE($4, TRUE)) RETURNING *", [b.code, b.name, b.category, b.isActive]);
    await audit(req, { action: "finance.head.create", entity: "fee_head", entityId: rows[0].id, after: rows[0] });
    created(res, rows[0]);
});

router.patch("/heads/:id", requirePermission("finance.manage"), validate({ params: idParam, body: headBody.partial() }), async (req, res) => {
    const before = (await query("SELECT * FROM fee_heads WHERE id = $1", [req.params.id])).rows[0];
    if (!before) throw notFound("Fee head");
    const b = req.body;
    const { rows } = await query(
        "UPDATE fee_heads SET code = COALESCE(UPPER($2), code), name = COALESCE($3, name), category = COALESCE($4, category), is_active = COALESCE($5, is_active) WHERE id = $1 RETURNING *",
        [before.id, b.code ?? null, b.name ?? null, b.category ?? null, b.isActive ?? null]
    );
    await audit(req, { action: "finance.head.update", entity: "fee_head", entityId: before.id, before, after: rows[0] });
    ok(res, rows[0]);
});

/* ---------------- Fee structures ---------------- */

const structureBody = z.object({
    name: nonEmpty.max(150),
    courseId: id,
    academicYearId: id,
    semester: z.coerce.number().int().min(1).max(16),
    lateFeePerDayPaise: z.coerce.number().int().min(0).max(10000000).optional(),
    lateFeeCapPaise: z.union([z.null(), z.coerce.number().int().min(0).max(F.MAX_AMOUNT_PAISE)]).optional(),
    isActive: z.boolean().optional(),
    items: z.array(z.object({ feeHeadId: id, amountPaise: amount })).min(1).max(30),
});

async function structureView(where = "TRUE", params = []) {
    const { rows } = await query(
        `SELECT fs.*, c.code AS course_code, c.name AS course_name, ay.name AS academic_year_name,
                COALESCE((SELECT json_agg(json_build_object('id', fsi.id, 'feeHeadId', fsi.fee_head_id, 'name', fh.name, 'category', fh.category, 'amountPaise', fsi.amount_paise) ORDER BY fh.category, fh.name)
                            FROM fee_structure_items fsi JOIN fee_heads fh ON fh.id = fsi.fee_head_id WHERE fsi.structure_id = fs.id), '[]') AS items,
                (SELECT COALESCE(SUM(amount_paise), 0) FROM fee_structure_items WHERE structure_id = fs.id) AS total_paise,
                (SELECT COUNT(*)::int FROM student_fee_invoices i WHERE i.structure_id = fs.id AND i.status <> 'cancelled') AS invoice_count
           FROM fee_structures fs JOIN courses c ON c.id = fs.course_id JOIN academic_years ay ON ay.id = fs.academic_year_id
          WHERE ${where} ORDER BY ay.name DESC, c.code, fs.semester, fs.name`,
        params
    );
    return rows;
}

router.get("/structures", requirePermission(...STAFF), async (req, res) => ok(res, await structureView()));

router.get("/structures/:id", requirePermission(...STAFF), validate({ params: idParam }), async (req, res) => {
    const rows = await structureView("fs.id = $1", [req.params.id]);
    if (!rows[0]) throw notFound("Fee structure");
    ok(res, rows[0]);
});

async function writeItems(db, structureId, items) {
    const ids = items.map((i) => i.feeHeadId);
    if (new Set(ids).size !== ids.length) throw badRequest("Each fee head may appear only once");
    const found = (await db.query("SELECT id FROM fee_heads WHERE id = ANY($1)", [ids])).rows.length;
    if (found !== ids.length) throw notFound("Fee head");
    await db.query("DELETE FROM fee_structure_items WHERE structure_id = $1", [structureId]);
    for (const it of items) {
        await db.query("INSERT INTO fee_structure_items (structure_id, fee_head_id, amount_paise) VALUES ($1,$2,$3)", [structureId, it.feeHeadId, it.amountPaise]);
    }
}

router.post("/structures", requirePermission("finance.manage"), validate({ body: structureBody }), async (req, res) => {
    const b = req.body;
    const sid = await withTransaction(async (db) => {
        const { rows } = await db.query(
            `INSERT INTO fee_structures (name, course_id, academic_year_id, semester, late_fee_per_day_paise, late_fee_cap_paise, is_active, created_by)
             VALUES ($1,$2,$3,$4,COALESCE($5,0),$6,COALESCE($7,TRUE),$8) RETURNING id`,
            [b.name, b.courseId, b.academicYearId, b.semester, b.lateFeePerDayPaise, b.lateFeeCapPaise ?? null, b.isActive, req.user.id]
        );
        await writeItems(db, rows[0].id, b.items);
        await audit(req, { action: "finance.structure.create", entity: "fee_structure", entityId: rows[0].id, after: b }, db);
        return rows[0].id;
    });
    created(res, (await structureView("fs.id = $1", [sid]))[0]);
});

// Editing a structure never changes invoices already generated (they keep a snapshot of their line items).
router.put("/structures/:id", requirePermission("finance.manage"), validate({ params: idParam, body: structureBody }), async (req, res) => {
    const b = req.body;
    await withTransaction(async (db) => {
        const before = (await db.query("SELECT * FROM fee_structures WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!before) throw notFound("Fee structure");
        await db.query(
            `UPDATE fee_structures SET name = $2, course_id = $3, academic_year_id = $4, semester = $5, late_fee_per_day_paise = COALESCE($6, 0),
                    late_fee_cap_paise = $7, is_active = COALESCE($8, is_active), updated_at = NOW() WHERE id = $1`,
            [before.id, b.name, b.courseId, b.academicYearId, b.semester, b.lateFeePerDayPaise, b.lateFeeCapPaise ?? null, b.isActive]
        );
        await writeItems(db, before.id, b.items);
        await audit(req, { action: "finance.structure.update", entity: "fee_structure", entityId: before.id, before, after: b }, db);
    });
    ok(res, (await structureView("fs.id = $1", [req.params.id]))[0]);
});

router.delete("/structures/:id", requirePermission("finance.manage"), validate({ params: idParam }), async (req, res) => {
    const used = await query("SELECT 1 FROM student_fee_invoices WHERE structure_id = $1 LIMIT 1", [req.params.id]);
    if (used.rowCount) throw conflict("Invoices were generated from this structure. Deactivate it instead");
    const r = await query("DELETE FROM fee_structures WHERE id = $1 RETURNING *", [req.params.id]);
    if (!r.rowCount) throw notFound("Fee structure");
    await audit(req, { action: "finance.structure.delete", entity: "fee_structure", entityId: req.params.id, before: r.rows[0] });
    ok(res, { deleted: true });
});

/* ---------------- Invoices ---------------- */

async function notifyNewInvoices(studentIds, title, dueDate) {
    for (const sid of studentIds) {
        const audience = await F.studentAudience([sid]);
        notifyUsers(audience, { type: "fee", title: `New fee invoice: ${title}`, body: `Due by ${dueDate}`, link: "/fees" });
    }
}

router.post(
    "/invoices/generate",
    requirePermission("finance.manage"),
    validate({
        body: z.object({
            structureId: id,
            sectionId: id.optional(),
            studentIds: z.array(id).max(5000).optional(),
            dueDate: dateStr,
            issueDate: dateStr.optional(),
            title: z.string().trim().max(200).optional(),
        }),
    }),
    async (req, res) => {
        const r = await withTransaction(async (db) => {
            const out = await F.generateInvoices(db, req, req.body);
            await audit(req, { action: "finance.invoice.generate", entity: "fee_structure", entityId: req.body.structureId, after: { ...req.body, created: out.createdCount } }, db);
            return out;
        });
        notifyNewInvoices(r.created.map((c) => c.studentId), req.body.title || r.structure.name, req.body.dueDate);
        created(res, { createdCount: r.createdCount, skippedExisting: r.skippedExisting, grossPaise: r.gross, invoiceIds: r.created.map((c) => c.invoiceId) });
    }
);

router.post(
    "/invoices",
    requirePermission("finance.manage"),
    validate({
        body: z.object({
            studentId: id,
            title: nonEmpty.max(200),
            dueDate: dateStr,
            issueDate: dateStr.optional(),
            lateFeePerDayPaise: z.coerce.number().int().min(0).max(10000000).optional(),
            lateFeeCapPaise: z.coerce.number().int().min(0).max(F.MAX_AMOUNT_PAISE).optional(),
            items: z.array(z.object({ feeHeadId: id.optional(), description: z.string().trim().max(200).optional(), amountPaise: amount })).min(1).max(30),
        }),
    }),
    async (req, res) => {
        const invId = await withTransaction(async (db) => {
            const i = await F.createAdhocInvoice(db, req, req.body);
            await audit(req, { action: "finance.invoice.create", entity: "invoice", entityId: i, after: req.body }, db);
            return i;
        });
        notifyNewInvoices([req.body.studentId], req.body.title, req.body.dueDate);
        created(res, await F.getInvoice(invId));
    }
);

const invoiceQuery = z.object({
    status: z.enum(["unpaid", "partial", "paid", "overdue", "cancelled", "outstanding"]).optional(),
    studentId: id.optional(),
    sectionId: id.optional(),
    departmentId: id.optional(),
    structureId: id.optional(),
    search: z.string().trim().max(100).optional(),
    ...page,
});

router.get("/invoices", requirePermission(...ANY), validate({ query: invoiceQuery }), async (req, res) => {
    const q = req.validQuery;
    const pg = paginate(q);
    const params = [];
    const conds = [F.scopeSql(req, "s", params)];
    const add = (sql, v) => {
        params.push(v);
        conds.push(sql.replace("?", `$${params.length}`));
    };
    if (q.status === "outstanding") conds.push("i.status IN ('unpaid','partial')");
    else if (q.status) add("calc.display_status = ?", q.status);
    if (q.studentId) add("i.student_id = ?", q.studentId);
    if (q.sectionId) add("s.section_id = ?", q.sectionId);
    if (q.departmentId) add("s.department_id = ?", q.departmentId);
    if (q.structureId) add("i.structure_id = ?", q.structureId);
    if (q.search) {
        params.push(q.search);
        const n = `$${params.length}`;
        conds.push(`(u.full_name ILIKE '%' || ${n} || '%' OR s.student_code ILIKE '%' || ${n} || '%' OR i.invoice_no ILIKE '%' || ${n} || '%')`);
    }
    const where = conds.join(" AND ");
    const total = (await query(`SELECT COUNT(*)::int AS n FROM (${F.INVOICE_SELECT} WHERE ${where}) x`, params)).rows[0].n;
    const { rows } = await query(`${F.INVOICE_SELECT} WHERE ${where} ORDER BY i.due_date DESC, i.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
    ok(res, rows, pageMeta(pg, total));
});

async function invoiceDetail(req, invoiceId) {
    const inv = await F.getInvoice(invoiceId);
    await F.assertStudentAccess(req, inv.student_id);
    const [items, concessions, payments] = await Promise.all([
        query("SELECT id, fee_head_id, description, amount_paise FROM student_fee_invoice_items WHERE invoice_id = $1 ORDER BY id", [inv.id]),
        query(
            `SELECT fc.*, u.full_name AS approved_by_name FROM fee_concessions fc JOIN users u ON u.id = fc.approved_by
              WHERE fc.invoice_id = $1 ORDER BY fc.id`,
            [inv.id]
        ),
        query(
            `SELECT p.id, p.amount_paise, p.mode, p.reference, p.paid_on, p.status, p.note, p.verified_at, p.rejected_reason, p.created_at,
                    su.full_name AS submitted_by_name, vu.full_name AS verified_by_name, r.id AS receipt_id, r.receipt_no
               FROM fee_payments p LEFT JOIN users su ON su.id = p.submitted_by LEFT JOIN users vu ON vu.id = p.verified_by
               LEFT JOIN fee_receipts r ON r.payment_id = p.id
              WHERE p.invoice_id = $1 ORDER BY p.id DESC`,
            [inv.id]
        ),
    ]);
    return { ...inv, items: items.rows, concessions: concessions.rows, payments: payments.rows };
}

router.get("/invoices/:id", requirePermission(...ANY), validate({ params: idParam }), async (req, res) => ok(res, await invoiceDetail(req, req.params.id)));

router.post(
    "/invoices/:id/cancel",
    requirePermission("finance.manage"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(3).max(300) }) }),
    async (req, res) => {
        await withTransaction(async (db) => {
            const inv = await F.lockInvoice(db, req.params.id);
            if (inv.status === "cancelled") throw conflict("Invoice is already cancelled");
            if (Number(inv.paid_paise) > 0) throw conflict("An invoice with verified payments cannot be cancelled");
            const pend = await db.query("SELECT 1 FROM fee_payments WHERE invoice_id = $1 AND status = 'pending'", [inv.id]);
            if (pend.rowCount) throw conflict("Verify or reject pending payments first");
            await db.query("UPDATE student_fee_invoices SET status = 'cancelled', cancel_reason = $2, cancelled_at = NOW(), updated_at = NOW() WHERE id = $1", [inv.id, req.body.reason]);
            await audit(req, { action: "finance.invoice.cancel", entity: "invoice", entityId: inv.id, before: { status: inv.status }, after: { status: "cancelled", reason: req.body.reason } }, db);
        });
        ok(res, await F.getInvoice(req.params.id));
    }
);

router.post(
    "/invoices/:id/concessions",
    requirePermission("finance.concession"),
    validate({
        params: idParam,
        body: z
            .object({
                kind: z.enum(["concession", "scholarship", "waiver"]),
                basis: z.enum(["amount", "percent"]),
                amountPaise: amount.optional(),
                percent: z.coerce.number().positive().max(100).optional(),
                reason: z.string().trim().min(3).max(500),
            })
            .refine((b) => (b.basis === "amount" ? b.amountPaise : b.percent), { message: "Provide amountPaise or percent matching the basis" }),
    }),
    async (req, res) => {
        const r = await withTransaction(async (db) => {
            const out = await F.addConcession(db, req, req.params.id, req.body);
            await audit(req, { action: "finance.concession.create", entity: "invoice", entityId: out.invoice.id, before: { concessionPaise: out.before.concession_paise }, after: out.concession }, db);
            return out;
        });
        notifyUsers(await F.studentAudience([r.invoice.student_id]), {
            type: "fee", title: `${r.concession.kind === "scholarship" ? "Scholarship" : "Concession"} applied: ${F.rupees(r.concession.amount_paise)}`,
            body: `${r.invoice.invoice_no} · ${r.concession.reason}`, link: "/fees",
        });
        created(res, r.concession);
    }
);

/* ---------------- Payments ---------------- */

const MODES_STAFF = ["cash", "upi", "bank_transfer", "cheque", "card"];

async function afterPayment(req, r) {
    if (r.replayed) return;
    const inv = await F.getInvoice(r.invoice.id);
    notifyUsers(await F.studentAudience([inv.student_id]), {
        type: "fee", title: `Payment received: ${F.rupees(r.payment.amount_paise)}`,
        body: `${inv.invoice_no} · receipt ${r.receipt.receipt_no} · balance ${F.rupees(inv.balance_paise)}`, link: `/fees/receipts/${r.receipt.id}`,
    });
}

const paymentOut = async (r) => ({ payment: r.payment, receipt: r.receipt, invoice: await F.getInvoice(r.invoice.id), replayed: !!r.replayed });

router.post(
    "/invoices/:id/payments",
    requirePermission("finance.collect"),
    validate({
        params: idParam,
        body: z.object({
            amountPaise: amount,
            mode: z.enum(MODES_STAFF),
            reference: z.string().trim().max(100).optional(),
            paidOn: dateStr.optional(),
            note: z.string().trim().max(300).optional(),
            idempotencyKey: idemKey.optional(),
        }),
    }),
    async (req, res) => {
        const b = req.body;
        if (b.mode !== "cash" && !b.reference) throw badRequest("A reference (UPI / cheque / transaction no.) is required for non-cash payments");
        const r = await withTransaction(async (db) => {
            const out = await F.recordPayment(db, req, req.params.id, b);
            if (!out.replayed) await audit(req, { action: "finance.payment.record", entity: "fee_payment", entityId: out.payment.id, after: { ...b, receiptNo: out.receipt.receipt_no } }, db);
            return out;
        });
        await afterPayment(req, r);
        created(res, await paymentOut(r));
    }
);

router.post(
    "/invoices/:id/pay-wallet",
    requirePermission("finance.read_own"),
    pinLimiter,
    validate({ params: idParam, body: z.object({ amountPaise: amount, pin: z.string().max(6), idempotencyKey: idemKey }) }),
    async (req, res) => {
        const inv0 = (await query("SELECT i.student_id, s.user_id FROM student_fee_invoices i JOIN students s ON s.id = i.student_id WHERE i.id = $1", [req.params.id])).rows[0];
        if (!inv0) throw notFound("Invoice");
        if (!(req.scope.studentId === inv0.student_id || req.scope.childStudentIds.includes(inv0.student_id))) throw forbidden("You can pay only your own (or your child's) invoices");
        // The wallet holder's PIN authorizes the debit (attempt counters persist even if the payment fails).
        await W.verifyPin(inv0.user_id, req.body.pin);
        const r = await withTransaction(async (db) => {
            const out = await F.payFromWallet(db, req, req.params.id, req.body);
            if (!out.replayed) await audit(req, { action: "finance.payment.wallet", entity: "fee_payment", entityId: out.payment.id, after: { amountPaise: req.body.amountPaise, walletTxnId: out.payment.wallet_txn_id, receiptNo: out.receipt.receipt_no } }, db);
            return out;
        });
        await afterPayment(req, r);
        if (!r.replayed) emitToUser(inv0.user_id, "wallet:updated", {});
        created(res, await paymentOut(r));
    }
);

router.post(
    "/invoices/:id/submit-payment",
    requirePermission("finance.read_own"),
    validate({
        params: idParam,
        body: z.object({
            amountPaise: amount,
            mode: z.enum(["upi", "bank_transfer"]).default("upi"),
            reference: z.string().trim().min(6).max(100),
            paidOn: dateStr,
            note: z.string().trim().max(300).optional(),
        }),
    }),
    async (req, res) => {
        const inv0 = (await query("SELECT student_id FROM student_fee_invoices WHERE id = $1", [req.params.id])).rows[0];
        if (!inv0) throw notFound("Invoice");
        if (!(req.scope.studentId === inv0.student_id || req.scope.childStudentIds.includes(inv0.student_id))) throw forbidden("You can submit payments only for your own (or your child's) invoices");
        const p = await withTransaction(async (db) => {
            const out = await F.submitPayment(db, req, req.params.id, req.body);
            await audit(req, { action: "finance.payment.submit", entity: "fee_payment", entityId: out.id, after: req.body }, db);
            return out;
        });
        notifyUsers(await F.usersWithPermission("finance.collect"), {
            type: "fee", title: "Payment awaiting verification", body: `${F.rupees(p.amount_paise)} · ${p.mode.toUpperCase()} ref ${p.reference}`, link: "/fees?tab=pending",
        });
        created(res, p);
    }
);

// Payment gateway hook — NOT integrated (see gateway.js). Returns 501 until a provider is wired in.
router.post("/invoices/:id/pay-online", requirePermission("finance.read_own"), validate({ params: idParam }), async (req, res) => {
    const inv = await F.getInvoice(req.params.id);
    await F.assertStudentAccess(req, inv.student_id);
    ok(res, await gateway.createOrder(inv, Number(inv.balance_paise)));
});

router.get(
    "/payments",
    requirePermission(...STAFF),
    validate({ query: z.object({ status: z.enum(["pending", "verified", "rejected"]).optional(), mode: z.string().max(20).optional(), ...page }) }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [q.status || null, q.mode || null];
        const where = `($1::text IS NULL OR p.status = $1) AND ($2::text IS NULL OR p.mode = $2) AND ${F.scopeSql(req, "s", params)}`;
        const total = (await query(`SELECT COUNT(*)::int n FROM fee_payments p JOIN students s ON s.id = p.student_id WHERE ${where}`, params)).rows[0].n;
        const { rows } = await query(
            `SELECT p.*, i.invoice_no, i.title AS invoice_title, s.student_code, u.full_name AS student_name, su.full_name AS submitted_by_name,
                    r.id AS receipt_id, r.receipt_no
               FROM fee_payments p JOIN student_fee_invoices i ON i.id = p.invoice_id JOIN students s ON s.id = p.student_id
               JOIN users u ON u.id = s.user_id LEFT JOIN users su ON su.id = p.submitted_by LEFT JOIN fee_receipts r ON r.payment_id = p.id
              WHERE ${where} ORDER BY p.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`,
            params
        );
        ok(res, rows, pageMeta(pg, total));
    }
);

router.post("/payments/:id/verify", requirePermission("finance.collect"), validate({ params: idParam }), async (req, res) => {
    const r = await withTransaction(async (db) => {
        const out = await F.verifyPending(db, req, req.params.id);
        await audit(req, { action: "finance.payment.verify", entity: "fee_payment", entityId: out.payment.id, after: { status: "verified", receiptNo: out.receipt.receipt_no } }, db);
        return out;
    });
    await afterPayment(req, r);
    ok(res, await paymentOut(r));
});

router.post(
    "/payments/:id/reject",
    requirePermission("finance.collect"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(3).max(300) }) }),
    async (req, res) => {
        const p = await withTransaction(async (db) => {
            const out = await F.rejectPending(db, req, req.params.id, req.body.reason);
            await audit(req, { action: "finance.payment.reject", entity: "fee_payment", entityId: out.id, after: { status: "rejected", reason: req.body.reason } }, db);
            return out;
        });
        notifyUsers(await F.studentAudience([p.student_id]), { type: "fee", title: "Payment reference rejected", body: `${p.reference}: ${req.body.reason}`, link: "/fees" });
        ok(res, p);
    }
);

/* ---------------- Receipts ---------------- */

const RECEIPT_SELECT = `
    SELECT r.id, r.receipt_no, r.amount_paise, r.issued_at, r.invoice_id, r.student_id, r.payment_id,
           p.mode, p.reference, p.paid_on, i.invoice_no, i.title AS invoice_title, i.gross_paise, i.concession_paise,
           i.late_fee_paise, i.paid_paise, (i.gross_paise - i.concession_paise + i.late_fee_paise - i.paid_paise) AS balance_after_paise,
           s.student_code, s.admission_no, u.full_name AS student_name, c.name AS course_name,
           c.code || '-S' || sec.semester || '-' || sec.name AS section_label, ay.name AS academic_year_name,
           iu.full_name AS issued_by_name
      FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id JOIN student_fee_invoices i ON i.id = r.invoice_id
      JOIN students s ON s.id = r.student_id JOIN users u ON u.id = s.user_id JOIN courses c ON c.id = s.course_id
      LEFT JOIN sections sec ON sec.id = s.section_id LEFT JOIN academic_years ay ON ay.id = i.academic_year_id
      LEFT JOIN users iu ON iu.id = r.issued_by`;

router.get("/receipts", requirePermission(...ANY), validate({ query: z.object({ studentId: id.optional(), ...page }) }), async (req, res) => {
    const q = req.validQuery;
    const pg = paginate(q);
    const params = [q.studentId || null];
    const where = `($1::bigint IS NULL OR r.student_id = $1) AND ${F.scopeSql(req, "s", params)}`;
    const total = (await query(`SELECT COUNT(*)::int n FROM fee_receipts r JOIN students s ON s.id = r.student_id WHERE ${where}`, params)).rows[0].n;
    const { rows } = await query(`${RECEIPT_SELECT} WHERE ${where} ORDER BY r.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
    ok(res, rows, pageMeta(pg, total));
});

router.get("/receipts/:id", requirePermission(...ANY), validate({ params: idParam }), async (req, res) => {
    const r = (await query(`${RECEIPT_SELECT} WHERE r.id = $1`, [req.params.id])).rows[0];
    if (!r) throw notFound("Receipt");
    await F.assertStudentAccess(req, r.student_id);
    const inst = (await query("SELECT value FROM settings WHERE key = 'institution.name'")).rows[0]?.value || "College";
    ok(res, { ...r, institutionName: inst });
});

/* ---------------- Student / parent summary ---------------- */

router.get("/my", requirePermission("finance.read_own"), async (req, res) => {
    const ids = [req.scope.studentId, ...req.scope.childStudentIds].filter(Boolean);
    if (!ids.length) return ok(res, []);
    const students = (
        await query(
            `SELECT s.id, s.user_id, s.student_code, u.full_name, c.code || '-S' || sec.semester || '-' || sec.name AS section_label
               FROM students s JOIN users u ON u.id = s.user_id LEFT JOIN sections sec ON sec.id = s.section_id LEFT JOIN courses c ON c.id = sec.course_id
              WHERE s.id = ANY($1) ORDER BY u.full_name`,
            [ids]
        )
    ).rows;
    const out = [];
    for (const st of students) {
        const invoices = (await query(`${F.INVOICE_SELECT} WHERE i.student_id = $1 ORDER BY i.due_date DESC, i.id DESC`, [st.id])).rows;
        const live = invoices.filter((i) => i.status !== "cancelled");
        const w = await query("SELECT balance_paise, status FROM wallets WHERE user_id = $1", [st.user_id]);
        out.push({
            student: st,
            invoices,
            totals: {
                duePaise: live.reduce((a, i) => a + Number(i.balance_paise), 0),
                paidPaise: live.reduce((a, i) => a + Number(i.paid_paise), 0),
                overdueCount: live.filter((i) => i.status === "overdue").length,
            },
            wallet: w.rows[0] ? { balancePaise: Number(w.rows[0].balance_paise), status: w.rows[0].status } : { balancePaise: 0, status: "active" },
            isSelf: st.id === req.scope.studentId,
        });
    }
    ok(res, out);
});

/* ---------------- Reports ---------------- */

const istToday = F.istToday;
const monthStart = () => `${istToday().slice(0, 8)}01`;

router.get(
    "/reports/collections",
    requirePermission("finance.read_all", "finance.manage", "finance.collect"),
    validate({ query: z.object({ from: dateStr.optional(), to: dateStr.optional(), departmentId: id.optional(), mode: z.enum([...MODES_STAFF, "wallet", "gateway"]).optional(), format: z.enum(["json", "csv"]).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const data = await reports.collections(req, { ...q, from: q.from || monthStart(), to: q.to || istToday() });
        if (q.format === "csv") {
            return csvSend(res, `fee-collections-${data.from}-to-${data.to}.csv`, data.payments.map((p) => ({ ...p, amount: rs(p.amount_paise), verified_on: p.verified_at ? new Date(p.verified_at).toISOString().slice(0, 10) : "" })), [
                { key: "receipt_no", label: "Receipt" }, { key: "verified_on", label: "Verified on" }, { key: "paid_on", label: "Paid on" },
                { key: "student_code", label: "Student ID" }, { key: "student_name", label: "Student" }, { key: "department_code", label: "Dept" },
                { key: "invoice_no", label: "Invoice" }, { key: "mode", label: "Mode" }, { key: "reference", label: "Reference" },
                { key: "amount", label: "Amount (INR)" }, { key: "verified_by_name", label: "Verified by" },
            ]);
        }
        ok(res, data);
    }
);

router.get(
    "/reports/outstanding",
    requirePermission("finance.read_all", "finance.manage", "finance.collect"),
    validate({ query: z.object({ departmentId: id.optional(), sectionId: id.optional(), overdueOnly: z.enum(["true", "false"]).optional(), format: z.enum(["json", "csv"]).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const data = await reports.outstanding(req, { ...q, overdueOnly: q.overdueOnly === "true" });
        if (q.format === "csv") {
            return csvSend(res, "outstanding-dues.csv", data.invoices.map((i) => ({ ...i, total: rs(i.total_due_paise), paid: rs(i.paid_paise), balance: rs(i.balance_paise), late: rs(i.late_fee_paise) })), [
                { key: "invoice_no", label: "Invoice" }, { key: "student_code", label: "Student ID" }, { key: "student_name", label: "Student" },
                { key: "department_code", label: "Dept" }, { key: "section_label", label: "Section" }, { key: "title", label: "Title" },
                { key: "due_date", label: "Due date" }, { key: "status", label: "Status" }, { key: "days_overdue", label: "Days overdue" },
                { key: "total", label: "Total due (INR)" }, { key: "late", label: "Late fee (INR)" }, { key: "paid", label: "Paid (INR)" }, { key: "balance", label: "Balance (INR)" },
            ]);
        }
        ok(res, data);
    }
);

router.get(
    "/reports/defaulters",
    requirePermission("finance.read_all", "finance.manage", "finance.collect"),
    validate({ query: z.object({ departmentId: id.optional(), minDaysOverdue: z.coerce.number().int().min(1).max(3650).optional(), format: z.enum(["json", "csv"]).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const rows = await reports.defaulters(req, q);
        if (q.format === "csv") {
            return csvSend(res, "fee-defaulters.csv", rows.map((r) => ({ ...r, overdue: rs(r.overdue_paise) })), [
                { key: "student_code", label: "Student ID" }, { key: "student_name", label: "Student" }, { key: "department_code", label: "Dept" },
                { key: "section_label", label: "Section" }, { key: "invoices", label: "Overdue invoices" }, { key: "oldest_due_date", label: "Oldest due" },
                { key: "max_days_overdue", label: "Max days overdue" }, { key: "overdue", label: "Overdue (INR)" },
            ]);
        }
        ok(res, rows);
    }
);

/* ---------------- Reminders ---------------- */

router.post(
    "/reminders",
    requirePermission("finance.collect", "finance.manage"),
    validate({ body: z.object({ force: z.boolean().optional(), includeDueWithinDays: z.coerce.number().int().min(0).max(30).optional() }) }),
    async (req, res) => {
        const { force = false, includeDueWithinDays = 0 } = req.body || {};
        // Overdue invoices (and optionally those due within N days); at most one reminder per invoice per 24h unless forced.
        const { rows } = await query(
            `SELECT x.id, x.invoice_no, x.title, x.student_id, x.balance_paise, x.due_date, x.status FROM (${F.INVOICE_SELECT}
              WHERE i.status IN ('unpaid','partial') AND calc.balance > 0
                AND i.due_date < ${F.TODAY_SQL} + $1::int
                AND ($2::boolean OR i.last_reminder_at IS NULL OR i.last_reminder_at < NOW() - INTERVAL '24 hours')) x`,
            [includeDueWithinDays + (includeDueWithinDays ? 1 : 0), force]
        );
        let notified = 0;
        for (const inv of rows) {
            const audience = await F.studentAudience([inv.student_id]);
            const overdue = inv.status === "overdue";
            notified += await notifyUsers(audience, {
                type: "fee",
                title: overdue ? `Fee overdue: ${inv.title}` : `Fee due soon: ${inv.title}`,
                body: `${inv.invoice_no} · ${F.rupees(inv.balance_paise)} ${overdue ? "was due" : "due"} on ${inv.due_date}`,
                link: "/fees",
            });
        }
        if (rows.length) await query("UPDATE student_fee_invoices SET last_reminder_at = NOW() WHERE id = ANY($1)", [rows.map((r) => r.id)]);
        await audit(req, { action: "finance.reminders", entity: "invoice", after: { invoices: rows.length, notified, force } });
        ok(res, { invoices: rows.length, notified });
    }
);

module.exports = {
    key: "finance",
    name: "Fee & Finance",
    description: "Fee structures, invoices, concessions, payments, receipts and dues reports",
    sortOrder: 62,
    basePath: "/finance",
    router,
    permissions: [
        { key: "finance.read_own", description: "View own / child's invoices and receipts; pay by wallet or submit a UPI reference" },
        { key: "finance.read_all", description: "View invoices and finance reports (within academic scope unless admin/principal)" },
        { key: "finance.manage", description: "Manage fee heads and structures; generate, create and cancel invoices" },
        { key: "finance.collect", description: "Record payments, verify or reject submitted payments, issue receipts, send due reminders" },
        { key: "finance.concession", description: "Grant concessions, scholarships and waivers on invoices" },
    ],
};
