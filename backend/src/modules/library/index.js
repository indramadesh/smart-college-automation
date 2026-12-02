// PRD Module 09: Library — catalog, copies, members/cards, library pass (rotating QR), desk issue/return/renew,
// fines (₹2/day default), reservations queue, gate entry/exit log, reminders and reports.
const express = require("express");
const QRCode = require("qrcode");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission } = require("../../middleware/authorize");
const { badRequest, forbidden, notFound, conflict, AppError } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { issuePass, verifyPass } = require("../../core/pass");
const { toCsv } = require("../../core/csv");
const svc = require("./library.service");
const hooks = require("./hooks");

const router = express.Router();
const USE = ["library.use", "library.manage"];
const MANAGE = "library.manage";
const PASS_TTL_SECONDS = 60;

const sendCsv = (res, name, rows, columns) => {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(toCsv(rows, columns));
};
const rupees = (p) => (Number(p || 0) / 100).toFixed(2);

/** Resolve a member from a scanned pass token or a typed card number. */
async function identify({ token, cardNo, userId }) {
    if (token) {
        const uid = verifyPass(token);
        if (!uid) throw new AppError(400, "INVALID_PASS", "Pass is invalid or expired. Ask the member to refresh their pass.");
        return uid;
    }
    if (cardNo) {
        const c = (await query("SELECT user_id FROM library_cards WHERE UPPER(card_no) = UPPER($1)", [cardNo.trim()])).rows[0];
        if (!c) throw notFound("Library card");
        return c.user_id;
    }
    if (userId) return userId;
    throw badRequest("Scan a pass or enter a card number");
}

/* ===================== Catalog ===================== */

