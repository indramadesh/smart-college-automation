// Campus Wallet tests. Run: node --test --test-concurrency=1 tests/wallet.test.js
// Uses dedicated test users/merchant (created and removed here) so demo data is not disturbed.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, query, withTransaction } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const authModule = require("../src/modules/auth");
const walletModule = require("../src/modules/wallet");
const W = require("../src/modules/wallet/wallet.service");

const PASSWORD = "Password@123";
const HOLDER = "zz.wallet.holder@college.edu";
const HOLDER2 = "zz.wallet.holder2@college.edu";
const VENDOR = "zz.wallet.vendor@college.edu";
const VENDOR2 = "zz.wallet.vendor2@college.edu";
const CASHIER = "zz.wallet.cashier@college.edu";
const TEST_USERS = [HOLDER, HOLDER2, VENDOR, VENDOR2, CASHIER];
const MERCHANT = "ZZTESTPOS";
const MERCHANT2 = "ZZTESTPOS2";

const GRANTS = {
    student: ["wallet.use"],
    parent: ["wallet.guardian"],
    accountant: ["wallet.topup"],
    vendor: ["wallet.pos"],
    admin: ["wallet.manage"],
    super_admin: walletModule.permissions.map((p) => p.key),
};

let server;
let base;
const key = () => crypto.randomUUID();
const ids = {};

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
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

async function ensureUser(email, name, role) {
    let u = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email])).rows[0];
    if (!u) {
        u = (await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1,$2,$3,TRUE) RETURNING id", [email, await bcrypt.hash(PASSWORD, 10), name])).rows[0];
    }
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING", [u.id, role]);
    return u.id;
}

async function wipeWallet(userId) {
    const w = (await query("SELECT id FROM wallets WHERE user_id = $1", [userId])).rows[0];
    if (!w) return;
    await query("DELETE FROM wallet_pay_tokens WHERE wallet_id = $1", [w.id]);
    await query("DELETE FROM wallet_transactions WHERE wallet_id = $1 AND related_txn_id IS NOT NULL", [w.id]);
    await query("DELETE FROM wallet_transactions WHERE wallet_id = $1", [w.id]);
    await query("DELETE FROM wallets WHERE id = $1", [w.id]);
}

async function cleanup() {
    for (const email of TEST_USERS) {
        const u = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email])).rows[0];
        if (u) await wipeWallet(u.id);
    }
    // Purchases/refunds at the test merchants (from any wallet) — remove refunds first.
    await query("DELETE FROM wallet_transactions WHERE merchant_id IN (SELECT id FROM merchants WHERE code IN ($1,$2)) AND related_txn_id IS NOT NULL", [MERCHANT, MERCHANT2]);
    await query("DELETE FROM merchants WHERE code IN ($1,$2)", [MERCHANT, MERCHANT2]);
}

function buildApp() {
    const app = express();
    app.use(express.json());
    const api = express.Router();
    api.use(authModule.basePath, authModule.router);
    api.use(walletModule.basePath, authenticate, walletModule.router);
    app.use("/api/v1", api);
    app.use(errorHandler);
    return app;
}

before(async () => {
    await query("INSERT INTO roles (key, name, is_system) VALUES ('vendor', 'Campus Vendor (Canteen / Store)', TRUE) ON CONFLICT (key) DO NOTHING");
    for (const p of walletModule.permissions) {
        await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, 'wallet', $2) ON CONFLICT (key) DO NOTHING", [p.key, p.description]);
    }
    for (const [role, perms] of Object.entries(GRANTS)) {
        await query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING", [role, perms]);
    }
    invalidateRoleCache();
    await cleanup();
    ids.holder = await ensureUser(HOLDER, "ZZ Test Wallet Holder", "student");
    ids.holder2 = await ensureUser(HOLDER2, "ZZ Test Wallet Holder 2", "student");
    ids.vendor = await ensureUser(VENDOR, "ZZ Test Vendor", "vendor");
    ids.vendor2 = await ensureUser(VENDOR2, "ZZ Test Vendor 2", "vendor");
    ids.cashier = await ensureUser(CASHIER, "ZZ Test Cashier", "accountant");

    server = buildApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await cleanup();
    for (const email of TEST_USERS) await query("DELETE FROM users WHERE LOWER(email) = LOWER($1)", [email]);
    await pool.end();
});

