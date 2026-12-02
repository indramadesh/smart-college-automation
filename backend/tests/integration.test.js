// Cross-module integration + regression tests for issues found in review.
// Run: node --test --test-concurrency=1 tests/integration.test.js  (needs the seeded demo database)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { createApp } = require("../src/app");
const { pool, query } = require("../src/db");

let server;
let base;
const PASSWORD = "Password@123";
const tokens = {};

async function call(method, path, { token, body, headers } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(headers || {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

async function login(email) {
    if (tokens[email]) return tokens[email];
    const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
    tokens[email] = r.body.data.accessToken;
    return tokens[email];
}

before(async () => {
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server.close();
    await pool.end();
});

test("X-Forwarded-For is not trusted unless TRUST_PROXY is configured", () => {
    assert.equal(process.env.TRUST_PROXY, undefined);
    assert.equal(createApp().get("trust proxy"), false);
});

test("wallet PIN: a parallel burst of wrong guesses gets at most 5 tries, then the PIN is locked", async () => {
    const email = "student20@college.edu";
    const token = await login(email);
    const uid = (await query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
    await query("INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [uid]);
    await query("UPDATE wallets SET pin_hash = $2, pin_failed_attempts = 0, pin_locked_until = NULL WHERE user_id = $1", [uid, await bcrypt.hash("2580", 10)]);
    try {
        const guesses = Array.from({ length: 20 }, (_, i) => String(1000 + i));
        const results = await Promise.all(guesses.map((pin) => call("POST", "/wallet/me/pay-token", { token, body: { pin } })));
        const invalid = results.filter((r) => r.body?.error?.code === "PIN_INVALID").length;
        const locked = results.filter((r) => r.body?.error?.code === "PIN_LOCKED").length;
        assert.ok(invalid <= 4, `at most 4 'incorrect' answers before the 5th locks (got ${invalid})`);
        assert.equal(invalid + locked, 20, JSON.stringify(results.map((r) => r.body?.error?.code)));
        // Even the correct PIN is refused while locked.
        const right = await call("POST", "/wallet/me/pay-token", { token, body: { pin: "2580" } });
        assert.equal(right.status, 423);
    } finally {
        await query("UPDATE wallets SET pin_hash = NULL, pin_failed_attempts = 0, pin_locked_until = NULL WHERE user_id = $1", [uid]);
    }
});

test("staff module cannot be used by an admin to modify a super administrator", async () => {
    const admin = await login("registrar@college.edu");
    const r = await call("POST", "/staff", {
        token: admin,
        body: { fullName: "System Administrator", email: "admin@college.edu", staffType: "vendor", linkExisting: true },
    });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    const roles = (await query(
        "SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE u.email = 'admin@college.edu'"
    )).rows.map((x) => x.key);
    assert.deepEqual(roles, ["super_admin"]);
});

test("one UPI reference cannot be credited both as a wallet top-up and as a fee payment", async () => {
    const accountant = await login("accounts@college.edu");
    // Any student with an open invoice (from the finance demo data).
    const invoice = (await query(
        `SELECT i.id, s.user_id FROM student_fee_invoices i JOIN students s ON s.id = i.student_id
          WHERE i.status IN ('unpaid','partial') AND i.gross_paise - i.concession_paise + i.late_fee_paise - i.paid_paise > 100
          ORDER BY i.id DESC LIMIT 1`
    )).rows[0];
    assert.ok(invoice, "demo data has an open invoice");
    const student = { user_id: invoice.user_id };
    const ref = `UPI-INTEG-${crypto.randomBytes(5).toString("hex")}`;

    const topup = await call("POST", "/wallet/topups", {
        token: accountant,
        body: { userId: student.user_id, amountPaise: 100, mode: "upi", reference: ref, idempotencyKey: `integ-${ref}` },
    });
    assert.equal(topup.status, 201, JSON.stringify(topup.body));

    const fee = await call("POST", `/finance/invoices/${invoice.id}/payments`, {
        token: accountant,
        body: { amountPaise: 100, mode: "upi", reference: ref.toLowerCase() },
    });
    assert.equal(fee.status, 409, JSON.stringify(fee.body));
    assert.equal((await query("SELECT COUNT(*) AS n FROM fee_payments WHERE LOWER(reference) = LOWER($1)", [ref])).rows[0].n, 0);

    // Clean up: return the ₹1.00 through the ledger so balance == ledger sum.
    const { withTransaction } = require("../src/db");
    await withTransaction((db) =>
        require("../src/modules/wallet/wallet.service").debit(db, {
            userId: student.user_id, amountPaise: 100, type: "fine_payment", reference: `${ref}-cleanup`,
            idempotencyKey: `integ-cleanup-${ref}`, createdBy: student.user_id, note: "integration test cleanup",
        })
    );
});

test("closing an attendance session records students on approved leave as excused", async () => {
    const faculty = await login("ravi@college.edu");
    const st = (await query("SELECT s.id, s.section_id FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = 'student4@college.edu'")).rows[0];
    const alloc = (await query(
        `SELECT sa.id FROM subject_allocations sa JOIN faculty f ON f.id = sa.faculty_id JOIN users u ON u.id = f.user_id
          WHERE u.email = 'ravi@college.edu' AND sa.section_id = $1 LIMIT 1`,
        [st.section_id]
    )).rows[0];
    const leaveType = (await query("SELECT id FROM leave_types WHERE applies_to = 'student' LIMIT 1")).rows[0];
    await query("UPDATE attendance_sessions SET status = 'closed', closed_at = NOW() WHERE status = 'active' AND section_id = $1", [st.section_id]);

    // A full-day approved leave for today (inserted directly; the leave workflow itself is covered in leave.test.js).
    const lr = await query(
        `INSERT INTO leave_requests (user_id, applicant_kind, student_id, department_id, leave_type_id, start_date, end_date, days, reason, status)
         SELECT s.user_id, 'student', s.id, s.department_id, $2, CURRENT_DATE, CURRENT_DATE, 1, 'ZZTEST integration', 'approved'
           FROM students s WHERE s.id = $1
         RETURNING id`,
        [st.id, leaveType.id]
    );
    try {
        const s = await call("POST", "/attendance/sessions", { token: faculty, body: { allocationId: alloc.id, durationMinutes: 5 } });
        assert.equal(s.status, 201, JSON.stringify(s.body));
        await call("POST", `/attendance/sessions/${s.body.data.id}/close`, { token: faculty });
        const rec = (await query("SELECT status, correction_reason FROM attendance_records WHERE session_id = $1 AND student_id = $2", [s.body.data.id, st.id])).rows[0];
        assert.equal(rec.status, "excused");
        assert.equal(rec.correction_reason, "Approved leave");
        const others = (await query("SELECT COUNT(*) AS n FROM attendance_records WHERE session_id = $1 AND status = 'absent'", [s.body.data.id])).rows[0].n;
        assert.ok(others > 0, "classmates without leave are still absent");
    } finally {
        await query("DELETE FROM leave_requests WHERE id = $1", [lr.rows[0].id]);
    }
});

test("fees: pending UPI submissions are reserved, backdating is bounded, duplicates and look-alike references are caught", async () => {
    const accountant = await login("accounts@college.edu");
    // A fresh one-off invoice for student6 (₹10.00), so the test does not depend on demo balances.
    const st = (await query("SELECT s.id, u.email FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = 'student6@college.edu'")).rows[0];
    const today = new Date().toISOString().slice(0, 10);
    const inv = await call("POST", "/finance/invoices", {
        token: accountant,
        body: { studentId: st.id, title: "QA integration invoice", dueDate: today, items: [{ description: "QA", amountPaise: 1000 }] },
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const invoiceId = inv.body.data.id || inv.body.data.invoice?.id;
    const student = await login("student6@college.edu");
    const ref = `QA-INT-${Date.now()}`;

    // Student submits ₹4 by UPI (pending) — the accountant can no longer record the full ₹10.
    const sub = await call("POST", `/finance/invoices/${invoiceId}/submit-payment`, { token: student, body: { amountPaise: 400, mode: "upi", reference: ref, paidOn: today } });
    assert.ok([200, 201].includes(sub.status), JSON.stringify(sub.body));
    const full = await call("POST", `/finance/invoices/${invoiceId}/payments`, { token: accountant, body: { amountPaise: 1000, mode: "cash", idempotencyKey: `qa-full-${Date.now()}` } });
    assert.equal(full.status, 409, "pending ₹4 stays reserved");

    // Same reference with separators added is still a duplicate.
    const lookAlike = await call("POST", `/finance/invoices/${invoiceId}/payments`, {
        token: accountant,
        body: { amountPaise: 100, mode: "upi", reference: ref.replace(/-/g, " - "), idempotencyKey: `qa-dup-${Date.now()}` },
    });
    assert.equal(lookAlike.status, 409);

    // Dates before the invoice was issued are refused.
    const backdated = await call("POST", `/finance/invoices/${invoiceId}/payments`, { token: accountant, body: { amountPaise: 100, mode: "cash", paidOn: "1999-01-01" } });
    assert.equal(backdated.status, 400);

    // Two identical key-less submissions at once record ONE payment.
    const [a, b] = await Promise.all([
        call("POST", `/finance/invoices/${invoiceId}/payments`, { token: accountant, body: { amountPaise: 100, mode: "cash" } }),
        call("POST", `/finance/invoices/${invoiceId}/payments`, { token: accountant, body: { amountPaise: 100, mode: "cash" } }),
    ]);
    assert.ok([a.status, b.status].every((s) => s === 201 || s === 200), JSON.stringify([a.body, b.body]));
    const count = (await query("SELECT COUNT(*) AS n FROM fee_payments WHERE invoice_id = $1 AND mode = 'cash' AND status = 'verified'", [invoiceId])).rows[0].n;
    assert.equal(count, 1, "double submission recorded once");

    // Clean up: cancel is impossible once paid, so leave the QA invoice but reject the pending submission.
    const pendingId = (await query("SELECT id FROM fee_payments WHERE invoice_id = $1 AND status = 'pending'", [invoiceId])).rows[0]?.id;
    if (pendingId) await call("POST", `/finance/payments/${pendingId}/reject`, { token: accountant, body: { reason: "QA integration cleanup" } });
});
