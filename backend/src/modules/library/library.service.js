// Library circulation logic: cards, issue/return/renew, fines and the reservation queue.
// Every state change runs in a transaction with row locks (card -> copy -> loan) so limits and
// copy status stay correct under concurrent desk operations.
const { query, withTransaction } = require("../../db");
const { badRequest, notFound, conflict, AppError } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");

const RESERVATION_HOLD_DAYS = 3;
const DEFAULT_FINE_PER_DAY_PAISE = 200; // ₹2/day (overridable per member type in library_policies)

/** Overdue fine for a loan: whole days late x rate. Dates are 'YYYY-MM-DD' strings or Date. */
function computeFine(dueDate, onDate, perDayPaise = DEFAULT_FINE_PER_DAY_PAISE) {
    const d = (x) => {
        const [y, m, day] = String(x).slice(0, 10).split("-").map(Number);
        return Date.UTC(y, m - 1, day);
    };
    const days = Math.max(0, Math.round((d(onDate) - d(dueDate)) / 86400000));
    return { days, amountPaise: days * perDayPaise };
}

/** Member type from roles. */
async function memberTypeFor(db, userId) {
    const { rows } = await db.query("SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1", [userId]);
    const roles = rows.map((r) => r.key);
    if (roles.includes("student")) return "student";
    if (roles.some((r) => ["faculty", "hod", "principal"].includes(r))) return "faculty";
    return "staff";
}

/** Get (creating on first use) the library card of a user. */
async function ensureCard(db, userId) {
    const existing = (await db.query("SELECT * FROM library_cards WHERE user_id = $1", [userId])).rows[0];
    if (existing) return existing;
    const u = (await db.query("SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL AND is_active", [userId])).rows[0];
    if (!u) throw notFound("Member");
    const type = await memberTypeFor(db, userId);
    const cardNo = `LIB${new Date().getFullYear()}${String(userId).padStart(5, "0")}`;
    const { rows } = await db.query(
        `INSERT INTO library_cards (user_id, card_no, member_type, valid_until) VALUES ($1, $2, $3, CURRENT_DATE + INTERVAL '1 year')
         ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *`,
        [userId, cardNo, type]
    );
    return rows[0];
}

async function cardIsUsable(db, card) {
    if (card.status !== "active") throw new AppError(403, "CARD_SUSPENDED", `Library card is suspended${card.status_reason ? `: ${card.status_reason}` : ""}`);
    const { rows } = await db.query("SELECT $1::date >= CURRENT_DATE AS valid", [card.valid_until]);
    if (!rows[0].valid) throw new AppError(403, "CARD_EXPIRED", "Library card has expired");
}

const policyFor = async (db, memberType) => (await db.query("SELECT * FROM library_policies WHERE member_type = $1", [memberType])).rows[0];

/** Member profile for the desk / "my library" views. */
async function memberSummary(userId) {
    const card = await ensureCard({ query }, userId);
    const user = (await query(
        `SELECT u.id, u.full_name, u.email, COALESCE(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles,
                (SELECT student_code FROM students WHERE user_id = u.id) AS student_code
           FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = $1 GROUP BY u.id`,
        [userId]
    )).rows[0];
    const policy = await policyFor({ query }, card.member_type);
    const loans = (await query(
        `SELECT l.id, l.issued_at, l.due_date, l.renew_count, c.accession_no, b.id AS book_id, b.title, b.authors,
                GREATEST(0, CURRENT_DATE - l.due_date) AS days_overdue,
                GREATEST(0, CURRENT_DATE - l.due_date) * $2::bigint AS accrued_fine_paise,
                EXISTS (SELECT 1 FROM library_reservations r WHERE r.book_id = b.id AND r.status = 'waiting') AS has_waitlist
           FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_books b ON b.id = c.book_id
          WHERE l.user_id = $1 AND l.returned_at IS NULL ORDER BY l.due_date`,
        [userId, policy.fine_per_day_paise]
    )).rows;
    const fines = (await query(
        `SELECT f.*, b.title FROM library_fines f LEFT JOIN library_loans l ON l.id = f.loan_id
           LEFT JOIN library_copies c ON c.id = l.copy_id LEFT JOIN library_books b ON b.id = c.book_id
          WHERE f.user_id = $1 ORDER BY f.created_at DESC LIMIT 100`,
        [userId]
    )).rows;
    const reservations = (await query(
        `SELECT r.id, r.status, r.created_at, r.ready_until, b.id AS book_id, b.title, c.accession_no,
                (SELECT COUNT(*) FROM library_reservations q WHERE q.book_id = r.book_id AND q.status = 'waiting' AND q.created_at <= r.created_at) AS queue_position
           FROM library_reservations r JOIN library_books b ON b.id = r.book_id LEFT JOIN library_copies c ON c.id = r.copy_id
          WHERE r.user_id = $1 AND r.status IN ('waiting', 'ready') ORDER BY r.created_at`,
        [userId]
    )).rows;
    return {
        user,
        card,
        policy,
        loans,
        fines,
        reservations,
        unpaidFinePaise: fines.filter((f) => f.status === "unpaid").reduce((a, f) => a + f.amount_paise, 0),
        canBorrow: Math.max(0, policy.max_books - loans.length),
    };
}

