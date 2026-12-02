// Campus Wallet core: ledger posting, PIN, pay tokens.
// The ledger (wallet_transactions) is the source of truth; wallets.balance_paise is updated in the same
// transaction while the wallet row is locked FOR UPDATE, and a CHECK keeps it >= 0.
//
// Other modules call `debit(db, {...})` / `credit(db, {...})` INSIDE their own transaction (db = client from
// withTransaction) so their record and the wallet movement commit or roll back together.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const env = require("../../config/env");
const { query } = require("../../db");
const { AppError, badRequest, conflict, notFound } = require("../../core/errors");

const DEFAULT_DAILY_LIMIT_PAISE = 100000; // ₹1,000 per day of merchant purchases
const MAX_DAILY_LIMIT_PAISE = 1000000; // ₹10,000
const MAX_TOPUP_PAISE = 2000000; // ₹20,000 per counter top-up
const MAX_BALANCE_PAISE = 10000000; // ₹1,00,000 wallet ceiling
const MAX_TXN_PAISE = 10000000000; // sanity bound for any single movement (₹10 crore)
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 15;
const PAY_TOKEN_TTL_SECONDS = 60;
const REFUND_WINDOW_HOURS = 24;
const TZ = "Asia/Kolkata";

const DEBIT_TYPES = ["purchase", "fee_payment", "fine_payment"];
const CREDIT_TYPES = ["topup", "refund"];

const fail = (status, code, message) => new AppError(status, code, message);
const rupees = (p) => `₹${(Number(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function assertAmount(amountPaise) {
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise > MAX_TXN_PAISE) {
        throw badRequest("Amount must be a positive whole number of paise");
    }
}

/** Create the user's wallet if it does not exist yet. Returns the wallet row (unlocked). */
async function ensureWallet(db, userId) {
    await db.query("INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
    return (await db.query("SELECT * FROM wallets WHERE user_id = $1", [userId])).rows[0];
}

/** Lock (and create if needed) a user's wallet for the rest of the caller's transaction. */
async function lockWallet(db, userId) {
    await db.query("INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
    const { rows } = await db.query("SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE", [userId]);
    return rows[0];
}

async function lockWalletById(db, walletId) {
    const { rows } = await db.query("SELECT * FROM wallets WHERE id = $1 FOR UPDATE", [walletId]);
    if (!rows[0]) throw notFound("Wallet");
    return rows[0];
}

const effectiveLimit = (w) => (w.daily_limit_paise == null ? DEFAULT_DAILY_LIMIT_PAISE : Number(w.daily_limit_paise));

/** Merchant purchases today (IST), as a positive number of paise. */
async function spentToday(db, walletId) {
    // Today's purchases minus refunds of today's purchases (a refunded sale gives the daily limit back).
    const { rows } = await db.query(
        `SELECT COALESCE(-SUM(t.amount_paise) FILTER (WHERE t.type = 'purchase'), 0)::bigint
              - COALESCE(SUM(t.amount_paise) FILTER (WHERE t.type = 'refund'), 0)::bigint AS spent
           FROM wallet_transactions t
           LEFT JOIN wallet_transactions p ON p.id = t.related_txn_id
          WHERE t.wallet_id = $1
            AND ((t.type = 'purchase' AND (t.created_at AT TIME ZONE '${TZ}')::date = (NOW() AT TIME ZONE '${TZ}')::date)
              OR (t.type = 'refund' AND p.type = 'purchase' AND (p.created_at AT TIME ZONE '${TZ}')::date = (NOW() AT TIME ZONE '${TZ}')::date))`,
        [walletId]
    );
    return Math.max(0, Number(rows[0].spent));
}

/** Public view of a wallet (never exposes the PIN hash). */
function publicWallet(w, extra = {}) {
    if (!w) return null;
    const locked = w.pin_locked_until && new Date(w.pin_locked_until) > new Date();
    return {
        id: w.id,
        userId: w.user_id,
        balancePaise: Number(w.balance_paise),
        dailyLimitPaise: effectiveLimit(w),
        customLimit: w.daily_limit_paise != null,
        status: w.status,
        frozenReason: w.frozen_reason,
        frozenAt: w.frozen_at,
        frozenBySelf: w.frozen_by != null && w.frozen_by === w.user_id,
        hasPin: !!w.pin_hash,
        pinLockedUntil: locked ? w.pin_locked_until : null,
        updatedAt: w.updated_at,
        ...extra,
    };
}

async function findByKey(db, key) {
    if (!key) return null;
    return (await db.query("SELECT * FROM wallet_transactions WHERE idempotency_key = $1", [key])).rows[0] || null;
}

/** Append a ledger row and move the cached balance. `wallet` must be locked by the caller. */
async function postTxn(db, wallet, t) {
    const newBalance = Number(wallet.balance_paise) + t.amountPaise;
    if (newBalance < 0) throw fail(409, "INSUFFICIENT_BALANCE", `Insufficient wallet balance (available ${rupees(wallet.balance_paise)})`);
    if (t.amountPaise > 0 && newBalance > MAX_BALANCE_PAISE) throw fail(409, "BALANCE_CEILING", `Wallet balance cannot exceed ${rupees(MAX_BALANCE_PAISE)}`);
    await db.query("UPDATE wallets SET balance_paise = $2, updated_at = NOW() WHERE id = $1", [wallet.id, newBalance]);
    const { rows } = await db.query(
        `INSERT INTO wallet_transactions
            (wallet_id, type, amount_paise, balance_after_paise, merchant_id, related_txn_id, mode, reference, note, idempotency_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [wallet.id, t.type, t.amountPaise, newBalance, t.merchantId || null, t.relatedTxnId || null, t.mode || null,
         t.reference || null, t.note || null, t.idempotencyKey || null, t.createdBy || null]
    );
    wallet.balance_paise = newBalance;
    return rows[0];
}

