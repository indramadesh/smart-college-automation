// Fee & Finance tests. Run: node --test --test-concurrency=1 tests/finance.test.js
// Uses demo students student1 (linked to parent@college.edu) and student2, a test-only structure ("ZZTEST …")
// and a test accountant; everything the test creates is removed again.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const authModule = require("../src/modules/auth");
const financeModule = require("../src/modules/finance");
const walletModule = require("../src/modules/wallet");

const PASSWORD = "Password@123";
const ACCOUNTANT = "zz.fin.accounts@college.edu";
const PREFIX = "ZZTEST";

const GRANTS = {
    student: ["finance.read_own", "wallet.use"],
    parent: ["finance.read_own", "wallet.guardian"],
    accountant: ["finance.read_all", "finance.manage", "finance.collect", "finance.concession", "wallet.topup"],
    admin: ["finance.read_all", "wallet.manage"],
    principal: ["finance.read_all"],
    super_admin: [...financeModule.permissions, ...walletModule.permissions].map((p) => p.key),
};

let server;
let base;
const key = () => crypto.randomUUID();
const S = {};
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const shift = (days) => new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400000).toISOString().slice(0, 10);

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
    return { token: r.body.data.accessToken, user: r.body.data.user };
}

/** Remove every finance row created by this test (structures/invoices tagged ZZTEST). */
async function cleanup() {
    const inv = (await query(
        `SELECT id FROM student_fee_invoices WHERE title LIKE '${PREFIX}%' OR structure_id IN (SELECT id FROM fee_structures WHERE name LIKE '${PREFIX}%')`
    )).rows.map((r) => r.id);
    if (inv.length) {
        await query("DELETE FROM fee_receipts WHERE invoice_id = ANY($1)", [inv]);
        // Wallet ledger rows for fee payments stay (the ledger is append-only); only the payment link goes.
        await query("DELETE FROM fee_payments WHERE invoice_id = ANY($1)", [inv]);
        await query("DELETE FROM fee_concessions WHERE invoice_id = ANY($1)", [inv]);
        await query("DELETE FROM student_fee_invoices WHERE id = ANY($1)", [inv]);
    }
    await query(`DELETE FROM fee_structures WHERE name LIKE '${PREFIX}%'`);
    await query(`DELETE FROM fee_heads WHERE code LIKE '${PREFIX}%'`);
}

function buildApp() {
    const app = express();
    app.use(express.json());
    const api = express.Router();
    api.use(authModule.basePath, authModule.router);
    api.use(financeModule.basePath, authenticate, financeModule.router);
    api.use(walletModule.basePath, authenticate, walletModule.router);
    app.use("/api/v1", api);
    app.use(errorHandler);
    return app;
}

before(async () => {
    for (const m of [financeModule, walletModule]) {
        for (const p of m.permissions) {
            await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING", [p.key, m.key, p.description]);
        }
    }
    for (const [role, perms] of Object.entries(GRANTS)) {
        await query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING", [role, perms]);
    }
    invalidateRoleCache();
    let u = (await query("SELECT id FROM users WHERE LOWER(email) = $1", [ACCOUNTANT])).rows[0];
    if (!u) u = (await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1,$2,'ZZ Test Accountant',TRUE) RETURNING id", [ACCOUNTANT, await bcrypt.hash(PASSWORD, 10)])).rows[0];
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = 'accountant' ON CONFLICT DO NOTHING", [u.id]);
    await cleanup();

    server = buildApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await cleanup();
    await query("DELETE FROM users WHERE LOWER(email) = $1", [ACCOUNTANT]);
    await pool.end();
});