/**
 * Hand a freed copy to the next member in the book's queue (copy -> 'reserved', member notified),
 * or make it available. Must run inside a transaction holding the copy row lock.
 */
async function releaseCopy(db, copy) {
    const next = (await db.query(
        `SELECT r.id, r.user_id FROM library_reservations r WHERE r.book_id = $1 AND r.status = 'waiting'
          ORDER BY r.created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [copy.book_id]
    )).rows[0];
    if (!next) {
        await db.query("UPDATE library_copies SET status = 'available' WHERE id = $1", [copy.id]);
        return null;
    }
    await db.query(
        `UPDATE library_reservations SET status = 'ready', copy_id = $2, ready_until = CURRENT_DATE + $3::int, updated_at = NOW() WHERE id = $1`,
        [next.id, copy.id, RESERVATION_HOLD_DAYS]
    );
    await db.query("UPDATE library_copies SET status = 'reserved' WHERE id = $1", [copy.id]);
    return next;
}

async function notifyReady(next, copyId) {
    if (!next) return;
    const b = (await query("SELECT b.title FROM library_copies c JOIN library_books b ON b.id = c.book_id WHERE c.id = $1", [copyId])).rows[0];
    notifyUsers([next.user_id], {
        type: "library",
        title: `Your reserved book is ready: ${b?.title}`,
        body: `Collect it from the library desk within ${RESERVATION_HOLD_DAYS} days.`,
        link: "/library",
    });
}

/** Expire uncollected 'ready' holds and pass their copies on. */
async function expireHolds() {
    const { rows } = await query("SELECT id FROM library_reservations WHERE status = 'ready' AND ready_until < CURRENT_DATE");
    for (const r of rows) {
        const next = await withTransaction(async (db) => {
            const res = (await db.query("SELECT * FROM library_reservations WHERE id = $1 AND status = 'ready' FOR UPDATE", [r.id])).rows[0];
            if (!res) return null;
            const copy = (await db.query("SELECT * FROM library_copies WHERE id = $1 FOR UPDATE", [res.copy_id])).rows[0];
            await db.query("UPDATE library_reservations SET status = 'expired', updated_at = NOW() WHERE id = $1", [res.id]);
            if (copy && copy.status === "reserved") return { next: await releaseCopy(db, copy), copyId: copy.id };
            return null;
        });
        if (next) await notifyReady(next.next, next.copyId);
    }
}

/** Issue a copy (by accession number) to a member. */
async function issue(req, { userId, accessionNo }) {
    await expireHolds();
    const out = await withTransaction(async (db) => {
        await ensureCard(db, userId);
        // Lock the member's card first: serializes concurrent issues to the same member (limit check).
        const card = (await db.query("SELECT * FROM library_cards WHERE user_id = $1 FOR UPDATE", [userId])).rows[0];
        await cardIsUsable(db, card);
        const copy = (await db.query("SELECT * FROM library_copies WHERE accession_no = $1 FOR UPDATE", [accessionNo])).rows[0];
        if (!copy) throw notFound("Copy");
        const book = (await db.query("SELECT * FROM library_books WHERE id = $1 AND deleted_at IS NULL", [copy.book_id])).rows[0];
        if (!book) throw notFound("Book");
        let reservation = null;
        if (copy.status === "reserved") {
            reservation = (await db.query("SELECT * FROM library_reservations WHERE copy_id = $1 AND status = 'ready' FOR UPDATE", [copy.id])).rows[0];
            if (!reservation || reservation.user_id !== userId) throw new AppError(409, "COPY_RESERVED", "This copy is held for another member's reservation");
        } else if (copy.status !== "available") {
            throw new AppError(409, "COPY_UNAVAILABLE", `This copy is ${copy.status}`);
        }
        const policy = await policyFor(db, card.member_type);
        const open = Number((await db.query("SELECT COUNT(*) AS n FROM library_loans WHERE user_id = $1 AND returned_at IS NULL", [userId])).rows[0].n);
        if (open >= policy.max_books) throw new AppError(409, "LIMIT_REACHED", `Borrowing limit reached (${policy.max_books} books for ${card.member_type}s)`);
        if ((await db.query(
            `SELECT 1 FROM library_loans l JOIN library_copies c ON c.id = l.copy_id WHERE l.user_id = $1 AND l.returned_at IS NULL AND c.book_id = $2`,
            [userId, copy.book_id]
        )).rowCount) throw conflict("The member already has a copy of this book");
        let loan;
        try {
            loan = (await db.query(
                `INSERT INTO library_loans (copy_id, user_id, due_date, issued_by) VALUES ($1, $2, CURRENT_DATE + $3::int, $4) RETURNING *`,
                [copy.id, userId, policy.loan_days, req.user.id]
            )).rows[0];
        } catch (err) {
            if (err.code === "23505") throw new AppError(409, "COPY_UNAVAILABLE", "This copy is already issued");
            throw err;
        }
        await db.query("UPDATE library_copies SET status = 'issued' WHERE id = $1", [copy.id]);
        if (reservation) await db.query("UPDATE library_reservations SET status = 'fulfilled', updated_at = NOW() WHERE id = $1", [reservation.id]);
        // A member borrowing a book they were queued for leaves the queue.
        await db.query("UPDATE library_reservations SET status = 'fulfilled', updated_at = NOW() WHERE book_id = $1 AND user_id = $2 AND status = 'waiting'", [copy.book_id, userId]);
        await audit(req, { action: "library.issue", entity: "library_loan", entityId: loan.id, after: { userId, accessionNo, dueDate: loan.due_date } }, db);
        return { ...loan, accession_no: copy.accession_no, title: book.title };
    });
    notifyUsers([userId], { type: "library", title: `Book issued: ${out.title}`, body: `Due on ${out.due_date}`, link: "/library" });
    return out;
}

/** Return a copy; assesses the overdue fine and serves the reservation queue. */
async function returnCopy(req, { accessionNo }) {
    const out = await withTransaction(async (db) => {
        const copy = (await db.query("SELECT * FROM library_copies WHERE accession_no = $1 FOR UPDATE", [accessionNo])).rows[0];
        if (!copy) throw notFound("Copy");
        const loan = (await db.query("SELECT * FROM library_loans WHERE copy_id = $1 AND returned_at IS NULL FOR UPDATE", [copy.id])).rows[0];
        if (!loan) throw badRequest("This copy is not on loan");
        const today = (await db.query("SELECT CURRENT_DATE::text AS d")).rows[0].d;
        const card = (await db.query("SELECT member_type FROM library_cards WHERE user_id = $1", [loan.user_id])).rows[0];
        const policy = await policyFor(db, card?.member_type || "student");
        const fine = computeFine(loan.due_date, today, Number(policy.fine_per_day_paise));
        await db.query("UPDATE library_loans SET returned_at = NOW(), returned_by = $2 WHERE id = $1", [loan.id, req.user.id]);
        let fineRow = null;
        if (fine.amountPaise > 0) {
            fineRow = (await db.query(
                `INSERT INTO library_fines (user_id, loan_id, kind, amount_paise, days_overdue) VALUES ($1, $2, 'overdue', $3, $4) RETURNING *`,
                [loan.user_id, loan.id, fine.amountPaise, fine.days]
            )).rows[0];
        }
        const next = await releaseCopy(db, copy);
        await audit(req, { action: "library.return", entity: "library_loan", entityId: loan.id, after: { accessionNo, fine } }, db);
        return { loanId: loan.id, userId: loan.user_id, daysOverdue: fine.days, finePaise: fine.amountPaise, fine: fineRow, heldForReservation: !!next, next, copyId: copy.id };
    });
    await notifyReady(out.next, out.copyId);
    delete out.next;
    return out;
}

async function renew(req, loanId, { asLibrarian }) {
    return withTransaction(async (db) => {
        const loan = (await db.query("SELECT * FROM library_loans WHERE id = $1 FOR UPDATE", [loanId])).rows[0];
        if (!loan || loan.returned_at) throw notFound("Open loan");
        if (!asLibrarian && loan.user_id !== req.user.id) throw notFound("Open loan");
        const card = (await db.query("SELECT * FROM library_cards WHERE user_id = $1", [loan.user_id])).rows[0];
        await cardIsUsable(db, card);
        const policy = await policyFor(db, card.member_type);
        if (loan.renew_count >= policy.max_renewals) throw new AppError(409, "RENEWAL_LIMIT", `Maximum ${policy.max_renewals} renewals reached`);
        const overdue = (await db.query("SELECT $1::date < CURRENT_DATE AS o", [loan.due_date])).rows[0].o;
        if (overdue) throw new AppError(409, "OVERDUE", "Overdue books cannot be renewed; please return the book");
        const copy = (await db.query("SELECT book_id FROM library_copies WHERE id = $1", [loan.copy_id])).rows[0];
        if ((await db.query("SELECT 1 FROM library_reservations WHERE book_id = $1 AND status = 'waiting'", [copy.book_id])).rowCount)
            throw new AppError(409, "RESERVED", "Another member has reserved this book; it cannot be renewed");
        const { rows } = await db.query(
            "UPDATE library_loans SET due_date = GREATEST(due_date, CURRENT_DATE) + $2::int, renew_count = renew_count + 1 WHERE id = $1 RETURNING *", // extend from the current due date
            [loan.id, policy.loan_days]
        );
        await audit(req, { action: "library.renew", entity: "library_loan", entityId: loan.id, before: { dueDate: loan.due_date }, after: { dueDate: rows[0].due_date, renewCount: rows[0].renew_count } }, db);
        return rows[0];
    });
}

module.exports = {
    RESERVATION_HOLD_DAYS, DEFAULT_FINE_PER_DAY_PAISE, computeFine, ensureCard, cardIsUsable, policyFor, memberSummary,
    releaseCopy, notifyReady, expireHolds, issue, returnCopy, renew,
};