/** Idempotency replay check — call AFTER locking the wallet so concurrent same-key calls serialize. */
async function replay(db, wallet, key, type, signedAmount) {
    const ex = await findByKey(db, key);
    if (!ex) return null;
    if (ex.wallet_id !== wallet.id || ex.type !== type || Number(ex.amount_paise) !== signedAmount) {
        throw conflict("This idempotency key was already used for a different transaction");
    }
    return { ...ex, replayed: true };
}

/**
 * Debit a user's wallet inside the caller's transaction.
 * @returns the wallet_transactions row (with `replayed: true` if the idempotency key was seen before).
 */
async function debit(db, { userId, amountPaise, type = "purchase", reference, idempotencyKey, createdBy, note, merchantId, enforceDailyLimit = false, allowFrozen = false }) {
    assertAmount(amountPaise);
    if (!DEBIT_TYPES.includes(type)) throw badRequest(`Invalid debit type ${type}`);
    const wallet = await lockWallet(db, userId);
    const prior = await replay(db, wallet, idempotencyKey, type, -amountPaise);
    if (prior) return prior;
    if (wallet.status === "frozen" && !allowFrozen) throw fail(423, "WALLET_FROZEN", "This wallet is frozen");
    if (enforceDailyLimit) {
        const limit = effectiveLimit(wallet);
        const spent = await spentToday(db, wallet.id);
        if (spent + amountPaise > limit) {
            throw fail(409, "DAILY_LIMIT_EXCEEDED", `Daily spend limit ${rupees(limit)} reached (spent ${rupees(spent)} today)`);
        }
    }
    if (Number(wallet.balance_paise) < amountPaise) {
        throw fail(409, "INSUFFICIENT_BALANCE", `Insufficient wallet balance (available ${rupees(wallet.balance_paise)})`);
    }
    return postTxn(db, wallet, { type, amountPaise: -amountPaise, merchantId, reference, note, idempotencyKey, createdBy });
}

/** Credit a user's wallet inside the caller's transaction (top-up, refund). Allowed on frozen wallets. */
async function credit(db, { userId, amountPaise, type = "topup", reference, idempotencyKey, createdBy, note, merchantId, relatedTxnId, mode }) {
    assertAmount(amountPaise);
    if (!CREDIT_TYPES.includes(type)) throw badRequest(`Invalid credit type ${type}`);
    const wallet = await lockWallet(db, userId);
    const prior = await replay(db, wallet, idempotencyKey, type, amountPaise);
    if (prior) return prior;
    return postTxn(db, wallet, { type, amountPaise, merchantId, relatedTxnId, mode, reference, note, idempotencyKey, createdBy });
}

/** Signed adjustment / reversal on a locked wallet. */
async function adjust(db, wallet, { type = "adjustment", amountPaise, note, reference, relatedTxnId, idempotencyKey, createdBy }) {
    if (!Number.isSafeInteger(amountPaise) || amountPaise === 0 || Math.abs(amountPaise) > MAX_TXN_PAISE) {
        throw badRequest("Adjustment must be a non-zero whole number of paise");
    }
    const prior = await replay(db, wallet, idempotencyKey, type, amountPaise);
    if (prior) return prior;
    return postTxn(db, wallet, { type, amountPaise, note, reference, relatedTxnId, idempotencyKey, createdBy });
}

/* ---------------- PIN ---------------- */

const PIN_RE = /^\d{4,6}$/;
const hashPin = (pin) => bcrypt.hash(pin, 10);

/**
 * Check a PIN with lockout. Attempt counters are written OUTSIDE any caller transaction (they must persist
 * even when the request fails). Throws on wrong/locked PIN.
 */