test("setup: fee heads + structure (accountant only), lookups", async () => {
    S.acc = await login(ACCOUNTANT);
    S.s1 = await login("student1@college.edu");
    S.s2 = await login("student2@college.edu");
    S.parent = await login("parent@college.edu");
    S.sid1 = S.s1.user.student.id;
    S.sid2 = S.s2.user.student.id;

    const lk = await call("GET", "/finance/lookups", { token: S.acc.token });
    assert.equal(lk.status, 200);
    const course = lk.body.data.courses.find((c) => c.code === "BTCSE");
    const year = lk.body.data.academicYears.find((y) => y.is_current) || lk.body.data.academicYears[0];
    S.secA = lk.body.data.sections.find((s) => s.label === "BTCSE-S3-A");

    assert.equal((await call("POST", "/finance/heads", { token: S.s1.token, body: { code: `${PREFIX}T`, name: "x", category: "tuition" } })).status, 403);
    const h1 = await call("POST", "/finance/heads", { token: S.acc.token, body: { code: `${PREFIX}TUI`, name: "ZZ Tuition", category: "tuition" } });
    const h2 = await call("POST", "/finance/heads", { token: S.acc.token, body: { code: `${PREFIX}LAB`, name: "ZZ Lab", category: "lab" } });
    assert.equal(h1.status, 201, JSON.stringify(h1.body));
    S.heads = [h1.body.data.id, h2.body.data.id];

    const bad = await call("POST", "/finance/structures", { token: S.acc.token, body: { name: `${PREFIX} dup`, courseId: course.id, academicYearId: year.id, semester: 3, items: [{ feeHeadId: S.heads[0], amountPaise: 100 }, { feeHeadId: S.heads[0], amountPaise: 100 }] } });
    assert.equal(bad.status, 400, "duplicate head rejected");
    assert.equal((await call("POST", "/finance/structures", { token: S.acc.token, body: { name: `${PREFIX} float`, courseId: course.id, academicYearId: year.id, semester: 3, items: [{ feeHeadId: S.heads[0], amountPaise: 100.5 }] } })).status, 400);

    const st = await call("POST", "/finance/structures", {
        token: S.acc.token,
        body: { name: `${PREFIX} Sem 3 fees`, courseId: course.id, academicYearId: year.id, semester: 3, lateFeePerDayPaise: 1000, lateFeeCapPaise: 5000, items: [{ feeHeadId: S.heads[0], amountPaise: 5000000 }, { feeHeadId: S.heads[1], amountPaise: 250050 }] },
    });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal(Number(st.body.data.total_paise), 5250050);
    S.structure = st.body.data;
});

test("generate invoices: idempotent, section must match, notifications", async () => {
    const body = { structureId: S.structure.id, studentIds: [S.sid1, S.sid2], dueDate: shift(15) };
    assert.equal((await call("POST", "/finance/invoices/generate", { token: S.s1.token, body })).status, 403);
    const wrongSec = (await call("GET", "/finance/lookups", { token: S.acc.token })).body.data.sections.find((s) => s.label.startsWith("BTECE"));
    assert.equal((await call("POST", "/finance/invoices/generate", { token: S.acc.token, body: { ...body, sectionId: wrongSec.id } })).status, 400);

    const g1 = await call("POST", "/finance/invoices/generate", { token: S.acc.token, body });
    assert.equal(g1.status, 201, JSON.stringify(g1.body));
    assert.equal(g1.body.data.createdCount, 2);
    const g2 = await call("POST", "/finance/invoices/generate", { token: S.acc.token, body });
    assert.equal(g2.body.data.createdCount, 0, "no duplicates on re-run");
    assert.equal(g2.body.data.skippedExisting, 2);
    // Concurrent generation also cannot duplicate.
    const conc = await Promise.all([1, 2, 3].map(() => call("POST", "/finance/invoices/generate", { token: S.acc.token, body })));
    assert.ok(conc.every((r) => r.status === 201 && r.body.data.createdCount === 0));
    const n = (await query("SELECT COUNT(*)::int n FROM student_fee_invoices WHERE structure_id = $1", [S.structure.id])).rows[0].n;
    assert.equal(n, 2);

    const list = await call("GET", `/finance/invoices?structureId=${S.structure.id}`, { token: S.acc.token });
    S.inv1 = list.body.data.find((i) => i.student_id === S.sid1);
    S.inv2 = list.body.data.find((i) => i.student_id === S.sid2);
    assert.equal(Number(S.inv1.balance_paise), 5250050);
    assert.equal(S.inv1.status, "unpaid");
    assert.match(S.inv1.invoice_no, /^INV-\d{4}-\d{6}$/);
    const detail = await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.acc.token });
    assert.equal(detail.body.data.items.length, 2);
    const notif = await query("SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'fee' AND title LIKE 'New fee invoice%'", [S.s1.user.id]);
    assert.ok(notif.rowCount >= 1);
});