const S = {};

test("setup: admin creates merchants and operators; non-admin cannot", async () => {
    S.admin = await login("admin@college.edu");
    S.holder = await login(HOLDER);
    S.holder2 = await login(HOLDER2);
    S.vendor = await login(VENDOR);
    S.vendor2 = await login(VENDOR2);
    S.cashier = await login(CASHIER);

    assert.equal((await call("POST", "/wallet/admin/merchants", { token: S.vendor.token, body: { code: MERCHANT, name: "x", category: "canteen" } })).status, 403);
    const m = await call("POST", "/wallet/admin/merchants", { token: S.admin.token, body: { code: MERCHANT, name: "ZZ Test Canteen", category: "canteen" } });
    assert.equal(m.status, 201, JSON.stringify(m.body));
    S.merchant = m.body.data;
    const m2 = await call("POST", "/wallet/admin/merchants", { token: S.admin.token, body: { code: MERCHANT2, name: "ZZ Test Store", category: "store" } });
    S.merchant2 = m2.body.data;
    assert.equal((await call("POST", `/wallet/admin/merchants/${S.merchant.id}/operators`, { token: S.admin.token, body: { email: VENDOR } })).status, 201);
    assert.equal((await call("POST", `/wallet/admin/merchants/${S.merchant2.id}/operators`, { token: S.admin.token, body: { email: VENDOR2 } })).status, 201);
    // A student cannot be made a POS operator.
    assert.equal((await call("POST", `/wallet/admin/merchants/${S.merchant.id}/operators`, { token: S.admin.token, body: { email: HOLDER } })).status, 400);

    const mine = await call("GET", "/wallet/pos/merchants", { token: S.vendor.token });
    assert.deepEqual(mine.body.data.map((x) => x.code), [MERCHANT]);
});

test("wallet auto-created on first access with zero balance and default limit", async () => {
    const r = await call("GET", "/wallet/me", { token: S.holder.token });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.balancePaise, 0);
    assert.equal(r.body.data.dailyLimitPaise, W.DEFAULT_DAILY_LIMIT_PAISE);
    assert.equal(r.body.data.hasPin, false);
    assert.ok(!JSON.stringify(r.body).includes("pin_hash"));
    // Vendors have no wallet.use.
    assert.equal((await call("GET", "/wallet/me", { token: S.vendor.token })).status, 403);
});

test("counter top-up: validation, audit, idempotent replay, duplicate reference rejected", async () => {
    // Students cannot top up.
    assert.equal((await call("POST", "/wallet/topups", { token: S.holder.token, body: { userId: ids.holder, amountPaise: 100, mode: "cash", idempotencyKey: key() } })).status, 403);
    // Fractional paise and negative amounts are rejected.
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: 10.5, mode: "cash", idempotencyKey: key() } })).status, 400);
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: -100, mode: "cash", idempotencyKey: key() } })).status, 400);
    // Non-cash needs a reference.
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: 100, mode: "upi", idempotencyKey: key() } })).status, 400);
    // Vendors are not eligible holders.
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.vendor, amountPaise: 100, mode: "cash", idempotencyKey: key() } })).status, 400);

    const k = key();
    const t1 = await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: 150000, mode: "cash", idempotencyKey: k } });
    assert.equal(t1.status, 201, JSON.stringify(t1.body));
    assert.equal(t1.body.data.balance_after_paise, 150000);
    const replay = await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: 150000, mode: "cash", idempotencyKey: k } });
    assert.equal(replay.status, 201);
    assert.equal(replay.body.data.id, t1.body.data.id, "replay returns the same transaction");
    assert.equal(replay.body.data.replayed, true);
    // Same key, different amount -> conflict.
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder, amountPaise: 1, mode: "cash", idempotencyKey: k } })).status, 409);
    assert.equal((await call("GET", "/wallet/me", { token: S.holder.token })).body.data.balancePaise, 150000);

    const ref = `UPI${Date.now()}`;
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder2, amountPaise: 50000, mode: "upi", reference: ref, idempotencyKey: key() } })).status, 201);
    assert.equal((await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder2, amountPaise: 50000, mode: "upi", reference: ref.toLowerCase(), idempotencyKey: key() } })).status, 409);

    const auditRow = await query("SELECT 1 FROM audit_logs WHERE action = 'wallet.topup' AND entity_id = $1", [String(t1.body.data.id)]);
    assert.equal(auditRow.rowCount, 1);
});

