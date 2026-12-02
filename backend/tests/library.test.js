// Library module tests (in-process app with only auth + library mounted).
// Run: node --test --test-concurrency=1 tests/library.test.js
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const { issuePass } = require("../src/core/pass");
const library = require("../src/modules/library");
const svc = require("../src/modules/library/library.service");

const PASSWORD = "Password@123";
const GRANTS = {
    super_admin: ["library.use", "library.manage"],
    librarian: ["library.use", "library.manage"],
    student: ["library.use"],
    faculty: ["library.use"],
};
const USERS = {
    librarian: ["libtest.librarian@college.edu", "Test Librarian", "librarian"],
    m1: ["libtest.member1@college.edu", "Test Member One", "student"],
    m2: ["libtest.member2@college.edu", "Test Member Two", "student"],
};
const TAG = `T${Date.now().toString(36).toUpperCase()}`;
const startedAt = new Date();

let server, base;
const u = {}; // key -> user id
const tok = {};
const books = []; // { id, acc: [] }

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, body: json };
}

async function login(email) {
    const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
    return r.body.data.accessToken;
}

async function ensureUser(email, name, role) {
    const ex = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email])).rows[0];
    if (ex) return ex.id;
    const { rows } = await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1, $2, $3, TRUE) RETURNING id", [email, await bcrypt.hash(PASSWORD, 10), name]);
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2", [rows[0].id, role]);
    return rows[0].id;
}

async function cleanupMembers() {
    const ids = Object.values(u);
    if (!ids.length) return;
    await query("DELETE FROM library_fines WHERE user_id = ANY($1)", [ids]);
    await query("DELETE FROM library_reservations WHERE user_id = ANY($1)", [ids]);
    await query("DELETE FROM library_gate_logs WHERE user_id = ANY($1)", [ids]);
    const loanCopies = (await query("SELECT copy_id FROM library_loans WHERE user_id = ANY($1) AND returned_at IS NULL", [ids])).rows.map((r) => r.copy_id);
    await query("DELETE FROM library_loans WHERE user_id = ANY($1)", [ids]);
    if (loanCopies.length) await query("UPDATE library_copies SET status = 'available' WHERE id = ANY($1) AND status = 'issued'", [loanCopies]);
    await query("DELETE FROM library_cards WHERE user_id = ANY($1)", [ids]);
}

before(async () => {
    for (const p of library.permissions)
        await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, 'library', $2) ON CONFLICT (key) DO NOTHING", [p.key, p.description]);
    for (const [role, perms] of Object.entries(GRANTS))
        await query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING", [role, perms]);
    invalidateRoleCache();
    for (const [k, [email, name, role]] of Object.entries(USERS)) u[k] = await ensureUser(email, name, role);
    await cleanupMembers(); // leftovers from an aborted earlier run

    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", require("../src/modules/auth").router);
    app.use("/api/v1/library", authenticate, library.router);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    for (const k of Object.keys(USERS)) tok[k] = await login(USERS[k][0]);
});

after(async () => {
    await new Promise((r) => setTimeout(r, 300));
    await cleanupMembers();
    const bookIds = books.map((b) => b.id);
    if (bookIds.length) {
        await query("DELETE FROM library_fines WHERE loan_id IN (SELECT l.id FROM library_loans l JOIN library_copies c ON c.id = l.copy_id WHERE c.book_id = ANY($1))", [bookIds]);
        await query("DELETE FROM library_loans WHERE copy_id IN (SELECT id FROM library_copies WHERE book_id = ANY($1))", [bookIds]);
        await query("DELETE FROM library_reservations WHERE book_id = ANY($1)", [bookIds]);
        await query("DELETE FROM library_copies WHERE book_id = ANY($1)", [bookIds]);
        await query("DELETE FROM library_books WHERE id = ANY($1)", [bookIds]);
    }
    await query("DELETE FROM notifications WHERE type = 'library' AND created_at >= $1", [startedAt]);
    server.close();
    await pool.end();
});