test("scoping: student sees only own invoices; parent sees child's; others forbidden", async () => {
    const mine = await call("GET", "/finance/invoices?pageSize=200", { token: S.s2.token });
    assert.equal(mine.status, 200);
    assert.ok(mine.body.data.length >= 1);
    assert.ok(mine.body.data.every((i) => i.student_id === S.sid2));
    assert.equal((await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.s2.token })).status, 403);
    assert.equal((await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.parent.token })).status, 200);
    assert.equal((await call("GET", `/finance/invoices/${S.inv2.id}`, { token: S.parent.token })).status, 403);
    assert.equal((await call("GET", "/finance/reports/outstanding", { token: S.s1.token })).status, 403);
    assert.equal((await call("POST", `/finance/invoices/${S.inv2.id}/submit-payment`, { token: S.s1.token, body: { amountPaise: 100, reference: "123456789012", paidOn: today() } })).status, 403);
    const my = await call("GET", "/finance/my", { token: S.parent.token });
    assert.equal(my.body.data.length, 1);
    assert.equal(my.body.data[0].student.id, S.sid1);
    // Faculty (no finance permission) cannot read anything.
    const ravi = await login("ravi@college.edu");
    assert.equal((await call("GET", "/finance/invoices", { token: ravi.token })).status, 403);
});

