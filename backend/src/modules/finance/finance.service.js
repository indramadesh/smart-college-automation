// Fee & Finance core (FR-FIN-01..05): invoices, late fees, concessions, payments, gap-free receipts.
// Invariants:
//   * every balance-changing write locks the invoice row (SELECT … FOR UPDATE) first, then (if needed) the wallet;
//   * paid_paise counts VERIFIED payments only (FR-FIN-03) and can never exceed the amount due (DB CHECK + code);
//   * receipt/invoice numbers come from finance_counters, locked FOR UPDATE, so they are unique and gap-free.
const { query } = require("../../db");
const { AppError, badRequest, conflict, forbidden, notFound } = require("../../core/errors");
const { assertReferenceUnused } = require("../../core/paymentRefs");
const { studentScopeSql, canAccessStudent } = require("../../core/rbac");
const { notifyUsers } = require("../../core/notify");
const wallet = require("../wallet/wallet.service");

const TZ = "Asia/Kolkata";
const TODAY_SQL = `(NOW() AT TIME ZONE '${TZ}')::date`;
const MAX_AMOUNT_PAISE = 10000000000; // ₹10 crore sanity bound
const BIGINT_MAX = "9223372036854775807";

const fail = (status, code, message) => new AppError(status, code, message);
const rupees = wallet.rupees;
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const istYear = () => Number(istToday().slice(0, 4));
const has = (req, p) => req.user.permissions.has(p);

/* ---------------- Scope ---------------- */

/** Finance staff (manage/collect) see every student; read_all follows academic scope; read_own = self + children. */
const financeAll = (req) => has(req, "finance.manage") || has(req, "finance.collect") || (has(req, "finance.read_all") && req.scope.all);

function scopeSql(req, alias, params) {
    if (financeAll(req)) return "TRUE";
    if (has(req, "finance.read_all")) return studentScopeSql(req.scope, alias, params);
    const own = [req.scope.studentId, ...req.scope.childStudentIds].filter(Boolean);
    if (!own.length || !has(req, "finance.read_own")) return "FALSE";
    params.push(own);
    return `${alias}.id = ANY($${params.length})`;
}

async function canSeeStudent(req, studentId) {
    if (financeAll(req)) return true;
    if (has(req, "finance.read_all") && (await canAccessStudent(req.scope, studentId))) return true;
    return has(req, "finance.read_own") && (req.scope.studentId === studentId || req.scope.childStudentIds.includes(studentId));
}

async function assertStudentAccess(req, studentId) {
    if (!(await canSeeStudent(req, studentId))) throw forbidden("You cannot access this student's fee records");
}

/* ---------------- Counters ---------------- */

/** Next number for a counter key, gap-free: the counter row is locked until the caller's transaction ends. */
async function nextNumber(db, key) {
    await db.query("INSERT INTO finance_counters (key, last_no) VALUES ($1, 0) ON CONFLICT (key) DO NOTHING", [key]);
    const { rows } = await db.query("SELECT last_no FROM finance_counters WHERE key = $1 FOR UPDATE", [key]);
    const n = Number(rows[0].last_no) + 1;
    await db.query("UPDATE finance_counters SET last_no = $2 WHERE key = $1", [key, n]);
    return n;
}

const pad6 = (n) => String(n).padStart(6, "0");
async function nextInvoiceNo(db) {
    const y = istYear();
    return `INV-${y}-${pad6(await nextNumber(db, `invoice:${y}`))}`;
}
async function nextReceiptNo(db) {
    const y = istYear();
    return `RCPT-${y}-${pad6(await nextNumber(db, `receipt:${y}`))}`;
}

/* ---------------- Late fee & invoice math ---------------- */

const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

/** Late fee accrued as of a date (never less than what was already charged). */
function lateFeeAsOf(inv, asOf) {
    const stored = Number(inv.late_fee_paise);
    if (!["unpaid", "partial"].includes(inv.status)) return stored;
    const days = Math.max(0, dayDiff(asOf, inv.due_date));
    let fee = Number(inv.late_fee_per_day_paise) * days;
    if (inv.late_fee_cap_paise != null) fee = Math.min(fee, Number(inv.late_fee_cap_paise));
    return Math.max(stored, fee);
}