test("PIN: set, weak PIN rejected, change needs current PIN, lockout after 5 wrong tries", async () => {
    assert.equal((await call("POST", "/wallet/me/pay-token", { token: S.holder.token, body: { pin: "1234" } })).status, 412, "no PIN set yet");
    assert.equal((await call("POST", "/wallet/me/pin", { token: S.holder.token, body: { pin: "12" } })).status, 400);
    assert.equal((await call("POST", "/wallet/me/pin", { token: S.holder.token, body: { pin: "1111" } })).status, 400);
    assert.equal((await call("POST", "/wallet/me/pin", { token: S.holder.token, body: { pin: "4826" } })).status, 200);
    assert.equal((await call("POST", "/wallet/me/pin", { token: S.holder.token, body: { pin: "7391" } })).status, 400, "change without current PIN");
    assert.equal((await call("POST", "/wallet/me/pin", { token: S.holder.token, body: { pin: "7391", currentPin: "4826" } })).status, 200);
    const w = (await query("SELECT pin_hash FROM wallets WHERE user_id = $1", [ids.holder])).rows[0];
    assert.ok(w.pin_hash.startsWith("$2"), "PIN stored as bcrypt hash");

    for (let i = 0; i < 4; i++) {
        const r = await call("POST", "/wallet/me/pay-token", { token: S.holder.token, body: { pin: "0000" } });
        assert.equal(r.status, 400);
        assert.equal(r.body.error.code, "PIN_INVALID");
    }
    const fifth = await call("POST", "/wallet/me/pay-token", { token: S.holder.token, body: { pin: "0000" } });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.error.code, "PIN_LOCKED");
    // Even the correct PIN is refused while locked.
    assert.equal((await call("POST", "/wallet/me/pay-token", { token: S.holder.token, body: { pin: "7391" } })).status, 423);
    const locked = (await query("SELECT pin_locked_until > NOW() + INTERVAL '14 minutes' AS l FROM wallets WHERE user_id = $1", [ids.holder])).rows[0];
    assert.equal(locked.l, true, "locked for ~15 minutes");
    // Simulate the lock expiring.
    await query("UPDATE wallets SET pin_locked_until = NOW() - INTERVAL '1 second' WHERE user_id = $1", [ids.holder]);
    assert.equal((await call("POST", "/wallet/me/pay-token", { token: S.holder.token, body: { pin: "7391" } })).status, 200);
    await call("POST", "/wallet/me/pin", { token: S.holder2.token, body: { pin: "2468" } });
});