test("payments: partial, overpayment rejected, sequential gap-free receipts, idempotent record", async () => {
    const pay = (inv, amountPaise, extra = {}) => call("POST", `/finance/invoices/${inv.id}/payments`, { token: S.acc.token, body: { amountPaise, mode: "cash", ...extra } });
    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/payments`, { token: S.s1.token, body: { amountPaise: 100, mode: "cash" } })).status, 403);
    assert.equal((await pay(S.inv1, 100, { mode: "upi" })).status, 400, "UPI needs a reference");
    assert.equal((await pay(S.inv1, 100, { mode: "wallet", reference: "x" })).status, 400, "wallet mode not recordable by hand");
    assert.equal((await pay(S.inv1, 100, { paidOn: shift(2) })).status, 400, "future date");

    const over = await pay(S.inv1, 5250051);
    assert.equal(over.status, 409);
    assert.equal(over.body.error.code, "OVERPAYMENT");

    const k = key();
    const p1 = await pay(S.inv1, 1000000, { idempotencyKey: k });
    assert.equal(p1.status, 201, JSON.stringify(p1.body));
    assert.equal(p1.body.data.invoice.status, "partial");
    assert.equal(Number(p1.body.data.invoice.balance_paise), 4250050);
    assert.equal(p1.body.data.payment.status, "verified");
    const again = await pay(S.inv1, 1000000, { idempotencyKey: k });
    assert.equal(again.body.data.replayed, true);
    assert.equal(again.body.data.receipt.receipt_no, p1.body.data.receipt.receipt_no);
    assert.equal(Number(again.body.data.invoice.paid_paise), 1000000, "replay did not double count");

    const p2 = await pay(S.inv1, 250050, { mode: "cheque", reference: `CHQ${Date.now()}` });
    const p3 = await pay(S.inv2, 1000);
    // Concurrent payments on both invoices: receipt numbers stay unique and consecutive.
    // Distinct payments carry distinct idempotency keys (as the UI sends); identical key-less submissions
    // within a minute are deliberately treated as one (double-click protection).
    const ck = () => `conc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const conc = await Promise.all([pay(S.inv1, 100, { idempotencyKey: ck() }), pay(S.inv2, 100, { idempotencyKey: ck() }), pay(S.inv1, 100, { idempotencyKey: ck() }), pay(S.inv2, 100, { idempotencyKey: ck() })]);
    assert.ok(conc.every((r) => r.status === 201));
    const nums = [p1, p2, p3, ...conc].map((r) => r.body.data.receipt.receipt_no);
    assert.equal(new Set(nums).size, nums.length, "unique");
    for (const n of nums) assert.match(n, /^RCPT-\d{4}-\d{6}$/);
    const seq = nums.map((n) => Number(n.slice(-6))).sort((a, b) => a - b);
    for (let i = 1; i < seq.length; i++) assert.equal(seq[i], seq[i - 1] + 1, `gap-free: ${seq}`);

    // Concurrent attempts to pay the full remaining balance: only one can succeed.
    const bal = Number((await call("GET", `/finance/invoices/${S.inv2.id}`, { token: S.acc.token })).body.data.balance_paise);
    // Three different clerks (distinct keys) racing for the same balance.
    const race = await Promise.all([pay(S.inv2, bal, { idempotencyKey: ck() }), pay(S.inv2, bal, { idempotencyKey: ck() }), pay(S.inv2, bal, { idempotencyKey: ck() })]);
    assert.equal(race.filter((r) => r.status === 201).length, 1);
    assert.ok(race.filter((r) => r.status !== 201).every((r) => r.status === 409));
    const inv2 = (await call("GET", `/finance/invoices/${S.inv2.id}`, { token: S.acc.token })).body.data;
    assert.equal(inv2.status, "paid");
    assert.equal(Number(inv2.balance_paise), 0);
    assert.equal((await pay(S.inv2, 1)).body.error.code, "ALREADY_PAID");

    // Receipt view is printable data; scoping applies.
    const rid = p1.body.data.receipt.id;
    const rv = await call("GET", `/finance/receipts/${rid}`, { token: S.s1.token });
    assert.equal(rv.status, 200);
    assert.equal(rv.body.data.receipt_no, p1.body.data.receipt.receipt_no);
    assert.equal((await call("GET", `/finance/receipts/${rid}`, { token: S.s2.token })).status, 403);
    // DB-level guard against overpayment.
    await assert.rejects(query("UPDATE student_fee_invoices SET paid_paise = gross_paise + 1 WHERE id = $1", [S.inv2.id]), /check constraint/);
});