const verifiedBalance = (inv) => Number(inv.gross_paise) - Number(inv.concession_paise) + Number(inv.late_fee_paise) - Number(inv.paid_paise);

/** SQL computing live late fee / balance / display status for alias i. */
const INVOICE_CALC = `
    CROSS JOIN LATERAL (
        SELECT CASE WHEN i.status IN ('unpaid','partial') AND ${TODAY_SQL} > i.due_date
                    THEN GREATEST(i.late_fee_paise, LEAST(COALESCE(i.late_fee_cap_paise, ${BIGINT_MAX}), i.late_fee_per_day_paise * (${TODAY_SQL} - i.due_date)))
                    ELSE i.late_fee_paise END AS late_now
    ) lf
    CROSS JOIN LATERAL (
        SELECT i.gross_paise - i.concession_paise + lf.late_now AS total_due,
               CASE WHEN i.status = 'cancelled' THEN 0 ELSE i.gross_paise - i.concession_paise + lf.late_now - i.paid_paise END AS balance,
               CASE WHEN i.status IN ('unpaid','partial') AND ${TODAY_SQL} > i.due_date THEN 'overdue' ELSE i.status END AS display_status,
               GREATEST(0, ${TODAY_SQL} - i.due_date) AS days_overdue
    ) calc`;

const INVOICE_SELECT = `
    SELECT i.id, i.invoice_no, i.student_id, i.structure_id, i.academic_year_id, i.semester, i.title, i.issue_date, i.due_date,
           i.gross_paise, i.concession_paise, lf.late_now AS late_fee_paise, i.late_fee_paise AS late_fee_charged_paise,
           i.paid_paise, calc.total_due AS total_due_paise, calc.balance AS balance_paise, i.status AS stored_status,
           calc.display_status AS status, calc.days_overdue, i.late_fee_per_day_paise, i.late_fee_cap_paise,
           i.cancel_reason, i.cancelled_at, i.last_reminder_at, i.created_at,
           (SELECT COALESCE(SUM(p.amount_paise), 0) FROM fee_payments p WHERE p.invoice_id = i.id AND p.status = 'pending') AS pending_paise,
           s.student_code, s.user_id AS student_user_id, s.department_id, s.section_id, u.full_name AS student_name,
           d.code AS department_code, c.code AS course_code,
           c.code || '-S' || sec.semester || '-' || sec.name AS section_label, ay.name AS academic_year_name
      FROM student_fee_invoices i
      JOIN students s ON s.id = i.student_id
      JOIN users u ON u.id = s.user_id
      JOIN departments d ON d.id = s.department_id
      JOIN courses c ON c.id = s.course_id
      LEFT JOIN sections sec ON sec.id = s.section_id
      LEFT JOIN academic_years ay ON ay.id = i.academic_year_id
      ${INVOICE_CALC}`;

async function getInvoice(id, db = { query }) {
    const { rows } = await db.query(`${INVOICE_SELECT} WHERE i.id = $1`, [id]);
    if (!rows[0]) throw notFound("Invoice");
    return rows[0];
}

async function lockInvoice(db, id) {
    const { rows } = await db.query("SELECT * FROM student_fee_invoices WHERE id = $1 FOR UPDATE", [id]);
    if (!rows[0]) throw notFound("Invoice");
    return rows[0];
}

/** Recompute the stored status after any change to paid / concession / late fee. */
async function refreshStatus(db, invoiceId) {
    const { rows } = await db.query(
        `UPDATE student_fee_invoices
            SET status = CASE WHEN paid_paise >= gross_paise - concession_paise + late_fee_paise THEN 'paid'
                              WHEN paid_paise > 0 THEN 'partial' ELSE 'unpaid' END,
                updated_at = NOW()
          WHERE id = $1 AND status <> 'cancelled' RETURNING *`,
        [invoiceId]
    );
    return rows[0];
}