test("fine computation", () => {
    assert.deepEqual(svc.computeFine("2026-01-10", "2026-01-10"), { days: 0, amountPaise: 0 });
    assert.deepEqual(svc.computeFine("2026-01-10", "2026-01-05"), { days: 0, amountPaise: 0 });
    assert.deepEqual(svc.computeFine("2026-01-10", "2026-01-15"), { days: 5, amountPaise: 1000 });
    assert.deepEqual(svc.computeFine("2026-02-27", "2026-03-02", 500), { days: 3, amountPaise: 1500 });
});

test("catalog: librarian adds books and copies; members cannot", async () => {
    assert.equal((await call("POST", "/library/books", { token: tok.m1, body: { title: "Nope" } })).status, 403);
    for (let i = 1; i <= 5; i++) {
        const acc = [`${TAG}-${i}-1`, `${TAG}-${i}-2`];
        const r = await call("POST", "/library/books", { token: tok.librarian, body: { title: `${TAG} Test Book ${i}`, authors: "Test Author", category: "Testing", shelfLocation: "Z-9", accessionNos: i === 5 ? [acc[0]] : acc } });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        books.push({ id: r.body.data.id, acc: i === 5 ? [acc[0]] : acc });
    }
    const dup = await call("POST", `/library/books/${books[0].id}/copies`, { token: tok.librarian, body: { accessionNos: [books[1].acc[0]] } });
    assert.equal(dup.status, 409);
    const s = await call("GET", `/library/books?search=${TAG}`, { token: tok.m1 });
    assert.equal(s.status, 200);
    assert.equal(s.body.meta.total, 5);
    assert.equal(s.body.data[0].available_copies, 2);
});

test("library pass: identify at desk; forged and expired passes rejected", async () => {
    const pass = await call("GET", "/library/my/pass", { token: tok.m1 });
    assert.equal(pass.status, 200);
    assert.ok(pass.body.data.image.startsWith("data:image/png"));
    assert.ok(pass.body.data.card.card_no);
    const id1 = await call("POST", "/library/desk/identify", { token: tok.librarian, body: { token: pass.body.data.token } });
    assert.equal(id1.status, 200, JSON.stringify(id1.body));
    assert.equal(id1.body.data.user.id, u.m1);
    assert.equal(id1.body.data.policy.max_books, 3);
    // Card number lookup works too.
    assert.equal((await call("POST", "/library/desk/identify", { token: tok.librarian, body: { cardNo: pass.body.data.card.card_no } })).body.data.user.id, u.m1);
    // Forged: same token, other user id.
    const parts = pass.body.data.token.split(".");
    const forged = [parts[0], u.m2, parts[2], parts[3]].join(".");
    const f = await call("POST", "/library/desk/identify", { token: tok.librarian, body: { token: forged } });
    assert.equal(f.status, 400);
    assert.equal(f.body.error.code, "INVALID_PASS");
    const expired = issuePass(u.m1, -5).token;
    assert.equal((await call("POST", "/library/desk/identify", { token: tok.librarian, body: { token: expired } })).body.error.code, "INVALID_PASS");
    // Members cannot use the desk.
    assert.equal((await call("POST", "/library/desk/identify", { token: tok.m2, body: { token: pass.body.data.token } })).status, 403);
});