test("pending UPI verification: only verified counts; reserve; reject; duplicate reference blocked", async () => {
    const before = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.s1.token })).body.data;
    const bal = Number(before.balance_paise);
    const ref = `${Date.now()}`.slice(-12).padStart(12, "4");
    const sub = await call("POST", `/finance/invoices/${S.inv1.id}/submit-payment`, { token: S.s1.token, body: { amountPaise: 500000, reference: ref, paidOn: today() } });
    assert.equal(sub.status, 201, JSON.stringify(sub.body));
    assert.equal(sub.body.data.status, "pending");
    const mid = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.s1.token })).body.data;
    assert.equal(Number(mid.paid_paise), Number(before.paid_paise), "pending does not count");
    assert.equal(Number(mid.pending_paise), 500000);
    // Pending amount reserves the balance.
    const tooMuch = await call("POST", `/finance/invoices/${S.inv1.id}/submit-payment`, { token: S.parent.token, body: { amountPaise: bal - 500000 + 1, reference: `9${ref.slice(1)}`, paidOn: today() } });
    assert.equal(tooMuch.status, 409);
    // Same UPI reference cannot be submitted twice.
    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/submit-payment`, { token: S.s1.token, body: { amountPaise: 100, reference: ref, paidOn: today() } })).status, 409);
    // Student cannot verify their own payment.
    assert.equal((await call("POST", `/finance/payments/${sub.body.data.id}/verify`, { token: S.s1.token })).status, 403);

    const pend = await call("GET", "/finance/payments?status=pending", { token: S.acc.token });
    assert.ok(pend.body.data.some((p) => p.id === sub.body.data.id));
    const v = await call("POST", `/finance/payments/${sub.body.data.id}/verify`, { token: S.acc.token });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(Number(v.body.data.invoice.paid_paise), Number(before.paid_paise) + 500000);
    assert.match(v.body.data.receipt.receipt_no, /^RCPT-/);
    assert.equal((await call("POST", `/finance/payments/${sub.body.data.id}/verify`, { token: S.acc.token })).status, 409, "cannot verify twice");

    const sub2 = await call("POST", `/finance/invoices/${S.inv1.id}/submit-payment`, { token: S.parent.token, body: { amountPaise: 1000, reference: `8${ref.slice(1)}`, paidOn: today() } });
    assert.equal(sub2.status, 201);
    const rj = await call("POST", `/finance/payments/${sub2.body.data.id}/reject`, { token: S.acc.token, body: { reason: "Reference not found in bank statement" } });
    assert.equal(rj.body.data.status, "rejected");
    assert.equal((await call("POST", `/finance/payments/${sub2.body.data.id}/verify`, { token: S.acc.token })).status, 409);
    // A rejected reference may be resubmitted (e.g. typo fixed).
    const sub3 = await call("POST", `/finance/invoices/${S.inv1.id}/submit-payment`, { token: S.parent.token, body: { amountPaise: 1000, reference: `8${ref.slice(1)}`, paidOn: today() } });
    assert.equal(sub3.status, 201);
    await call("POST", `/finance/payments/${sub3.body.data.id}/reject`, { token: S.acc.token, body: { reason: "Test cleanup" } });
});

test("concessions: amount and percent, cannot exceed outstanding, audited", async () => {
    const inv = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.acc.token })).body.data;
    const bal = Number(inv.balance_paise);
    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/concessions`, { token: S.s1.token, body: { kind: "concession", basis: "amount", amountPaise: 100, reason: "x y z" } })).status, 403);
    const c1 = await call("POST", `/finance/invoices/${S.inv1.id}/concessions`, { token: S.acc.token, body: { kind: "scholarship", basis: "percent", percent: 10, reason: "Merit scholarship" } });
    assert.equal(c1.status, 201, JSON.stringify(c1.body));
    assert.equal(Number(c1.body.data.amount_paise), Math.floor(5250050 * 0.1));
    const after1 = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.acc.token })).body.data;
    assert.equal(Number(after1.balance_paise), bal - 525005);
    const tooBig = await call("POST", `/finance/invoices/${S.inv1.id}/concessions`, { token: S.acc.token, body: { kind: "waiver", basis: "amount", amountPaise: Number(after1.balance_paise) + 1, reason: "Too big" } });
    assert.equal(tooBig.status, 409);
    assert.ok((await query("SELECT 1 FROM audit_logs WHERE action = 'finance.concession.create' AND entity_id = $1", [String(S.inv1.id)])).rowCount);
    const detail = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.s1.token })).body.data;
    assert.equal(detail.concessions.length, 1);
});