async function verifyPin(userId, pin) {
    const w = await ensureWallet({ query }, userId);
    if (!w.pin_hash) throw fail(412, "PIN_NOT_SET", "Set a wallet PIN first");
    const lockedError = (until) =>
        fail(423, "PIN_LOCKED", `Too many wrong PIN attempts. Try again after ${new Date(until).toLocaleTimeString("en-IN")}`);

    // Reserve an attempt atomically BEFORE the (slow) comparison, so a burst of parallel requests
    // cannot all slip past the lockout: at most PIN_MAX_ATTEMPTS guesses per lock window.
    const { rows } = await query(
        `UPDATE wallets SET pin_failed_attempts = pin_failed_attempts + 1
          WHERE id = $1 AND (pin_locked_until IS NULL OR pin_locked_until <= NOW())
          RETURNING pin_failed_attempts, pin_hash`,
        [w.id]
    );
    if (!rows[0]) {
        const cur = (await query("SELECT pin_locked_until FROM wallets WHERE id = $1", [w.id])).rows[0];
        throw lockedError(cur.pin_locked_until);
    }
    const lock = () =>
        query(
            `UPDATE wallets SET pin_failed_attempts = 0, pin_locked_until = NOW() + ($2 || ' minutes')::interval
              WHERE id = $1 RETURNING pin_locked_until`,
            [w.id, String(PIN_LOCK_MINUTES)]
        );
    const attempt = rows[0].pin_failed_attempts;
    if (attempt > PIN_MAX_ATTEMPTS) {
        // Attempts were exhausted by concurrent requests: lock without comparing.
        const l = await lock();
        throw lockedError(l.rows[0].pin_locked_until);
    }

    const okPin = PIN_RE.test(String(pin || "")) && (await bcrypt.compare(String(pin), rows[0].pin_hash));
    if (okPin) {
        await query("UPDATE wallets SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = $1", [w.id]);
        return w;
    }
    if (attempt >= PIN_MAX_ATTEMPTS) {
        await lock();
        throw fail(423, "PIN_LOCKED", `Too many wrong PIN attempts. Wallet PIN locked for ${PIN_LOCK_MINUTES} minutes`);
    }
    throw fail(400, "PIN_INVALID", `Incorrect PIN (${PIN_MAX_ATTEMPTS - attempt} attempt(s) left)`);
}

/* ---------------- Pay tokens (QR) ----------------
 * Token: "SCMW1.<nonce>.<expEpochSec>.<sig>"; sig = HMAC-SHA256(QR_SECRET, "wallet.<nonce>.<exp>").
 * The nonce row (wallet id, expiry, used flag) lives in the DB, so a token is single-use and bound to one wallet.
 */
const TOKEN_PREFIX = "SCMW1";
const signToken = (nonce, exp) => crypto.createHmac("sha256", env.qrSecret).update(`wallet.${nonce}.${exp}`).digest("base64url").slice(0, 32);

async function issuePayToken(walletId) {
    const nonce = crypto.randomBytes(16).toString("base64url");
    const exp = Math.floor(Date.now() / 1000) + PAY_TOKEN_TTL_SECONDS;
    await query("INSERT INTO wallet_pay_tokens (nonce, wallet_id, expires_at) VALUES ($1, $2, to_timestamp($3))", [nonce, walletId, exp]);
    return { token: `${TOKEN_PREFIX}.${nonce}.${exp}.${signToken(nonce, exp)}`, expiresAt: new Date(exp * 1000).toISOString(), ttlSeconds: PAY_TOKEN_TTL_SECONDS };
}

/** Verify signature + expiry. Returns the nonce or throws. Does NOT consume it. */
function parsePayToken(token) {
    const parts = String(token || "").trim().split(".");
    if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) throw fail(400, "TOKEN_INVALID", "Not a valid wallet pay code");
    const [, nonce, expStr, sig] = parts;
    const exp = Number(expStr);
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !Number.isSafeInteger(exp)) throw fail(400, "TOKEN_INVALID", "Not a valid wallet pay code");
    const expected = Buffer.from(signToken(nonce, exp));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) throw fail(400, "TOKEN_INVALID", "Not a valid wallet pay code");
    if (exp < Math.floor(Date.now() / 1000)) throw fail(410, "TOKEN_EXPIRED", "This pay code has expired. Ask the student to show a new one");
    return nonce;
}

/** Consume a nonce atomically inside the caller's transaction. Returns the wallet id. */
async function consumeNonce(db, nonce) {
    const { rows } = await db.query(
        "UPDATE wallet_pay_tokens SET used_at = NOW() WHERE nonce = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING wallet_id",
        [nonce]
    );
    if (!rows[0]) {
        const known = (await db.query("SELECT used_at FROM wallet_pay_tokens WHERE nonce = $1", [nonce])).rows[0];
        if (known?.used_at) throw fail(409, "TOKEN_USED", "This pay code was already used");
        throw fail(410, "TOKEN_EXPIRED", "This pay code has expired. Ask the student to show a new one");
    }
    return rows[0].wallet_id;
}

module.exports = {
    DEFAULT_DAILY_LIMIT_PAISE, MAX_DAILY_LIMIT_PAISE, MAX_TOPUP_PAISE, MAX_BALANCE_PAISE, PIN_MAX_ATTEMPTS, PIN_LOCK_MINUTES,
    PAY_TOKEN_TTL_SECONDS, REFUND_WINDOW_HOURS, TZ, PIN_RE,
    rupees, ensureWallet, lockWallet, lockWalletById, effectiveLimit, spentToday, publicWallet, postTxn,
    debit, credit, adjust, hashPin, verifyPin, issuePayToken, parsePayToken, consumeNonce, findByKey,
};