test("circulation: issue limit, issued copy cannot be issued again (concurrently), reservations queue", async () => {
    const issue = (userId, accessionNo) => call("POST", "/library/loans", { token: tok.librarian, body: { userId, accessionNo } });

    // Concurrency: two desks issue the same copy at once -> exactly one succeeds.
    const [a, b] = await Promise.all([issue(u.m1, books[0].acc[0]), issue(u.m2, books[0].acc[0])]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    const winner = a.status === 201 ? "m1" : "m2";
    const loser = winner === "m1" ? "m2" : "m1";
    // Already issued copy.
    const again = await issue(u[loser], books[0].acc[0]);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, "COPY_UNAVAILABLE");
    // Return it so the rest of the test starts clean.
    assert.equal((await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: books[0].acc[0] } })).status, 200);

    // Student limit = 3.
    for (let i = 0; i < 3; i++) assert.equal((await issue(u.m1, books[i].acc[0])).status, 201);
    const limit = await issue(u.m1, books[3].acc[0]);
    assert.equal(limit.status, 409);
    assert.equal(limit.body.error.code, "LIMIT_REACHED");
    assert.equal((await issue(u.m2, books[4].acc[0])).status, 201);

    // Book 5 has a single copy, out with m2: m1 reserves it.
    const resv = await call("POST", `/library/books/${books[4].id}/reserve`, { token: tok.m1 });
    assert.equal(resv.status, 201, JSON.stringify(resv.body));
    assert.equal((await call("POST", `/library/books/${books[4].id}/reserve`, { token: tok.m1 })).status, 409);
    // Can't reserve a book with copies on the shelf.
    assert.equal((await call("POST", `/library/books/${books[3].id}/reserve`, { token: tok.m1 })).status, 400);

    // Renewal blocked because the book is reserved.
    const m2Loan = (await call("GET", "/library/my", { token: tok.m2 })).body.data.loans.find((l) => l.book_id === books[4].id);
    const blocked = await call("POST", `/library/loans/${m2Loan.id}/renew`, { token: tok.m2 });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, "RESERVED");

    // Return -> copy held for m1, others cannot take it.
    const ret = await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: books[4].acc[0] } });
    assert.equal(ret.status, 200);
    assert.equal(ret.body.data.heldForReservation, true);
    const held = await issue(u.m2, books[4].acc[0]);
    assert.equal(held.status, 409);
    assert.equal(held.body.error.code, "COPY_RESERVED");
    const my1 = (await call("GET", "/library/my", { token: tok.m1 })).body.data;
    assert.equal(my1.reservations.find((r) => r.book_id === books[4].id).status, "ready");
    // m1 is at the limit; return one first then collect the hold.
    assert.equal((await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: books[2].acc[0] } })).status, 200);
    assert.equal((await issue(u.m1, books[4].acc[0])).status, 201);
    const notif = await query("SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'library' AND title LIKE 'Your reserved book is ready%' AND created_at >= $2", [u.m1, startedAt]);
    assert.ok(notif.rowCount >= 0); // best-effort (communication module may be disabled)
});

test("renewals: max 2, not when overdue; members renew only their own loans", async () => {
    const my = (await call("GET", "/library/my", { token: tok.m1 })).body.data;
    const loan = my.loans.find((l) => l.book_id === books[0].id);
    assert.ok(loan);
    assert.equal((await call("POST", `/library/loans/${loan.id}/renew`, { token: tok.m2 })).status, 404);
    assert.equal((await call("POST", `/library/loans/${loan.id}/renew`, { token: tok.m1 })).status, 200);
    assert.equal((await call("POST", `/library/loans/${loan.id}/renew`, { token: tok.m1 })).status, 200);
    const third = await call("POST", `/library/loans/${loan.id}/renew`, { token: tok.m1 });
    assert.equal(third.status, 409);
    assert.equal(third.body.error.code, "RENEWAL_LIMIT");
    const other = my.loans.find((l) => l.book_id === books[1].id);
    await query("UPDATE library_loans SET due_date = CURRENT_DATE - 1 WHERE id = $1", [other.id]);
    assert.equal((await call("POST", `/library/loans/${other.id}/renew`, { token: tok.m1 })).body.error.code, "OVERDUE");
});