router.get(
    "/books",
    requirePermission(...USE),
    validate({ query: z.object({ search: z.string().max(100).optional(), category: z.string().max(60).optional(), available: z.enum(["true", "false"]).optional(), page: z.any().optional(), pageSize: z.any().optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q, { defaultSize: 20 });
        const params = [q.search || null, q.category || null, q.available === "true"];
        const where = `b.deleted_at IS NULL
            AND ($1::text IS NULL OR b.title ILIKE '%' || $1 || '%' OR b.authors ILIKE '%' || $1 || '%' OR b.isbn ILIKE '%' || $1 || '%'
                 OR EXISTS (SELECT 1 FROM library_copies c WHERE c.book_id = b.id AND c.accession_no ILIKE $1))
            AND ($2::text IS NULL OR b.category = $2)
            AND (NOT $3 OR EXISTS (SELECT 1 FROM library_copies c WHERE c.book_id = b.id AND c.status = 'available'))`;
        const total = (await query(`SELECT COUNT(*) AS n FROM library_books b WHERE ${where}`, params)).rows[0].n;
        const { rows } = await query(
            `SELECT b.*,
                    (SELECT COUNT(*) FROM library_copies c WHERE c.book_id = b.id AND c.status <> 'withdrawn') AS total_copies,
                    (SELECT COUNT(*) FROM library_copies c WHERE c.book_id = b.id AND c.status = 'available') AS available_copies,
                    (SELECT COUNT(*) FROM library_reservations r WHERE r.book_id = b.id AND r.status = 'waiting') AS waitlist
               FROM library_books b WHERE ${where}
              ORDER BY b.title LIMIT $4 OFFSET $5`,
            [...params, pg.limit, pg.offset]
        );
        ok(res, rows, pageMeta(pg, total));
    }
);

router.get("/categories", requirePermission(...USE), async (req, res) => {
    const { rows } = await query("SELECT category, COUNT(*) AS n FROM library_books WHERE deleted_at IS NULL AND category IS NOT NULL GROUP BY category ORDER BY category");
    ok(res, rows);
});

router.get("/books/:id", requirePermission(...USE), validate({ params: idParam }), async (req, res) => {
    const book = (await query("SELECT * FROM library_books WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!book) throw notFound("Book");
    const manage = req.user.permissions.has(MANAGE);
    const copies = (await query(
        `SELECT c.id, c.accession_no, c.status, c.note, l.due_date,
                ${manage ? "u.full_name AS borrower, l.user_id AS borrower_id" : "NULL AS borrower"}
           FROM library_copies c
           LEFT JOIN library_loans l ON l.copy_id = c.id AND l.returned_at IS NULL
           LEFT JOIN users u ON u.id = l.user_id
          WHERE c.book_id = $1 ORDER BY c.accession_no`,
        [book.id]
    )).rows;
    const queue = (await query(
        `SELECT r.id, r.user_id, r.status, r.created_at, r.ready_until ${manage ? ", u.full_name" : ""}
           FROM library_reservations r JOIN users u ON u.id = r.user_id
          WHERE r.book_id = $1 AND r.status IN ('waiting', 'ready') ORDER BY r.created_at`,
        [book.id]
    )).rows;
    const mine = queue.find((r) => r.user_id === req.user.id) || null;
    ok(res, { ...book, copies, waitlist: queue.filter((r) => r.status === "waiting").length, queue: manage ? queue : undefined, myReservation: mine });
});

const bookBody = z.object({
    isbn: z
        .string()
        .trim()
        .max(20)
        .refine((v) => /^(?:d{9}[dXx]|d{13})$/.test(v.replace(/[-s]/g, "")), "ISBN must be 10 or 13 digits (hyphens allowed)")
        .optional()
        .or(z.literal("").transform(() => undefined)),
    title: nonEmpty.max(300),
    authors: z.string().trim().max(300).optional(),
    publisher: z.string().trim().max(200).optional(),
    publishYear: z.coerce.number().int().min(1400).max(2100).optional().or(z.literal("").transform(() => undefined)),
    category: z.string().trim().max(60).optional(),
    shelfLocation: z.string().trim().max(60).optional(),
    description: z.string().max(2000).optional(),
    accessionNos: z.array(z.string().trim().min(1).max(40)).max(100).optional(),
});
const BOOK_COLS = { isbn: "isbn", title: "title", authors: "authors", publisher: "publisher", publishYear: "publish_year", category: "category", shelfLocation: "shelf_location", description: "description" };

async function addCopies(db, bookId, accessionNos) {
    const out = [];
    for (const a of accessionNos) {
        try {
            out.push((await db.query("INSERT INTO library_copies (book_id, accession_no) VALUES ($1, $2) RETURNING *", [bookId, a])).rows[0]);
        } catch (err) {
            if (err.code === "23505") throw conflict(`Accession number ${a} already exists`);
            throw err;
        }
    }
    return out;
}

router.post("/books", requirePermission(MANAGE), validate({ body: bookBody }), async (req, res) => {
    const b = req.body;
    const book = await withTransaction(async (db) => {
        const cols = Object.entries(BOOK_COLS).filter(([k]) => b[k] !== undefined);
        let row;
        try {
            row = (await db.query(
                `INSERT INTO library_books (${cols.map(([, c]) => c).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
                cols.map(([k]) => b[k])
            )).rows[0];
        } catch (err) {
            if (err.code === "23505") throw conflict("A book with this ISBN already exists");
            throw err;
        }
        const copies = await addCopies(db, row.id, b.accessionNos || []);
        await audit(req, { action: "library.book.create", entity: "library_book", entityId: row.id, after: { ...row, copies: copies.length } }, db);
        return { ...row, copies };
    });
    created(res, book);
});

router.patch("/books/:id", requirePermission(MANAGE), validate({ params: idParam, body: bookBody.partial().omit({ accessionNos: true }) }), async (req, res) => {
    const before = (await query("SELECT * FROM library_books WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!before) throw notFound("Book");
    const cols = Object.entries(BOOK_COLS).filter(([k]) => req.body[k] !== undefined);
    if (!cols.length) throw badRequest("Nothing to update");
    let row;
    try {
        row = (await query(
            `UPDATE library_books SET ${cols.map(([, c], i) => `${c} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [before.id, ...cols.map(([k]) => req.body[k])]
        )).rows[0];
    } catch (err) {
        if (err.code === "23505") throw conflict("A book with this ISBN already exists");
        throw err;
    }
    await audit(req, { action: "library.book.update", entity: "library_book", entityId: before.id, before, after: row });
    ok(res, row);
});

router.delete("/books/:id", requirePermission(MANAGE), validate({ params: idParam }), async (req, res) => {
    const book = (await query("SELECT * FROM library_books WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!book) throw notFound("Book");
    if ((await query("SELECT 1 FROM library_copies WHERE book_id = $1 AND status IN ('issued', 'reserved')", [book.id])).rowCount)
        throw badRequest("Some copies are issued or on hold");
    await withTransaction(async (db) => {
        await db.query("UPDATE library_books SET deleted_at = NOW() WHERE id = $1", [book.id]);
        await db.query("UPDATE library_copies SET status = 'withdrawn' WHERE book_id = $1", [book.id]);
        await db.query("UPDATE library_reservations SET status = 'cancelled', updated_at = NOW() WHERE book_id = $1 AND status = 'waiting'", [book.id]);
        await audit(req, { action: "library.book.delete", entity: "library_book", entityId: book.id, before: book }, db);
    });
    ok(res, { deleted: true });
});

router.post("/books/:id/copies", requirePermission(MANAGE), validate({ params: idParam, body: z.object({ accessionNos: z.array(z.string().trim().min(1).max(40)).min(1).max(100) }) }), async (req, res) => {
    const book = (await query("SELECT id FROM library_books WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!book) throw notFound("Book");
    const copies = await withTransaction(async (db) => {
        const c = await addCopies(db, book.id, req.body.accessionNos);
        // New copies serve the waiting queue first.
        for (const copy of c) {
            const lock = (await db.query("SELECT * FROM library_copies WHERE id = $1 FOR UPDATE", [copy.id])).rows[0];
            copy.next = await svc.releaseCopy(db, lock);
        }
        await audit(req, { action: "library.copies.add", entity: "library_book", entityId: book.id, after: { accessionNos: req.body.accessionNos } }, db);
        return c;
    });
    for (const c of copies) await svc.notifyReady(c.next, c.id);
    created(res, copies.map(({ next, ...c }) => ({ ...c, heldForReservation: !!next })));
});

router.patch(
    "/copies/:id",
    requirePermission(MANAGE),
    validate({ params: idParam, body: z.object({ status: z.enum(["available", "lost", "damaged", "withdrawn"]), note: z.string().max(300).optional() }) }),
    async (req, res) => {
        const out = await withTransaction(async (db) => {
            const copy = (await db.query("SELECT * FROM library_copies WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
            if (!copy) throw notFound("Copy");
            if (["issued", "reserved"].includes(copy.status)) throw badRequest(`The copy is ${copy.status}; return it or cancel the hold first`);
            let next = null;
            await db.query("UPDATE library_copies SET status = $2, note = COALESCE($3, note) WHERE id = $1", [copy.id, req.body.status, req.body.note ?? null]);
            if (req.body.status === "available") next = await svc.releaseCopy(db, copy);
            await audit(req, { action: "library.copy.status", entity: "library_copy", entityId: copy.id, before: { status: copy.status }, after: req.body }, db);
            return { next, copyId: copy.id };
        });
        await svc.notifyReady(out.next, out.copyId);
        ok(res, { id: out.copyId, status: out.next ? "reserved" : req.body.status });
    }
);

/* ===================== Reservations ===================== */

router.post("/books/:id/reserve", requirePermission(...USE), validate({ params: idParam }), async (req, res) => {
    const out = await withTransaction(async (db) => {
        const book = (await db.query("SELECT * FROM library_books WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [req.params.id])).rows[0];
        if (!book) throw notFound("Book");
        const card = await svc.ensureCard(db, req.user.id);
        await svc.cardIsUsable(db, card);
        const avail = (await db.query("SELECT COUNT(*) AS n FROM library_copies WHERE book_id = $1 AND status = 'available'", [book.id])).rows[0].n;
        if (avail > 0) throw badRequest("A copy is available now — borrow it at the library desk");
        if (!(await db.query("SELECT 1 FROM library_copies WHERE book_id = $1 AND status IN ('issued', 'reserved')", [book.id])).rowCount)
            throw badRequest("No copies of this book are in circulation");
        if ((await db.query("SELECT 1 FROM library_loans l JOIN library_copies c ON c.id = l.copy_id WHERE l.user_id = $1 AND l.returned_at IS NULL AND c.book_id = $2", [req.user.id, book.id])).rowCount)
            throw badRequest("You already have this book");
        try {
            const r = (await db.query("INSERT INTO library_reservations (book_id, user_id) VALUES ($1, $2) RETURNING *", [book.id, req.user.id])).rows[0];
            await audit(req, { action: "library.reserve", entity: "library_reservation", entityId: r.id, after: { bookId: book.id } }, db);
            return r;
        } catch (err) {
            if (err.code === "23505") throw conflict("You have already reserved this book");
            throw err;
        }
    });
    created(res, out);
});

router.delete("/reservations/:id", requirePermission(...USE), validate({ params: idParam }), async (req, res) => {
    const out = await withTransaction(async (db) => {
        const r = (await db.query("SELECT * FROM library_reservations WHERE id = $1 AND status IN ('waiting', 'ready') FOR UPDATE", [req.params.id])).rows[0];
        if (!r || (r.user_id !== req.user.id && !req.user.permissions.has(MANAGE))) throw notFound("Reservation");
        await db.query("UPDATE library_reservations SET status = 'cancelled', updated_at = NOW() WHERE id = $1", [r.id]);
        let next = null;
        if (r.status === "ready" && r.copy_id) {
            const copy = (await db.query("SELECT * FROM library_copies WHERE id = $1 FOR UPDATE", [r.copy_id])).rows[0];
            if (copy?.status === "reserved") next = await svc.releaseCopy(db, copy);
        }
        await audit(req, { action: "library.reservation.cancel", entity: "library_reservation", entityId: r.id, before: r }, db);
        return { next, copyId: r.copy_id };
    });
    await svc.notifyReady(out.next, out.copyId);
    ok(res, { cancelled: true });
});

/* ===================== Member self-service ===================== */

router.get("/my", requirePermission(...USE), async (req, res) => {
    await svc.expireHolds();
    const summary = await svc.memberSummary(req.user.id);
    const history = (await query(
        `SELECT l.id, l.issued_at, l.due_date, l.returned_at, l.renew_count, c.accession_no, b.title, b.authors
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id
          WHERE l.user_id = $1 AND l.returned_at IS NOT NULL ORDER BY l.returned_at DESC LIMIT 50`,
        [req.user.id]
    )).rows;
    ok(res, { ...summary, history });
});

// Rotating library pass: short-lived signed token rendered as a QR (refresh before it expires).
router.get("/my/pass", requirePermission(...USE), async (req, res) => {
    const card = await svc.ensureCard({ query }, req.user.id);
    const pass = issuePass(req.user.id, PASS_TTL_SECONDS);
    const image = await QRCode.toDataURL(pass.token, { width: 320, margin: 1, errorCorrectionLevel: "M" });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { ...pass, image, ttlSeconds: PASS_TTL_SECONDS, card, fullName: req.user.fullName });
});

router.post("/loans/:id/renew", requirePermission(...USE), validate({ params: idParam }), async (req, res) =>
    ok(res, await svc.renew(req, req.params.id, { asLibrarian: req.user.permissions.has(MANAGE) }))
);

/* ===================== Desk (librarian) ===================== */

const identifyBody = z.object({ token: z.string().max(200).optional(), cardNo: z.string().max(40).optional(), userId: id.optional() });

router.post("/desk/identify", requirePermission(MANAGE), validate({ body: identifyBody }), async (req, res) => {
    const userId = await identify(req.body);
    await svc.expireHolds();
    ok(res, await svc.memberSummary(userId));
});

router.post("/loans", requirePermission(MANAGE), validate({ body: z.object({ userId: id, accessionNo: nonEmpty.max(40) }) }), async (req, res) =>
    created(res, await svc.issue(req, req.body))
);

router.post("/loans/return", requirePermission(MANAGE), validate({ body: z.object({ accessionNo: nonEmpty.max(40) }) }), async (req, res) =>
    ok(res, await svc.returnCopy(req, req.body))
);

router.get(
    "/loans",
    requirePermission(MANAGE),
    validate({ query: z.object({ status: z.enum(["open", "overdue", "returned", "all"]).optional(), userId: id.optional(), search: z.string().max(100).optional(), page: z.any().optional(), pageSize: z.any().optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const status = q.status || "open";
        const where = `($1 = 'all' OR ($1 = 'open' AND l.returned_at IS NULL) OR ($1 = 'returned' AND l.returned_at IS NOT NULL)
                         OR ($1 = 'overdue' AND l.returned_at IS NULL AND l.due_date < CURRENT_DATE))
                       AND ($2::bigint IS NULL OR l.user_id = $2)
                       AND ($3::text IS NULL OR b.title ILIKE '%' || $3 || '%' OR u.full_name ILIKE '%' || $3 || '%' OR c.accession_no ILIKE $3)`;
        const from = `FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id JOIN users u ON u.id = l.user_id
                      LEFT JOIN library_cards lc ON lc.user_id = l.user_id LEFT JOIN library_policies lp ON lp.member_type = lc.member_type`;
        const params = [status, q.userId || null, q.search || null];
        const total = (await query(`SELECT COUNT(*) AS n ${from} WHERE ${where}`, params)).rows[0].n;
        const { rows } = await query(
            `SELECT l.*, c.accession_no, b.title, u.full_name, u.email, lc.card_no,
                    CASE WHEN l.returned_at IS NULL THEN GREATEST(0, CURRENT_DATE - l.due_date) ELSE 0 END AS days_overdue,
                    CASE WHEN l.returned_at IS NULL THEN GREATEST(0, CURRENT_DATE - l.due_date) * COALESCE(lp.fine_per_day_paise, 200) ELSE 0 END AS accrued_fine_paise
               ${from} WHERE ${where} ORDER BY ${status === "returned" ? "l.returned_at DESC" : "l.due_date"} LIMIT $4 OFFSET $5`,
            [...params, pg.limit, pg.offset]
        );
        ok(res, rows, pageMeta(pg, total));
    }
);

/* ===================== Members & cards ===================== */

router.get("/members", requirePermission(MANAGE), validate({ query: z.object({ search: z.string().max(100).optional(), page: z.any().optional(), pageSize: z.any().optional() }) }), async (req, res) => {
    const q = req.validQuery;
    const pg = paginate(q);
    const where = `u.deleted_at IS NULL AND u.is_active
        AND EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
                     WHERE ur.user_id = u.id AND p.key = 'library.use')
        AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR lc.card_no ILIKE '%' || $1 || '%')`;
    const total = (await query(`SELECT COUNT(*) AS n FROM users u LEFT JOIN library_cards lc ON lc.user_id = u.id WHERE ${where}`, [q.search || null])).rows[0].n;
    const { rows } = await query(
        `SELECT u.id AS user_id, u.full_name, u.email, lc.id AS card_id, lc.card_no, lc.member_type, lc.valid_until, lc.status, lc.status_reason,
                (SELECT COUNT(*) FROM library_loans l WHERE l.user_id = u.id AND l.returned_at IS NULL) AS open_loans,
                (SELECT COALESCE(SUM(amount_paise), 0) FROM library_fines f WHERE f.user_id = u.id AND f.status = 'unpaid') AS unpaid_fine_paise
           FROM users u LEFT JOIN library_cards lc ON lc.user_id = u.id
          WHERE ${where} ORDER BY u.full_name LIMIT $2 OFFSET $3`,
        [q.search || null, pg.limit, pg.offset]
    );
    ok(res, rows, pageMeta(pg, total));
});

router.post("/members/:id/card", requirePermission(MANAGE), validate({ params: idParam }), async (req, res) => {
    const card = await svc.ensureCard({ query }, req.params.id);
    await audit(req, { action: "library.card.issue", entity: "library_card", entityId: card.id, after: card });
    created(res, card);
});

router.patch(
    "/cards/:id",
    requirePermission(MANAGE),
    validate({ params: idParam, body: z.object({ status: z.enum(["active", "suspended"]).optional(), statusReason: z.string().max(300).optional(), validUntil: dateStr.optional(), memberType: z.enum(["student", "faculty", "staff"]).optional() }) }),
    async (req, res) => {
        const before = (await query("SELECT * FROM library_cards WHERE id = $1", [req.params.id])).rows[0];
        if (!before) throw notFound("Library card");
        if (req.body.status === "suspended" && !req.body.statusReason) throw badRequest("Give a reason for suspending the card");
        const { rows } = await query(
            `UPDATE library_cards SET status = COALESCE($2, status), status_reason = CASE WHEN $2 = 'active' THEN NULL ELSE COALESCE($3, status_reason) END,
                    valid_until = COALESCE($4, valid_until), member_type = COALESCE($5, member_type), updated_at = NOW()
              WHERE id = $1 RETURNING *`,
            [before.id, req.body.status ?? null, req.body.statusReason ?? null, req.body.validUntil ?? null, req.body.memberType ?? null]
        );
        await audit(req, { action: "library.card.update", entity: "library_card", entityId: before.id, before, after: rows[0] });
        ok(res, rows[0]);
    }
);

router.get("/policies", requirePermission(...USE), async (req, res) => ok(res, (await query("SELECT * FROM library_policies ORDER BY member_type")).rows));

/* ===================== Fines ===================== */

router.get("/fines", requirePermission(MANAGE), validate({ query: z.object({ status: z.enum(["unpaid", "paid", "waived", "all"]).optional(), userId: id.optional(), page: z.any().optional(), pageSize: z.any().optional() }) }), async (req, res) => {
    const q = req.validQuery;
    const pg = paginate(q);
    const params = [q.status || "unpaid", q.userId || null];
    const where = "($1 = 'all' OR f.status = $1) AND ($2::bigint IS NULL OR f.user_id = $2)";
    const total = (await query(`SELECT COUNT(*) AS n FROM library_fines f WHERE ${where}`, params)).rows[0].n;
    const { rows } = await query(
        `SELECT f.*, u.full_name, u.email, b.title, c.accession_no FROM library_fines f JOIN users u ON u.id = f.user_id
           LEFT JOIN library_loans l ON l.id = f.loan_id LEFT JOIN library_copies c ON c.id = l.copy_id LEFT JOIN library_books b ON b.id = c.book_id
          WHERE ${where} ORDER BY f.created_at DESC LIMIT $3 OFFSET $4`,
        [...params, pg.limit, pg.offset]
    );
    ok(res, rows, pageMeta(pg, total));
});

router.post("/fines/:id/pay", requirePermission(...USE), validate({ params: idParam, body: z.object({ method: z.enum(["cash", "wallet"]), pin: z.string().max(6).optional() }) }), async (req, res) => {
    const manage = req.user.permissions.has(MANAGE);
    if (req.body.method === "wallet") {
        // Only the member pays from their own wallet, authorized by their wallet PIN (like fee payments).
        const own = (await query("SELECT user_id FROM library_fines WHERE id = $1", [req.params.id])).rows[0];
        if (!own || own.user_id !== req.user.id) throw forbidden("Only the member can pay a fine from their own wallet");
        if (!req.body.pin) throw badRequest("Enter your wallet PIN");
        await require("../wallet/wallet.service").verifyPin(req.user.id, req.body.pin);
    }
    const out = await withTransaction(async (db) => {
        const f = (await db.query("SELECT * FROM library_fines WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!f || (!manage && f.user_id !== req.user.id)) throw notFound("Fine");
        if (f.status !== "unpaid") throw conflict(`Fine is already ${f.status}`);
        let note = null;
        if (req.body.method === "cash") {
            if (!manage) throw badRequest("Cash payments are collected at the library desk");
        } else {
            note = await hooks.payFineFromWallet({ db, userId: f.user_id, actorId: req.user.id, amountPaise: f.amount_paise, fineId: f.id, description: `Library fine #${f.id}` });
        }
        const { rows } = await db.query(
            `UPDATE library_fines SET status = 'paid', paid_method = $2, paid_at = NOW(), collected_by = $3, note = COALESCE($4, note) WHERE id = $1 RETURNING *`,
            [f.id, req.body.method, req.user.id, note ? `wallet ref ${note}` : null]
        );
        await audit(req, { action: "library.fine.pay", entity: "library_fine", entityId: f.id, before: { status: f.status }, after: rows[0] }, db);
        return rows[0];
    });
    ok(res, out);
});

router.post("/fines/:id/waive", requirePermission(MANAGE), validate({ params: idParam, body: z.object({ reason: z.string().trim().min(5).max(300) }) }), async (req, res) => {
    const out = await withTransaction(async (db) => {
        const f = (await db.query("SELECT * FROM library_fines WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!f) throw notFound("Fine");
        if (f.status !== "unpaid") throw conflict(`Fine is already ${f.status}`);
        const { rows } = await db.query(
            "UPDATE library_fines SET status = 'waived', waived_by = $2, waive_reason = $3, waived_at = NOW() WHERE id = $1 RETURNING *",
            [f.id, req.user.id, req.body.reason]
        );
        await audit(req, { action: "library.fine.waive", entity: "library_fine", entityId: f.id, before: f, after: rows[0] }, db);
        return rows[0];
    });
    notifyUsers([out.user_id], { type: "library", title: "Library fine waived", body: `₹${rupees(out.amount_paise)} — ${out.waive_reason}`, link: "/library" });
    ok(res, out);
});

/* ===================== Gate (entry / exit) ===================== */

router.post(
    "/gate/scan",
    requirePermission(MANAGE),
    validate({ body: identifyBody.extend({ direction: z.enum(["in", "out"]).optional() }) }),
    async (req, res) => {
        const userId = await identify(req.body);
        const card = await svc.ensureCard({ query }, userId);
        await svc.cardIsUsable({ query }, card);
        const last = (await query("SELECT direction FROM library_gate_logs WHERE user_id = $1 AND scanned_at >= CURRENT_DATE ORDER BY scanned_at DESC LIMIT 1", [userId])).rows[0];
        const direction = req.body.direction || (last?.direction === "in" ? "out" : "in");
        const { rows } = await query("INSERT INTO library_gate_logs (user_id, direction, scanned_by) VALUES ($1, $2, $3) RETURNING *", [userId, direction, req.user.id]);
        const user = (await query("SELECT full_name, email FROM users WHERE id = $1", [userId])).rows[0];
        const footfall = (await query("SELECT COUNT(*) AS n FROM library_gate_logs WHERE direction = 'in' AND scanned_at >= CURRENT_DATE")).rows[0].n;
        ok(res, { ...rows[0], fullName: user.full_name, email: user.email, cardNo: card.card_no, footfallToday: footfall });
    }
);

router.get("/gate/today", requirePermission(MANAGE), async (req, res) => {
    const stats = (await query(
        `SELECT COUNT(*) FILTER (WHERE direction = 'in') AS entries, COUNT(*) FILTER (WHERE direction = 'out') AS exits
           FROM library_gate_logs WHERE scanned_at >= CURRENT_DATE`
    )).rows[0];
    const inside = (await query(
        `SELECT COUNT(*) AS n FROM (SELECT DISTINCT ON (user_id) direction FROM library_gate_logs WHERE scanned_at >= CURRENT_DATE
          ORDER BY user_id, scanned_at DESC) x WHERE direction = 'in'`
    )).rows[0].n;
    const recent = (await query(
        `SELECT g.id, g.direction, g.scanned_at, u.full_name, lc.card_no FROM library_gate_logs g JOIN users u ON u.id = g.user_id
           LEFT JOIN library_cards lc ON lc.user_id = g.user_id WHERE g.scanned_at >= CURRENT_DATE ORDER BY g.scanned_at DESC LIMIT 30`
    )).rows;
    ok(res, { footfall: stats.entries, exits: stats.exits, inside, recent });
});

/* ===================== Reminders & reports ===================== */

router.post("/reminders/overdue", requirePermission(MANAGE), async (req, res) => {
    const { rows } = await query(
        `SELECT l.user_id, COUNT(*) AS n, MIN(l.due_date) AS oldest, string_agg(b.title, ', ') AS titles
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id
          WHERE l.returned_at IS NULL AND l.due_date < CURRENT_DATE GROUP BY l.user_id`
    );
    let sent = 0;
    for (const r of rows)
        sent += await notifyUsers([r.user_id], {
            type: "library",
            title: `Overdue library book${r.n > 1 ? "s" : ""} (${r.n})`,
            body: `${r.titles.slice(0, 150)} — due since ${r.oldest}. Fines accrue at ₹${rupees(svc.DEFAULT_FINE_PER_DAY_PAISE)}/day.`,
            link: "/library",
        });
    await audit(req, { action: "library.reminders.overdue", entity: "library_loan", after: { members: rows.length, sent } });
    ok(res, { members: rows.length, sent });
});

router.get("/reports/summary", requirePermission(MANAGE), async (req, res) => {
    const r = (await query(
        `SELECT (SELECT COUNT(*) FROM library_books WHERE deleted_at IS NULL) AS titles,
                (SELECT COUNT(*) FROM library_copies WHERE status <> 'withdrawn') AS copies,
                (SELECT COUNT(*) FROM library_copies WHERE status = 'available') AS available,
                (SELECT COUNT(*) FROM library_loans WHERE returned_at IS NULL) AS on_loan,
                (SELECT COUNT(*) FROM library_loans WHERE returned_at IS NULL AND due_date < CURRENT_DATE) AS overdue,
                (SELECT COUNT(*) FROM library_loans WHERE issued_at >= CURRENT_DATE) AS issued_today,
                (SELECT COUNT(*) FROM library_loans WHERE returned_at >= CURRENT_DATE) AS returned_today,
                (SELECT COUNT(*) FROM library_gate_logs WHERE direction = 'in' AND scanned_at >= CURRENT_DATE) AS footfall_today,
                (SELECT COUNT(*) FROM library_reservations WHERE status IN ('waiting', 'ready')) AS open_reservations,
                (SELECT COALESCE(SUM(amount_paise), 0) FROM library_fines WHERE status = 'unpaid') AS unpaid_fines_paise,
                (SELECT COALESCE(SUM(amount_paise), 0) FROM library_fines WHERE status = 'paid' AND paid_at >= date_trunc('month', NOW())) AS collected_month_paise`
    )).rows[0];
    ok(res, r);
});

const reportQuery = z.object({ format: z.enum(["json", "csv"]).optional(), days: z.coerce.number().int().min(1).max(365).optional() });

router.get("/reports/issued-today", requirePermission(MANAGE), validate({ query: reportQuery }), async (req, res) => {
    const { rows } = await query(
        `SELECT l.id, l.issued_at, l.due_date, c.accession_no, b.title, u.full_name, lc.card_no
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id JOIN users u ON u.id = l.user_id
           LEFT JOIN library_cards lc ON lc.user_id = l.user_id WHERE l.issued_at >= CURRENT_DATE ORDER BY l.issued_at DESC`
    );
    if (req.validQuery.format === "csv")
        return sendCsv(res, "library-issued-today.csv", rows.map((r) => ({ ...r, issued_at: new Date(r.issued_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) })), [{ key: "issued_at", label: "Issued at" }, { key: "accession_no", label: "Accession" }, { key: "title", label: "Title" }, { key: "full_name", label: "Member" }, { key: "card_no", label: "Card" }, { key: "due_date", label: "Due" }]);
    ok(res, rows);
});

router.get("/reports/overdue", requirePermission(MANAGE), validate({ query: reportQuery }), async (req, res) => {
    const { rows } = await query(
        `SELECT l.id, l.due_date, CURRENT_DATE - l.due_date AS days_overdue,
                (CURRENT_DATE - l.due_date) * COALESCE(lp.fine_per_day_paise, 200) AS accrued_fine_paise,
                c.accession_no, b.title, u.full_name, u.email, lc.card_no
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id JOIN users u ON u.id = l.user_id
           LEFT JOIN library_cards lc ON lc.user_id = l.user_id LEFT JOIN library_policies lp ON lp.member_type = lc.member_type
          WHERE l.returned_at IS NULL AND l.due_date < CURRENT_DATE ORDER BY l.due_date`
    );
    if (req.validQuery.format === "csv")
        return sendCsv(res, "library-overdue.csv", rows.map((r) => ({ ...r, fine: rupees(r.accrued_fine_paise) })), [
            { key: "full_name", label: "Member" }, { key: "email", label: "Email" }, { key: "card_no", label: "Card" }, { key: "accession_no", label: "Accession" },
            { key: "title", label: "Title" }, { key: "due_date", label: "Due" }, { key: "days_overdue", label: "Days overdue" }, { key: "fine", label: "Fine (INR)" },
        ]);
    ok(res, rows);
});

router.get("/reports/popular", requirePermission(MANAGE), validate({ query: reportQuery }), async (req, res) => {
    const days = req.validQuery.days || 90;
    const { rows } = await query(
        `SELECT b.id, b.title, b.authors, b.category, COUNT(l.id) AS issues
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id
          WHERE l.issued_at >= NOW() - make_interval(days => $1) GROUP BY b.id ORDER BY issues DESC, b.title LIMIT 25`,
        [days]
    );
    if (req.validQuery.format === "csv")
        return sendCsv(res, "library-popular.csv", rows, [{ key: "title", label: "Title" }, { key: "authors", label: "Authors" }, { key: "category", label: "Category" }, { key: "issues", label: "Issues" }]);
    ok(res, rows);
});

router.get("/reports/footfall", requirePermission(MANAGE), validate({ query: reportQuery }), async (req, res) => {
    const days = req.validQuery.days || 14;
    const { rows } = await query(
        `SELECT d::date::text AS day,
                (SELECT COUNT(*) FROM library_gate_logs g WHERE g.direction = 'in' AND g.scanned_at >= d AND g.scanned_at < d + INTERVAL '1 day') AS entries,
                (SELECT COUNT(DISTINCT user_id) FROM library_gate_logs g WHERE g.direction = 'in' AND g.scanned_at >= d AND g.scanned_at < d + INTERVAL '1 day') AS unique_visitors
           FROM generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, INTERVAL '1 day') d ORDER BY d DESC`,
        [days]
    );
    if (req.validQuery.format === "csv")
        return sendCsv(res, "library-footfall.csv", rows, [{ key: "day", label: "Date" }, { key: "entries", label: "Entries" }, { key: "unique_visitors", label: "Unique visitors" }]);
    ok(res, rows);
});

module.exports = {
    key: "library",
    name: "Library",
    description: "Catalog, library cards and pass, issue/return/renew, reservations, fines and footfall",
    sortOrder: 63,
    basePath: "/library",
    router,
    permissions: [
        { key: "library.use", description: "Search the catalog, reserve books, view own loans/fines and library pass" },
        { key: "library.manage", description: "Librarian: catalog, desk issue/return, cards, fines, gate log and reports" },
    ],
};