async function payToken(sess, pin) {
    const r = await call("POST", "/wallet/me/pay-token", { token: sess.token, body: { pin } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.data.token, /^SCMW1\./);
    assert.ok(r.body.data.image.startsWith("data:image/png"));
    return r.body.data.token;
}

test("POS charge: success, token single-use (incl. concurrent double-spend), idempotent retry, forged/other-merchant rejected", async () => {
    const tok = await payToken(S.holder, "7391");
    // Vendor of another merchant cannot charge at this merchant.
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor2.token, body: { merchantId: S.merchant.id, token: tok, amountPaise: 100, idempotencyKey: key() } })).status, 403);
    // Holder (not a vendor) cannot charge.
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.holder.token, body: { merchantId: S.merchant.id, token: tok, amountPaise: 100, idempotencyKey: key() } })).status, 403);
    // Forged signature.
    const p = tok.split(".");
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: `${p[0]}.${p[1]}.${p[2]}.${"A".repeat(p[3].length)}`, amountPaise: 100, idempotencyKey: key() } })).status, 400);
    // Tampered expiry invalidates the signature.
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: `${p[0]}.${p[1]}.${Number(p[2]) + 600}.${p[3]}`, amountPaise: 100, idempotencyKey: key() } })).status, 400);

    // Fire 5 charges with the same token simultaneously: exactly one succeeds.
    const results = await Promise.all(
        Array.from({ length: 5 }, () => call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: tok, amountPaise: 2500, note: "Tea", idempotencyKey: key() } }))
    );
    const okOnes = results.filter((r) => r.status === 201);
    assert.equal(okOnes.length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 409 && r.body.error.code === "TOKEN_USED"));
    assert.equal(okOnes[0].body.data.amountPaise, 2500);
    assert.equal(okOnes[0].body.data.holderName, "ZZ Test Wallet Holder");
    assert.equal(okOnes[0].body.data.balance_after_paise, undefined, "vendor does not see balance");
    assert.equal((await call("GET", "/wallet/me", { token: S.holder.token })).body.data.balancePaise, 147500);

    // Idempotent retry of a charge returns the same transaction even though the token is used.
    const tok2 = await payToken(S.holder, "7391");
    const k = key();
    const c1 = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: tok2, amountPaise: 4000, idempotencyKey: k } });
    assert.equal(c1.status, 201);
    const c2 = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: tok2, amountPaise: 4000, idempotencyKey: k } });
    assert.equal(c2.status, 200);
    assert.equal(c2.body.data.id, c1.body.data.id);
    assert.equal(c2.body.data.replayed, true);
    assert.equal((await call("GET", "/wallet/me", { token: S.holder.token })).body.data.balancePaise, 143500);
    S.purchaseId = c1.body.data.id;
    // Student got a notification row (communication module enabled in demo DB).
    const n = await query("SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'wallet' AND title LIKE 'Paid%'", [ids.holder]);
    assert.ok(n.rowCount >= 1);
});

test("POS charge: expired token, inactive merchant, insufficient balance, frozen wallet", async () => {
    const tok = await payToken(S.holder, "7391");
    const nonce = tok.split(".")[1];
    await query("UPDATE wallet_pay_tokens SET expires_at = NOW() - INTERVAL '1 second' WHERE nonce = $1", [nonce]);
    const exp = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: tok, amountPaise: 100, idempotencyKey: key() } });
    assert.equal(exp.status, 410);

    const tok2 = await payToken(S.holder, "7391");
    await call("PATCH", `/wallet/admin/merchants/${S.merchant.id}`, { token: S.admin.token, body: { isActive: false } });
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: tok2, amountPaise: 100, idempotencyKey: key() } })).status, 423);
    await call("PATCH", `/wallet/admin/merchants/${S.merchant.id}`, { token: S.admin.token, body: { isActive: true } });

    // holder2 has ₹500; charge ₹600 -> insufficient; the token survives the failed attempt.
    const t3 = await payToken(S.holder2, "2468");
    const ins = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t3, amountPaise: 60000, idempotencyKey: key() } });
    assert.equal(ins.status, 409);
    assert.equal(ins.body.error.code, "INSUFFICIENT_BALANCE");
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t3, amountPaise: 1000, idempotencyKey: key() } })).status, 201);

    // Self-freeze blocks paying; unfreeze needs PIN.
    assert.equal((await call("POST", "/wallet/me/freeze", { token: S.holder2.token, body: { reason: "Lost phone" } })).status, 200);
    assert.equal((await call("POST", "/wallet/me/pay-token", { token: S.holder2.token, body: { pin: "2468" } })).status, 423);
    assert.equal((await call("POST", "/wallet/me/unfreeze", { token: S.holder2.token, body: { pin: "9999" } })).status, 400);
    assert.equal((await call("POST", "/wallet/me/unfreeze", { token: S.holder2.token, body: { pin: "2468" } })).status, 200);
    // Admin freeze cannot be lifted by the holder.
    assert.equal((await call("POST", `/wallet/accounts/${ids.holder2}/freeze`, { token: S.admin.token, body: { reason: "Investigation" } })).status, 200);
    assert.equal((await call("POST", "/wallet/me/unfreeze", { token: S.holder2.token, body: { pin: "2468" } })).status, 403);
    // A token issued before freezing cannot be used while frozen.
    assert.equal((await call("POST", `/wallet/accounts/${ids.holder2}/unfreeze`, { token: S.admin.token })).status, 200);
    const t4 = await payToken(S.holder2, "2468");
    await call("POST", `/wallet/accounts/${ids.holder2}/freeze`, { token: S.admin.token, body: { reason: "Investigation" } });
    const fr = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t4, amountPaise: 100, idempotencyKey: key() } });
    assert.equal(fr.status, 423);
    assert.equal(fr.body.error.code, "WALLET_FROZEN");
    await call("POST", `/wallet/accounts/${ids.holder2}/unfreeze`, { token: S.admin.token });
});