test("pay from wallet: PIN required, atomic debit + receipt, overpay rejected without debiting, idempotent", async () => {
    const inv = (await call("GET", `/finance/invoices/${S.inv1.id}`, { token: S.s1.token })).body.data;
    const bal = Number(inv.balance_paise);
    // Fund student1's wallet with exactly the balance at the counter, set a PIN.
    const w0 = (await call("GET", "/wallet/me", { token: S.s1.token })).body.data;
    const origPin = (await query("SELECT pin_hash FROM wallets WHERE user_id = $1", [S.s1.user.id])).rows[0].pin_hash;
    await query("UPDATE wallets SET pin_hash = $2, pin_failed_attempts = 0, pin_locked_until = NULL WHERE user_id = $1", [S.s1.user.id, await bcrypt.hash("5937", 10)]);
    const top = await call("POST", "/wallet/topups", { token: S.acc.token, body: { userId: S.s1.user.id, amountPaise: Math.min(bal, 2000000), mode: "cash", idempotencyKey: key() } });
    assert.equal(top.status, 201, JSON.stringify(top.body));
    const funded = w0.balancePaise + Math.min(bal, 2000000);

    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: 1000, pin: "0000", idempotencyKey: key() } })).status, 400, "wrong PIN");
    assert.equal((await call("POST", `/finance/invoices/${S.inv2.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: 1000, pin: "5937", idempotencyKey: key() } })).status, 403, "not own invoice");
    // Overpayment is rejected and the wallet is untouched.
    const over = await call("POST", `/finance/invoices/${S.inv1.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: bal + 1, pin: "5937", idempotencyKey: key() } });
    assert.equal(over.status, 409);
    assert.equal((await call("GET", "/wallet/me", { token: S.s1.token })).body.data.balancePaise, funded);
    // More than the wallet holds -> insufficient, nothing recorded.
    if (funded < bal) {
        const ins = await call("POST", `/finance/invoices/${S.inv1.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: funded + 1, pin: "5937", idempotencyKey: key() } });
        assert.equal(ins.body.error.code, "INSUFFICIENT_BALANCE");
    }
    const k = key();
    const amt = Math.min(bal, 2000000); // exactly the top-up, so the demo wallet nets to zero
    const p = await call("POST", `/finance/invoices/${S.inv1.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: amt, pin: "5937", idempotencyKey: k } });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.data.payment.mode, "wallet");
    assert.equal(p.body.data.payment.status, "verified");
    assert.ok(p.body.data.payment.wallet_txn_id);
    const r = await call("POST", `/finance/invoices/${S.inv1.id}/pay-wallet`, { token: S.s1.token, body: { amountPaise: amt, pin: "5937", idempotencyKey: k } });
    assert.equal(r.body.data.replayed, true);
    assert.equal(r.body.data.payment.id, p.body.data.payment.id);
    assert.equal((await call("GET", "/wallet/me", { token: S.s1.token })).body.data.balancePaise, funded - amt, "debited exactly once");
    const txn = (await query("SELECT type, amount_paise, reference FROM wallet_transactions WHERE id = $1", [p.body.data.payment.wallet_txn_id])).rows[0];
    assert.equal(txn.type, "fee_payment");
    assert.equal(Number(txn.amount_paise), -amt);
    assert.equal(txn.reference, inv.invoice_no);

    await query("UPDATE wallets SET pin_hash = $2 WHERE user_id = $1", [S.s1.user.id, origPin]);
});