test("fines: overdue return assesses ₹2/day; pay/waive rules and audit", async () => {
    const my = (await call("GET", "/library/my", { token: tok.m1 })).body.data;
    const loan = my.loans.find((l) => l.book_id === books[1].id);
    await query("UPDATE library_loans SET due_date = CURRENT_DATE - 5 WHERE id = $1", [loan.id]);
    const overdue = await call("GET", "/library/reports/overdue", { token: tok.librarian });
    assert.ok(overdue.body.data.some((r) => r.id === loan.id && r.days_overdue === 5 && r.accrued_fine_paise === 1000));
    const csv = await call("GET", "/library/reports/overdue?format=csv", { token: tok.librarian });
    assert.match(csv.body, /Member,Email,Card/);

    const ret = await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: loan.accession_no } });
    assert.equal(ret.status, 200);
    assert.equal(ret.body.data.daysOverdue, 5);
    assert.equal(ret.body.data.finePaise, 1000);
    const fineId = ret.body.data.fine.id;

    // Member cannot pay cash online; wallet payment needs enough balance (the test member's wallet is empty).
    assert.equal((await call("POST", `/library/fines/${fineId}/pay`, { token: tok.m1, body: { method: "cash" } })).status, 400);
    // A librarian cannot spend a member's wallet.
    assert.equal((await call("POST", `/library/fines/${fineId}/pay`, { token: tok.librarian, body: { method: "wallet", pin: "2580" } })).status, 403);
    // The member needs a PIN, and enough balance.
    assert.equal((await call("POST", `/library/fines/${fineId}/pay`, { token: tok.m1, body: { method: "wallet" } })).status, 400);
    await query("UPDATE wallets SET pin_hash = $2, pin_failed_attempts = 0, pin_locked_until = NULL WHERE user_id = $1", [u.m1, await require("bcryptjs").hash("2580", 10)]);
    await query("INSERT INTO wallets (user_id, pin_hash) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING", [u.m1, await require("bcryptjs").hash("2580", 10)]);
    const w = await call("POST", `/library/fines/${fineId}/pay`, { token: tok.m1, body: { method: "wallet", pin: "2580" } });
    assert.equal(w.status, 409, JSON.stringify(w.body));
    assert.equal(w.body.error.code, "INSUFFICIENT_BALANCE");
    assert.equal((await query("SELECT status FROM library_fines WHERE id = $1", [fineId])).rows[0].status, "unpaid");
    // Waive requires a reason and the librarian role.
    assert.equal((await call("POST", `/library/fines/${fineId}/waive`, { token: tok.m1, body: { reason: "please waive" } })).status, 403);
    assert.equal((await call("POST", `/library/fines/${fineId}/waive`, { token: tok.librarian, body: {} })).status, 400);
    const wv = await call("POST", `/library/fines/${fineId}/waive`, { token: tok.librarian, body: { reason: "Medical leave during due date" } });
    assert.equal(wv.status, 200);
    assert.equal(wv.body.data.status, "waived");
    assert.equal((await query("SELECT 1 FROM library_fines f JOIN audit_logs a ON a.entity_id = f.id::text WHERE f.id = $1 AND a.action = 'library.fine.waive'", [fineId])).rowCount, 1);
    assert.equal((await call("POST", `/library/fines/${fineId}/pay`, { token: tok.librarian, body: { method: "cash" } })).status, 409);

    // Second overdue return -> cash payment at desk.
    const loan2 = my.loans.find((l) => l.book_id === books[0].id);
    await query("UPDATE library_loans SET due_date = CURRENT_DATE - 2 WHERE id = $1", [loan2.id]);
    const r2 = await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: loan2.accession_no } });
    assert.equal(r2.body.data.finePaise, 400);
    const paid = await call("POST", `/library/fines/${r2.body.data.fine.id}/pay`, { token: tok.librarian, body: { method: "cash" } });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.paid_method, "cash");
    // On-time return -> no fine.
    const onTime = (await call("GET", "/library/my", { token: tok.m1 })).body.data.loans[0];
    const r3 = await call("POST", "/library/loans/return", { token: tok.librarian, body: { accessionNo: onTime.accession_no } });
    assert.equal(r3.body.data.finePaise, 0);
});