test("daily spend limit is enforced on purchases", async () => {
    // Limit = already spent today + ₹50.
    const spent = await W.spentToday({ query }, (await query("SELECT id FROM wallets WHERE user_id = $1", [ids.holder])).rows[0].id);
    assert.equal(spent, 6500);
    assert.equal((await call("PUT", `/wallet/accounts/${ids.holder}/limit`, { token: S.holder.token, body: { dailyLimitPaise: 999999 } })).status, 403, "holder cannot raise own limit");
    assert.equal((await call("PUT", `/wallet/accounts/${ids.holder}/limit`, { token: S.admin.token, body: { dailyLimitPaise: spent + 5000 } })).status, 200);
    const t1 = await payToken(S.holder, "7391");
    const over = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t1, amountPaise: 5001, idempotencyKey: key() } });
    assert.equal(over.status, 409);
    assert.equal(over.body.error.code, "DAILY_LIMIT_EXCEEDED");
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t1, amountPaise: 5000, idempotencyKey: key() } })).status, 201);
    const t2 = await payToken(S.holder, "7391");
    assert.equal((await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t2, amountPaise: 1, idempotencyKey: key() } })).body.error.code, "DAILY_LIMIT_EXCEEDED");
    // Reset to default.
    assert.equal((await call("PUT", `/wallet/accounts/${ids.holder}/limit`, { token: S.admin.token, body: { dailyLimitPaise: null } })).body.data.dailyLimitPaise, W.DEFAULT_DAILY_LIMIT_PAISE);
});

test("refunds: bounds (partial, not exceeding original minus prior), operator-only, 24h window", async () => {
    const before = (await call("GET", "/wallet/me", { token: S.holder.token })).body.data.balancePaise;
    // Other merchant's vendor cannot refund.
    assert.equal((await call("POST", "/wallet/pos/refund", { token: S.vendor2.token, body: { txnId: S.purchaseId, amountPaise: 100, reason: "x wrong", idempotencyKey: key() } })).status, 403);
    const r1 = await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: S.purchaseId, amountPaise: 1500, reason: "Item unavailable", idempotencyKey: key() } });
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    const tooMuch = await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: S.purchaseId, amountPaise: 2501, reason: "Too much", idempotencyKey: key() } });
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.body.error.code, "REFUND_EXCEEDS");
    assert.equal((await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: S.purchaseId, amountPaise: 2500, reason: "Rest", idempotencyKey: key() } })).status, 201);
    assert.equal((await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: S.purchaseId, amountPaise: 1, reason: "More", idempotencyKey: key() } })).status, 409);
    assert.equal((await call("GET", "/wallet/me", { token: S.holder.token })).body.data.balancePaise, before + 4000);
    // Cannot refund a refund / top-up.
    assert.equal((await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: r1.body.data.id, amountPaise: 1, reason: "Nope", idempotencyKey: key() } })).status, 404);

    // Outside the 24h window.
    const t = await payToken(S.holder, "7391");
    const c = await call("POST", "/wallet/pos/charge", { token: S.vendor.token, body: { merchantId: S.merchant.id, token: t, amountPaise: 1000, idempotencyKey: key() } });
    await query("UPDATE wallet_transactions SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1", [c.body.data.id]);
    const late = await call("POST", "/wallet/pos/refund", { token: S.vendor.token, body: { txnId: c.body.data.id, amountPaise: 500, reason: "Late", idempotencyKey: key() } });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, "REFUND_WINDOW_CLOSED");
    assert.ok((await query("SELECT 1 FROM audit_logs WHERE action = 'wallet.refund' AND entity_id = $1", [String(r1.body.data.id)])).rowCount);
});