test("late fee: accrues after due date, capped, applied at payment, overdue status, reminders, defaulters", async () => {
    const ad = await call("POST", "/finance/invoices", {
        token: S.acc.token,
        body: { studentId: S.sid2, title: `${PREFIX} Library fine`, issueDate: shift(-20), dueDate: shift(-4), lateFeePerDayPaise: 1000, lateFeeCapPaise: 3000, items: [{ feeHeadId: S.heads[1], amountPaise: 20000 }] },
    });
    assert.equal(ad.status, 201, JSON.stringify(ad.body));
    const inv = ad.body.data;
    assert.equal(inv.status, "overdue");
    assert.equal(Number(inv.late_fee_paise), 3000, "4 days x ₹10 capped at ₹30");
    assert.equal(Number(inv.balance_paise), 23000);

    const out = await call("GET", "/finance/reports/outstanding?overdueOnly=true", { token: S.acc.token });
    assert.ok(out.body.data.invoices.some((i) => i.id === inv.id));
    const csv = await call("GET", "/finance/reports/outstanding?format=csv", { token: S.acc.token });
    assert.match(csv.body, /^Invoice,Student ID,Student/);
    const def = await call("GET", "/finance/reports/defaulters", { token: S.acc.token });
    assert.ok(def.body.data.some((d) => d.student_id === S.sid2));

    const rem = await call("POST", "/finance/reminders", { token: S.acc.token, body: {} });
    assert.equal(rem.status, 200);
    assert.ok(rem.body.data.invoices >= 1);
    const rem2 = await call("POST", "/finance/reminders", { token: S.acc.token, body: {} });
    const again = (await query("SELECT last_reminder_at FROM student_fee_invoices WHERE id = $1", [inv.id])).rows[0];
    assert.ok(again.last_reminder_at);
    assert.ok(rem2.body.data.invoices < rem.body.data.invoices || rem2.body.data.invoices === 0, "not re-sent within 24h");

    // Pay base amount only: late fee is charged at payment, so ₹30 remains.
    const p = await call("POST", `/finance/invoices/${inv.id}/payments`, { token: S.acc.token, body: { amountPaise: 20000, mode: "cash" } });
    assert.equal(p.status, 201);
    assert.equal(Number(p.body.data.invoice.late_fee_charged_paise), 3000);
    assert.equal(Number(p.body.data.invoice.balance_paise), 3000);
    assert.equal((await call("POST", `/finance/invoices/${inv.id}/payments`, { token: S.acc.token, body: { amountPaise: 3001, mode: "cash" } })).status, 409);
    const done = await call("POST", `/finance/invoices/${inv.id}/payments`, { token: S.acc.token, body: { amountPaise: 3000, mode: "cash" } });
    assert.equal(done.body.data.invoice.status, "paid");

    // Cancel: allowed only without verified payments.
    assert.equal((await call("POST", `/finance/invoices/${inv.id}/cancel`, { token: S.acc.token, body: { reason: "Wrong" } })).status, 409);
    const ad2 = await call("POST", "/finance/invoices", { token: S.acc.token, body: { studentId: S.sid2, title: `${PREFIX} Misc`, dueDate: shift(5), items: [{ description: "ID card", amountPaise: 15000 }] } });
    const c = await call("POST", `/finance/invoices/${ad2.body.data.id}/cancel`, { token: S.acc.token, body: { reason: "Raised by mistake" } });
    assert.equal(c.body.data.status, "cancelled");
    assert.equal(Number(c.body.data.balance_paise), 0);
    assert.equal((await call("POST", `/finance/invoices/${ad2.body.data.id}/payments`, { token: S.acc.token, body: { amountPaise: 100, mode: "cash" } })).status, 409);
});

test("collection report + CSV, gateway stub returns 501", async () => {
    const r = await call("GET", `/finance/reports/collections?from=${shift(-1)}&to=${today()}`, { token: S.acc.token });
    assert.equal(r.status, 200);
    assert.ok(Number(r.body.data.totals.amount_paise) > 0);
    assert.ok(r.body.data.byMode.some((m) => m.mode === "wallet"));
    const sum = r.body.data.byMode.reduce((a, m) => a + Number(m.amount_paise), 0);
    assert.equal(sum, Number(r.body.data.totals.amount_paise));
    const csv = await call("GET", `/finance/reports/collections?format=csv`, { token: S.acc.token });
    assert.match(csv.body, /^Receipt,Verified on/);
    const principal = await login("principal@college.edu");
    assert.equal((await call("GET", "/finance/reports/collections", { token: principal.token })).status, 200);
    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/payments`, { token: principal.token, body: { amountPaise: 1, mode: "cash" } })).status, 403);
    assert.equal((await call("POST", `/finance/invoices/${S.inv1.id}/pay-online`, { token: S.s1.token })).status, 501);
});