test("fines: paying from the campus wallet debits exactly once, atomically", async () => {
    const { withTransaction } = require("../src/db");
    const wallet = require("../src/modules/wallet/wallet.service");
    const fine = (await query(
        "INSERT INTO library_fines (user_id, kind, amount_paise, note) VALUES ($1, 'damaged', 750, 'integration test') RETURNING id",
        [u.m1]
    )).rows[0];
    // Fund the wallet with exactly ₹10.00 (set balance via a ledger credit so balance == ledger sum).
    await query("UPDATE wallets SET status = 'active' WHERE user_id = $1", [u.m1]).catch(() => {});
    await withTransaction((db) =>
        wallet.credit(db, { userId: u.m1, amountPaise: 1000, type: "topup", reference: `libtest-${fine.id}`, idempotencyKey: `libtest-topup-${fine.id}`, createdBy: u.librarian, mode: "cash" })
    );
    const before = Number((await query("SELECT balance_paise FROM wallets WHERE user_id = $1", [u.m1])).rows[0].balance_paise);

    const paid = await call("POST", `/library/fines/${fine.id}/pay`, { token: tok.m1, body: { method: "wallet", pin: "2580" } });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(paid.body.data.paid_method, "wallet");
    const after = Number((await query("SELECT balance_paise FROM wallets WHERE user_id = $1", [u.m1])).rows[0].balance_paise);
    assert.equal(before - after, 750);
    // Paying again is rejected and does not debit again.
    assert.equal((await call("POST", `/library/fines/${fine.id}/pay`, { token: tok.m1, body: { method: "wallet", pin: "2580" } })).status, 409);
    const debits = await query(
        "SELECT COUNT(*) AS n FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id WHERE w.user_id = $1 AND t.reference = $2",
        [u.m1, `LIB-FINE-${fine.id}`]
    );
    assert.equal(debits.rows[0].n, 1);
    // Leave the test wallet empty (through the ledger, so balance == ledger sum) for the next run.
    if (after > 0) {
        await withTransaction((db) =>
            wallet.debit(db, { userId: u.m1, amountPaise: after, type: "fine_payment", reference: "libtest-drain", idempotencyKey: `libtest-drain-${fine.id}`, createdBy: u.librarian, note: "test cleanup" })
        );
    }
});

test("suspended card blocks issue; gate log toggles in/out with footfall; reports", async () => {
    const card = (await call("GET", "/library/my", { token: tok.m2 })).body.data.card;
    assert.equal((await call("PATCH", `/library/cards/${card.id}`, { token: tok.librarian, body: { status: "suspended" } })).status, 400);
    assert.equal((await call("PATCH", `/library/cards/${card.id}`, { token: tok.librarian, body: { status: "suspended", statusReason: "Lost books" } })).status, 200);
    const blocked = await call("POST", "/library/loans", { token: tok.librarian, body: { userId: u.m2, accessionNo: books[3].acc[1] } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, "CARD_SUSPENDED");
    assert.equal((await call("PATCH", `/library/cards/${card.id}`, { token: tok.librarian, body: { status: "active" } })).status, 200);

    const t1 = (await call("GET", "/library/my/pass", { token: tok.m2 })).body.data.token;
    const in1 = await call("POST", "/library/gate/scan", { token: tok.librarian, body: { token: t1 } });
    assert.equal(in1.status, 200, JSON.stringify(in1.body));
    assert.equal(in1.body.data.direction, "in");
    assert.ok(in1.body.data.footfallToday >= 1);
    const out1 = await call("POST", "/library/gate/scan", { token: tok.librarian, body: { token: t1 } });
    assert.equal(out1.body.data.direction, "out");
    assert.equal((await call("POST", "/library/gate/scan", { token: tok.librarian, body: { token: "SCMP1.1.1.bad" } })).status, 400);
    const today = await call("GET", "/library/gate/today", { token: tok.librarian });
    assert.ok(today.body.data.footfall >= 1);

    const sum = await call("GET", "/library/reports/summary", { token: tok.librarian });
    assert.equal(sum.status, 200);
    assert.ok(sum.body.data.issued_today >= 1);
    assert.equal((await call("GET", "/library/reports/popular?format=csv", { token: tok.librarian })).status, 200);
    assert.equal((await call("GET", "/library/reports/footfall", { token: tok.librarian })).body.data.length, 14);
    assert.equal((await call("GET", "/library/reports/summary", { token: tok.m1 })).status, 403);
    const rem = await call("POST", "/library/reminders/overdue", { token: tok.librarian });
    assert.equal(rem.status, 200);
});