test("concurrent debits never drive the balance negative", async () => {
    // holder2: reset to exactly ₹10.00 via an adjustment, then fire 10 debits of ₹3.00 at once.
    const cur = (await call("GET", `/wallet/accounts/${ids.holder2}`, { token: S.admin.token })).body.data.wallet.balancePaise;
    const adj = await call("POST", `/wallet/accounts/${ids.holder2}/adjust`, { token: S.admin.token, body: { amountPaise: 1000 - cur, reason: "Test reset balance", idempotencyKey: key() } });
    assert.equal(adj.status, 201, JSON.stringify(adj.body));
    assert.equal(adj.body.data.balance_after_paise, 1000);
    const attempts = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
            withTransaction((db) => W.debit(db, { userId: ids.holder2, amountPaise: 300, type: "fine_payment", reference: `TEST-${i}`, idempotencyKey: `test-conc-${key()}`, createdBy: ids.cashier }))
        )
    );
    const ok = attempts.filter((a) => a.status === "fulfilled");
    assert.equal(ok.length, 3);
    assert.ok(attempts.filter((a) => a.status === "rejected").every((a) => a.reason.code === "INSUFFICIENT_BALANCE"));
    const w = (await query("SELECT id, balance_paise FROM wallets WHERE user_id = $1", [ids.holder2])).rows[0];
    assert.equal(w.balance_paise, 100);
    const ledger = (await query("SELECT SUM(amount_paise)::bigint AS s FROM wallet_transactions WHERE wallet_id = $1", [w.id])).rows[0].s;
    assert.equal(Number(ledger), 100, "ledger sum equals cached balance");
    // balance_after is consistent row by row.
    const rows = (await query("SELECT amount_paise, balance_after_paise FROM wallet_transactions WHERE wallet_id = $1 ORDER BY id", [w.id])).rows;
    let run = 0;
    for (const r of rows) {
        run += Number(r.amount_paise);
        assert.equal(Number(r.balance_after_paise), run);
    }
    // Idempotency at the service level: same key twice -> same row, one debit.
    const k = `test-idem-${key()}`;
    const a = await withTransaction((db) => W.debit(db, { userId: ids.holder2, amountPaise: 50, type: "fine_payment", idempotencyKey: k }));
    const b = await withTransaction((db) => W.debit(db, { userId: ids.holder2, amountPaise: 50, type: "fine_payment", idempotencyKey: k }));
    assert.equal(a.id, b.id);
    assert.equal(b.replayed, true);
    assert.equal((await query("SELECT balance_paise FROM wallets WHERE user_id = $1", [ids.holder2])).rows[0].balance_paise, 50);
    // DB constraint is the last line of defence.
    await assert.rejects(query("UPDATE wallets SET balance_paise = -1 WHERE user_id = $1", [ids.holder2]), /check constraint/);
});

test("adjustments, reversal (once), negative adjustment cannot overdraw", async () => {
    assert.equal((await call("POST", `/wallet/accounts/${ids.holder2}/adjust`, { token: S.admin.token, body: { amountPaise: -51, reason: "Overdraw attempt", idempotencyKey: key() } })).status, 409);
    assert.equal((await call("POST", `/wallet/accounts/${ids.holder2}/adjust`, { token: S.cashier.token, body: { amountPaise: 100, reason: "Not allowed", idempotencyKey: key() } })).status, 403);
    const top = await call("POST", "/wallet/topups", { token: S.cashier.token, body: { userId: ids.holder2, amountPaise: 2000, mode: "cash", idempotencyKey: key() } });
    const rev = await call("POST", `/wallet/admin/transactions/${top.body.data.id}/reverse`, { token: S.admin.token, body: { reason: "Entered twice" } });
    assert.equal(rev.status, 201);
    assert.equal(rev.body.data.amount_paise, -2000);
    assert.equal((await call("POST", `/wallet/admin/transactions/${top.body.data.id}/reverse`, { token: S.admin.token, body: { reason: "Entered twice" } })).status, 409);
    assert.equal((await call("POST", `/wallet/admin/transactions/${S.purchaseId}/reverse`, { token: S.admin.token, body: { reason: "Use refund" } })).status, 400);
});