/* ---------------- Audience helpers ---------------- */

async function studentAudience(studentIds) {
    if (!studentIds.length) return [];
    const { rows } = await query(
        `SELECT user_id FROM students WHERE id = ANY($1)
         UNION SELECT user_id FROM student_guardians WHERE student_id = ANY($1)`,
        [studentIds]
    );
    return rows.map((r) => r.user_id);
}

async function usersWithPermission(perm) {
    const { rows } = await query(
        `SELECT DISTINCT ur.user_id FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id AND r.key <> 'super_admin'
           JOIN role_permissions rp ON rp.role_id = ur.role_id
           JOIN permissions p ON p.id = rp.permission_id AND p.key = $1
           JOIN users u ON u.id = ur.user_id AND u.is_active AND u.deleted_at IS NULL`,
        [perm]
    );
    return rows.map((r) => r.user_id);
}

/* ---------------- Invoice generation ---------------- */

/**
 * Generate invoices from a structure for its course/year/semester (optionally one section or given students).
 * Idempotent: students who already have a live invoice for this structure are skipped.
 */
async function generateInvoices(db, req, { structureId, sectionId, studentIds, dueDate, issueDate, title }) {
    const st = (await db.query("SELECT * FROM fee_structures WHERE id = $1 FOR UPDATE", [structureId])).rows[0];
    if (!st) throw notFound("Fee structure");
    if (!st.is_active) throw badRequest("This fee structure is inactive");
    const items = (
        await db.query(
            `SELECT fsi.fee_head_id, fsi.amount_paise, fh.name FROM fee_structure_items fsi JOIN fee_heads fh ON fh.id = fsi.fee_head_id
              WHERE fsi.structure_id = $1 ORDER BY fh.name`,
            [structureId]
        )
    ).rows;
    if (!items.length) throw badRequest("This fee structure has no line items");
    const gross = items.reduce((s, it) => s + Number(it.amount_paise), 0);
    const issue = issueDate || istToday();
    if (dueDate < issue) throw badRequest("Due date cannot be before the issue date");

    if (sectionId) {
        const sec = (await db.query("SELECT * FROM sections WHERE id = $1", [sectionId])).rows[0];
        if (!sec) throw notFound("Section");
        if (sec.course_id !== st.course_id || sec.academic_year_id !== st.academic_year_id || sec.semester !== st.semester) {
            throw badRequest("The section does not match the structure's course, academic year and semester");
        }
    }
    const params = [st.course_id, st.academic_year_id, st.semester, structureId];
    let extra = "";
    if (sectionId) {
        params.push(sectionId);
        extra += ` AND s.section_id = $${params.length}`;
    }
    if (studentIds?.length) {
        params.push(studentIds);
        extra += ` AND s.id = ANY($${params.length})`;
    }
    const targets = (
        await db.query(
            `SELECT s.id FROM students s JOIN sections sec ON sec.id = s.section_id
              WHERE s.status = 'active' AND s.course_id = $1 AND sec.academic_year_id = $2 AND sec.semester = $3 ${extra}
                AND NOT EXISTS (SELECT 1 FROM student_fee_invoices i WHERE i.student_id = s.id AND i.structure_id = $4 AND i.status <> 'cancelled')
              ORDER BY s.student_code`,
            params
        )
    ).rows.map((r) => r.id);

    const createdIds = [];
    for (const sid of targets) {
        const no = await nextInvoiceNo(db);
        const { rows } = await db.query(
            `INSERT INTO student_fee_invoices
                (invoice_no, student_id, structure_id, academic_year_id, semester, title, issue_date, due_date, gross_paise,
                 late_fee_per_day_paise, late_fee_cap_paise, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
            [no, sid, st.id, st.academic_year_id, st.semester, title || st.name, issue, dueDate, gross,
             st.late_fee_per_day_paise, st.late_fee_cap_paise, req.user.id]
        );
        const invId = rows[0].id;
        await db.query(
            `INSERT INTO student_fee_invoice_items (invoice_id, fee_head_id, description, amount_paise)
             SELECT $1, x.fee_head_id, x.name, x.amount_paise FROM jsonb_to_recordset($2::jsonb) AS x(fee_head_id bigint, name text, amount_paise bigint)`,
            [invId, JSON.stringify(items)]
        );
        createdIds.push({ invoiceId: invId, studentId: sid });
    }
    return { structure: st, gross, created: createdIds, createdCount: createdIds.length, skippedExisting: await countExisting(db, structureId, sectionId, studentIds, createdIds.length) };
}

async function countExisting(db, structureId, sectionId, studentIds, justCreated) {
    const params = [structureId];
    let extra = "";
    if (sectionId) {
        params.push(sectionId);
        extra += ` AND s.section_id = $${params.length}`;
    }
    if (studentIds?.length) {
        params.push(studentIds);
        extra += ` AND s.id = ANY($${params.length})`;
    }
    const n = (await db.query(
        `SELECT COUNT(*)::int AS n FROM student_fee_invoices i JOIN students s ON s.id = i.student_id WHERE i.structure_id = $1 AND i.status <> 'cancelled' ${extra}`,
        params
    )).rows[0].n;
    return n - justCreated;
}

/** Ad-hoc invoice for one student (fines, misc charges). */
async function createAdhocInvoice(db, req, { studentId, title, dueDate, issueDate, items, lateFeePerDayPaise, lateFeeCapPaise }) {
    const st = (await db.query("SELECT s.id, sec.academic_year_id, sec.semester FROM students s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.id = $1", [studentId])).rows[0];
    if (!st) throw notFound("Student");
    const issue = issueDate || istToday();
    if (dueDate < issue) throw badRequest("Due date cannot be before the issue date");
    const gross = items.reduce((s, it) => s + it.amountPaise, 0);
    if (gross > MAX_AMOUNT_PAISE) throw badRequest("Invoice total is too large");
    const no = await nextInvoiceNo(db);
    const { rows } = await db.query(
        `INSERT INTO student_fee_invoices (invoice_no, student_id, academic_year_id, semester, title, issue_date, due_date, gross_paise,
                                           late_fee_per_day_paise, late_fee_cap_paise, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [no, studentId, st.academic_year_id, st.semester, title, issue, dueDate, gross, lateFeePerDayPaise || 0, lateFeeCapPaise ?? null, req.user.id]
    );
    for (const it of items) {
        const head = it.feeHeadId ? (await db.query("SELECT name FROM fee_heads WHERE id = $1", [it.feeHeadId])).rows[0] : null;
        if (it.feeHeadId && !head) throw notFound("Fee head");
        await db.query("INSERT INTO student_fee_invoice_items (invoice_id, fee_head_id, description, amount_paise) VALUES ($1,$2,$3,$4)", [
            rows[0].id, it.feeHeadId || null, it.description || head?.name || "Charge", it.amountPaise,
        ]);
    }
    return rows[0].id;
}

/* ---------------- Payments ---------------- */

/**
 * Apply a verified payment to a LOCKED invoice: charge late fee as of paidOn, reject overpayment,
 * update paid/status, issue a receipt. Returns { payment, receipt, invoice }.
 */
async function applyVerifiedPayment(db, req, inv, payment) {
    if (inv.status === "cancelled") throw fail(409, "INVOICE_CANCELLED", "This invoice is cancelled");
    const late = lateFeeAsOf(inv, payment.paid_on);
    if (late !== Number(inv.late_fee_paise)) {
        await db.query("UPDATE student_fee_invoices SET late_fee_paise = $2 WHERE id = $1", [inv.id, late]);
        inv.late_fee_paise = late;
    }
    const balance = verifiedBalance(inv);
    if (balance <= 0) throw fail(409, "ALREADY_PAID", "This invoice is already fully paid");
    // Student-submitted payments awaiting verification reserve their share, so they can never be stranded.
    const reserved = await pendingPaise(db, inv.id, payment.id);
    const available = balance - reserved;
    if (Number(payment.amount_paise) > available) {
        throw fail(
            409,
            "OVERPAYMENT",
            reserved
                ? `Amount exceeds the payable balance of ${rupees(Math.max(available, 0))} (${rupees(reserved)} is awaiting verification)`
                : `Amount exceeds the outstanding balance of ${rupees(balance)}`
        );
    }
    await db.query("UPDATE student_fee_invoices SET paid_paise = paid_paise + $2 WHERE id = $1", [inv.id, payment.amount_paise]);
    const updated = await refreshStatus(db, inv.id);
    const receiptNo = await nextReceiptNo(db);
    const receipt = (
        await db.query(
            `INSERT INTO fee_receipts (receipt_no, payment_id, invoice_id, student_id, amount_paise, issued_by)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [receiptNo, payment.id, inv.id, inv.student_id, payment.amount_paise, req.user.id]
        )
    ).rows[0];
    return { payment, receipt, invoice: updated };
}

/** Sum of payments awaiting verification on an invoice (optionally excluding one payment). */
async function pendingPaise(db, invoiceId, excludePaymentId = 0) {
    const { rows } = await db.query(
        "SELECT COALESCE(SUM(amount_paise), 0)::bigint AS s FROM fee_payments WHERE invoice_id = $1 AND status = 'pending' AND id <> $2",
        [invoiceId, excludePaymentId || 0]
    );
    return Number(rows[0].s);
}

const BACKDATE_NOTE_DAYS = 7;

/** A payment date must lie between the invoice's issue date and today; older than a week needs a reason. */
function assertPaidOn(inv, paidOn, note) {
    if (!paidOn) return;
    const today = istToday();
    if (paidOn > today) throw badRequest("Payment date cannot be in the future");
    const issued = String(inv.issue_date).slice(0, 10);
    if (paidOn < issued) throw badRequest(`Payment date cannot be before the invoice was issued (${issued})`);
    const weekAgo = new Date(Date.now() - BACKDATE_NOTE_DAYS * 86400000).toISOString().slice(0, 10);
    if (paidOn < weekAgo && !(note && note.trim().length >= 5)) {
        throw badRequest(`Add a note explaining why this payment is dated more than ${BACKDATE_NOTE_DAYS} days ago`);
    }
}

async function insertPayment(db, p) {
    // The same external reference can never be counted twice, across fees and wallet top-ups.
    await assertReferenceUnused(db, { mode: p.mode, reference: p.reference });
    const { rows } = await db.query(
        `INSERT INTO fee_payments (invoice_id, student_id, amount_paise, mode, reference, paid_on, status, note, submitted_by,
                                   verified_by, verified_at, wallet_txn_id, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $7 = 'verified' THEN NOW() END, $11, $12) RETURNING *`,
        [p.invoiceId, p.studentId, p.amountPaise, p.mode, p.reference || null, p.paidOn || istToday(), p.status, p.note || null,
         p.submittedBy, p.verifiedBy || null, p.walletTxnId || null, p.idempotencyKey || null]
    );
    return rows[0];
}

async function paymentByKey(db, key) {
    const { rows } = await db.query("SELECT * FROM fee_payments WHERE idempotency_key = $1", [key]);
    return rows[0] || null;
}

async function receiptForPayment(db, paymentId) {
    return (await db.query("SELECT * FROM fee_receipts WHERE payment_id = $1", [paymentId])).rows[0] || null;
}

/** Accountant-recorded payment: verified immediately (FR-FIN-03). */
async function recordPayment(db, req, invoiceId, b) {
    // Without a client key, identical submissions in the same minute are treated as one (double-click / retry safety).
    const autoKey = () =>
        `auto:${require("crypto")
            .createHash("sha256")
            .update([invoiceId, b.amountPaise, b.mode, (b.reference || "").trim().toLowerCase(), b.paidOn || "", req.user.id, Math.floor(Date.now() / 60000)].join("|"))
            .digest("hex")
            .slice(0, 40)}`;
    const key = b.idempotencyKey ? `rec:${b.idempotencyKey}` : `rec:${autoKey()}`;
    const inv = await lockInvoice(db, invoiceId);
    if (key) {
        const prior = await paymentByKey(db, key);
        if (prior) {
            if (prior.invoice_id !== inv.id || Number(prior.amount_paise) !== b.amountPaise) throw conflict("This idempotency key was already used for a different payment");
            return { payment: prior, receipt: await receiptForPayment(db, prior.id), invoice: inv, replayed: true };
        }
    }
    assertPaidOn(inv, b.paidOn, b.note);
    const payment = await insertPayment(db, {
        invoiceId: inv.id, studentId: inv.student_id, amountPaise: b.amountPaise, mode: b.mode, reference: b.reference, paidOn: b.paidOn,
        status: "verified", note: b.note, submittedBy: req.user.id, verifiedBy: req.user.id, idempotencyKey: key,
    });
    return applyVerifiedPayment(db, req, inv, payment);
}

/** Student/parent pays from the student's campus wallet: wallet debit + verified payment + receipt in ONE transaction. */
async function payFromWallet(db, req, invoiceId, { amountPaise, idempotencyKey }) {
    const key = `wallet:${idempotencyKey}`;
    const inv = await lockInvoice(db, invoiceId);
    const prior = await paymentByKey(db, key);
    if (prior) {
        if (prior.invoice_id !== inv.id || Number(prior.amount_paise) !== amountPaise) throw conflict("This idempotency key was already used for a different payment");
        return { payment: prior, receipt: await receiptForPayment(db, prior.id), invoice: inv, replayed: true };
    }
    const userId = (await db.query("SELECT user_id FROM students WHERE id = $1", [inv.student_id])).rows[0].user_id;
    // Check the invoice first so the wallet is never debited for an invalid amount.
    if (inv.status === "cancelled") throw fail(409, "INVOICE_CANCELLED", "This invoice is cancelled");
    const reserved = await pendingPaise(db, inv.id);
    const balance = Number(inv.gross_paise) - Number(inv.concession_paise) + lateFeeAsOf(inv, istToday()) - Number(inv.paid_paise) - reserved;
    if (balance <= 0) throw fail(409, "ALREADY_PAID", reserved ? "Nothing is payable: the rest is awaiting verification" : "This invoice is already fully paid");
    if (amountPaise > balance) throw fail(409, "OVERPAYMENT", `Amount exceeds the payable balance of ${rupees(balance)}`);
    const txn = await wallet.debit(db, {
        userId, amountPaise, type: "fee_payment", reference: inv.invoice_no, idempotencyKey: `fee:${idempotencyKey}`,
        createdBy: req.user.id, note: `Fee payment ${inv.invoice_no}`,
    });
    const payment = await insertPayment(db, {
        invoiceId: inv.id, studentId: inv.student_id, amountPaise, mode: "wallet", reference: `WTXN-${txn.id}`, status: "verified",
        submittedBy: req.user.id, verifiedBy: req.user.id, walletTxnId: txn.id, idempotencyKey: key,
    });
    return applyVerifiedPayment(db, req, inv, payment);
}

/** Student/parent submits a UPI/bank reference for verification. Pending amounts reserve the balance. */
async function submitPayment(db, req, invoiceId, b) {
    const inv = await lockInvoice(db, invoiceId);
    if (inv.status === "cancelled") throw fail(409, "INVOICE_CANCELLED", "This invoice is cancelled");
    assertPaidOn(inv, b.paidOn, "student submission"); // students may not backdate before the invoice date
    const pending = Number((await db.query("SELECT COALESCE(SUM(amount_paise),0)::bigint AS s FROM fee_payments WHERE invoice_id = $1 AND status = 'pending'", [inv.id])).rows[0].s);
    const balance = Number(inv.gross_paise) - Number(inv.concession_paise) + lateFeeAsOf(inv, b.paidOn) - Number(inv.paid_paise) - pending;
    if (balance <= 0) throw fail(409, "ALREADY_PAID", "Nothing is payable on this invoice (paid or awaiting verification)");
    if (b.amountPaise > balance) throw fail(409, "OVERPAYMENT", `Amount exceeds the payable balance of ${rupees(balance)}`);
    return insertPayment(db, {
        invoiceId: inv.id, studentId: inv.student_id, amountPaise: b.amountPaise, mode: b.mode, reference: b.reference, paidOn: b.paidOn,
        status: "pending", note: b.note, submittedBy: req.user.id,
    });
}

async function verifyPending(db, req, paymentId) {
    const p0 = (await db.query("SELECT invoice_id FROM fee_payments WHERE id = $1", [paymentId])).rows[0];
    if (!p0) throw notFound("Payment");
    const inv = await lockInvoice(db, p0.invoice_id); // lock order: invoice, then payment
    const p = (await db.query("SELECT * FROM fee_payments WHERE id = $1 FOR UPDATE", [paymentId])).rows[0];
    if (p.status !== "pending") throw conflict(`This payment is already ${p.status}`);
    const r = (await db.query("UPDATE fee_payments SET status = 'verified', verified_by = $2, verified_at = NOW() WHERE id = $1 RETURNING *", [p.id, req.user.id])).rows[0];
    return applyVerifiedPayment(db, req, inv, r);
}

async function rejectPending(db, req, paymentId, reason) {
    const p0 = (await db.query("SELECT invoice_id FROM fee_payments WHERE id = $1", [paymentId])).rows[0];
    if (!p0) throw notFound("Payment");
    await lockInvoice(db, p0.invoice_id);
    const p = (await db.query("SELECT * FROM fee_payments WHERE id = $1 FOR UPDATE", [paymentId])).rows[0];
    if (p.status !== "pending") throw conflict(`This payment is already ${p.status}`);
    return (await db.query("UPDATE fee_payments SET status = 'rejected', rejected_reason = $2, verified_by = $3 WHERE id = $1 RETURNING *", [p.id, reason, req.user.id])).rows[0];
}

/* ---------------- Concessions ---------------- */

async function addConcession(db, req, invoiceId, { kind, basis, amountPaise, percent, reason }) {
    const inv = await lockInvoice(db, invoiceId);
    if (inv.status === "cancelled") throw fail(409, "INVOICE_CANCELLED", "This invoice is cancelled");
    let amount;
    let bp = null;
    if (basis === "percent") {
        bp = Math.round(percent * 100);
        if (bp < 1 || bp > 10000) throw badRequest("Percent must be between 0.01 and 100");
        amount = Math.floor((Number(inv.gross_paise) * bp) / 10000);
    } else amount = amountPaise;
    if (!amount || amount <= 0) throw badRequest("Concession amount must be positive");
    const room = Math.min(Number(inv.gross_paise) - Number(inv.concession_paise), verifiedBalance(inv));
    if (amount > room) throw fail(409, "CONCESSION_EXCEEDS", `Concession cannot exceed the outstanding amount of ${rupees(Math.max(0, room))}`);
    const c = (
        await db.query(
            `INSERT INTO fee_concessions (invoice_id, kind, basis, percent_bp, amount_paise, reason, approved_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [inv.id, kind, basis, bp, amount, reason, req.user.id]
        )
    ).rows[0];
    await db.query("UPDATE student_fee_invoices SET concession_paise = concession_paise + $2 WHERE id = $1", [inv.id, amount]);
    const updated = await refreshStatus(db, inv.id);
    return { concession: c, invoice: updated, before: inv };
}

module.exports = {
    TZ, TODAY_SQL, MAX_AMOUNT_PAISE, rupees, istToday, financeAll, scopeSql, canSeeStudent, assertStudentAccess, nextNumber,
    nextInvoiceNo, nextReceiptNo, lateFeeAsOf, verifiedBalance, INVOICE_SELECT, INVOICE_CALC, getInvoice, lockInvoice, refreshStatus,
    studentAudience, usersWithPermission, generateInvoices, createAdhocInvoice, recordPayment, payFromWallet, submitPayment,
    verifyPending, rejectPending, addConcession, receiptForPayment, notifyUsers,
};