test("scoping: holders see only their own wallet; parent sees linked child only", async () => {
    assert.equal((await call("GET", `/wallet/accounts/${ids.holder2}`, { token: S.holder.token })).status, 403);
    assert.equal((await call("GET", `/wallet/accounts/${ids.holder2}/transactions`, { token: S.holder.token })).status, 403);
    assert.equal((await call("GET", `/wallet/accounts/${ids.holder}/transactions`, { token: S.holder.token })).status, 200);
    assert.equal((await call("GET", "/wallet/admin/wallets", { token: S.holder.token })).status, 403);
    assert.equal((await call("GET", "/wallet/lookup?q=zz", { token: S.holder.token })).status, 403);
    // Vendor cannot read another merchant's sales.
    assert.equal((await call("GET", `/wallet/pos/transactions?merchantId=${S.merchant.id}`, { token: S.vendor2.token })).status, 403);

    const parent = await login("parent@college.edu");
    const children = await call("GET", "/wallet/children", { token: parent.token });
    assert.equal(children.status, 200);
    assert.equal(children.body.data.length, 1);
    const child = children.body.data[0];
    assert.equal((await call("GET", `/wallet/accounts/${child.user_id}/transactions`, { token: parent.token })).status, 200);
    assert.equal((await call("PUT", `/wallet/accounts/${child.user_id}/limit`, { token: parent.token, body: { dailyLimitPaise: 50000 } })).body.data.dailyLimitPaise, 50000);
    await call("PUT", `/wallet/accounts/${child.user_id}/limit`, { token: parent.token, body: { dailyLimitPaise: null } });
    assert.equal((await call("GET", `/wallet/accounts/${ids.holder}`, { token: parent.token })).status, 403);
    assert.equal((await call("PUT", `/wallet/accounts/${ids.holder}/limit`, { token: parent.token, body: { dailyLimitPaise: 1 } })).status, 403);
});

test("vendor dashboard, settlement CSV, admin overview with ledger integrity", async () => {
    const sum = await call("GET", `/wallet/pos/summary?merchantId=${S.merchant.id}`, { token: S.vendor.token });
    assert.equal(sum.status, 200);
    assert.ok(sum.body.data.today.salesCount >= 3);
    assert.equal(sum.body.data.today.netPaise, sum.body.data.today.grossPaise - sum.body.data.today.refundsPaise);
    const list = await call("GET", `/wallet/pos/transactions?merchantId=${S.merchant.id}`, { token: S.vendor.token });
    assert.ok(list.body.data.some((t) => t.type === "refund"));
    const csv = await call("GET", `/wallet/pos/settlement?merchantId=${S.merchant.id}&format=csv`, { token: S.vendor.token });
    assert.equal(csv.status, 200);
    assert.match(csv.body, /^Date,Merchant,Sales,Gross \(INR\),Refunds \(INR\),Net payable \(INR\)/);
    const ov = await call("GET", "/wallet/admin/overview", { token: S.admin.token });
    assert.equal(ov.status, 200);
    assert.equal(ov.body.data.ledgerMismatches, 0);
    const byCashier = await call("GET", "/wallet/admin/topups-by-cashier", { token: S.admin.token });
    assert.ok(byCashier.body.data.some((r) => r.cashier_name === "ZZ Test Cashier"));
    assert.equal((await call("POST", "/wallet/me/topup-online", { token: S.holder.token })).status, 501);
});
