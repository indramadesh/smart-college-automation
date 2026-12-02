// Campus Wallet: student/staff wallets, counter top-ups, QR pay at campus merchants, refunds, admin controls.
// Payment gateway (online top-up) is intentionally NOT integrated — see POST /wallet/me/topup-online (501 stub).
const express = require("express");
const { assertReferenceUnused } = require("../../core/paymentRefs");
const rateLimit = require("express-rate-limit");
const QRCode = require("qrcode");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { AppError, badRequest, forbidden, notFound, conflict } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { emitToUser } = require("../../core/realtime");
const { permissionsForRoles } = require("../../core/rbac");
const { toCsv } = require("../../core/csv");
const W = require("./wallet.service");

const router = express.Router();
router.use(withScope);

const has = (req, p) => req.user.permissions.has(p);
const paise = (max = W.MAX_TOPUP_PAISE) => z.coerce.number().int().positive().max(max);
const idemKey = z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_.:-]+$/, "Invalid idempotency key");
const pinSchema = z.string().regex(W.PIN_RE, "PIN must be 4 to 6 digits");
const userParam = z.object({ userId: id });

const pinLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    keyGenerator: (req) => `wallet-pin-u${req.user.id}`,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Wait a minute." } },
});
const posLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    keyGenerator: (req) => `wallet-pos-u${req.user.id}`,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many requests. Wait a minute." } },
});

/* ---------------- helpers ---------------- */

async function holderInfo(userId) {
    const { rows } = await query(
        `SELECT u.id, u.full_name, u.email, u.is_active, s.id AS student_id, s.student_code,
                COALESCE(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
           FROM users u
           LEFT JOIN students s ON s.user_id = u.id
           LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = $1 AND u.deleted_at IS NULL
          GROUP BY u.id, s.id`,
        [userId]
    );
    return rows[0] || null;
}

/** A user may hold a wallet if any of their roles has wallet.use. */
async function assertCanHold(userId) {
    const h = await holderInfo(userId);
    if (!h || !h.is_active) throw notFound("User");
    const perms = await permissionsForRoles(h.roles);
    if (!perms.has("wallet.use")) throw badRequest("This user is not eligible for a campus wallet");
    return h;
}

async function guardianUserIds(userId) {
    const { rows } = await query(
        "SELECT sg.user_id FROM student_guardians sg JOIN students s ON s.id = sg.student_id WHERE s.user_id = $1",
        [userId]
    );
    return rows.map((r) => r.user_id);
}

async function childUserIds(req) {
    if (!req.scope.childStudentIds.length || !has(req, "wallet.guardian")) return [];
    const { rows } = await query("SELECT user_id FROM students WHERE id = ANY($1)", [req.scope.childStudentIds]);
    return rows.map((r) => r.user_id);
}

/** relation of the caller to a wallet holder: 'self' | 'guardian' | 'admin' | 'cashier' | null */
async function relation(req, userId) {
    if (userId === req.user.id && has(req, "wallet.use")) return "self";
    if (has(req, "wallet.manage")) return "admin";
    if ((await childUserIds(req)).includes(userId)) return "guardian";
    if (has(req, "wallet.topup")) return "cashier";
    return null;
}

async function requireRelation(req, userId, allowed) {
    const rel = await relation(req, userId);
    if (!rel || !allowed.includes(rel)) throw forbidden("You cannot access this wallet");
    return rel;
}

async function walletSummary(userId) {
    const w = await W.ensureWallet({ query }, userId);
    const spent = await W.spentToday({ query }, w.id);
    return W.publicWallet(w, { spentTodayPaise: spent });
}

const TXN_SELECT = `
    SELECT t.id, t.wallet_id, t.type, t.amount_paise, t.balance_after_paise, t.merchant_id, m.name AS merchant_name,
           t.related_txn_id, t.mode, t.reference, t.note, t.created_at, t.created_by, cu.full_name AS created_by_name
      FROM wallet_transactions t
      LEFT JOIN merchants m ON m.id = t.merchant_id
      LEFT JOIN users cu ON cu.id = t.created_by`;

async function listTxns(walletId, q) {
    const pg = paginate(q);
    const params = [walletId];
    let where = "t.wallet_id = $1";
    if (q.type) {
        params.push(q.type);
        where += ` AND t.type = $${params.length}`;
    }
    const total = (await query(`SELECT COUNT(*)::int AS n FROM wallet_transactions t WHERE ${where}`, params)).rows[0].n;
    const { rows } = await query(`${TXN_SELECT} WHERE ${where} ORDER BY t.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
    return { rows, meta: pageMeta(pg, total) };
}

const txnQuery = z.object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(200).optional(),
    type: z.enum(["topup", "purchase", "refund", "fee_payment", "fine_payment", "adjustment", "reversal"]).optional(),
});

function notifyHolder(userIds, n) {
    notifyUsers(userIds, { link: "/wallet", ...n });
}

/* ================= Self (wallet.use) ================= */

router.get("/me", requirePermission("wallet.use"), async (req, res) => ok(res, await walletSummary(req.user.id)));

router.get("/me/transactions", requirePermission("wallet.use"), validate({ query: txnQuery }), async (req, res) => {
    const w = await W.ensureWallet({ query }, req.user.id);
    const { rows, meta } = await listTxns(w.id, req.validQuery);
    ok(res, rows, meta);
});

router.post(
    "/me/pin",
    requirePermission("wallet.use"),
    pinLimiter,
    validate({ body: z.object({ pin: pinSchema, currentPin: z.string().max(6).optional() }) }),
    async (req, res) => {
        const w = await W.ensureWallet({ query }, req.user.id);
        if (w.pin_hash) {
            if (!req.body.currentPin) throw badRequest("Enter your current PIN to change it");
            await W.verifyPin(req.user.id, req.body.currentPin);
        }
        if (/^(\d)\1+$/.test(req.body.pin) || "0123456789".includes(req.body.pin) || "9876543210".includes(req.body.pin)) {
            throw badRequest("Choose a less predictable PIN (no repeated or sequential digits)");
        }
        await query("UPDATE wallets SET pin_hash = $2, pin_set_at = NOW(), pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = NOW() WHERE id = $1", [
            w.id,
            await W.hashPin(req.body.pin),
        ]);
        await audit(req, { action: w.pin_hash ? "wallet.pin.change" : "wallet.pin.set", entity: "wallet", entityId: w.id });
        ok(res, { pinSet: true });
    }
);

router.post("/me/pay-token", requirePermission("wallet.use"), pinLimiter, validate({ body: z.object({ pin: z.string().max(6) }) }), async (req, res) => {
    const w = await W.verifyPin(req.user.id, req.body.pin);
    if (w.status === "frozen") throw new AppError(423, "WALLET_FROZEN", "Your wallet is frozen. Unfreeze it to pay");
    const t = await W.issuePayToken(w.id);
    const image = await QRCode.toDataURL(t.token, { width: 360, margin: 1, errorCorrectionLevel: "M" });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { ...t, image, balancePaise: Number(w.balance_paise) });
});

router.post("/me/freeze", requirePermission("wallet.use"), validate({ body: z.object({ reason: z.string().trim().max(300).optional() }) }), async (req, res) => {
    ok(res, await setFrozen(req, req.user.id, true, req.body.reason || "Frozen by holder"));
});

router.post("/me/unfreeze", requirePermission("wallet.use"), pinLimiter, validate({ body: z.object({ pin: z.string().max(6) }) }), async (req, res) => {
    const w = await W.ensureWallet({ query }, req.user.id);
    if (w.status !== "frozen") return ok(res, W.publicWallet(w));
    if (w.frozen_by !== req.user.id) throw forbidden("This wallet was frozen by the college or a guardian. Contact the accounts office");
    await W.verifyPin(req.user.id, req.body.pin);
    ok(res, await setFrozen(req, req.user.id, false));
});

// Payment gateway hook — NOT integrated. Wire a real provider here (create order -> verify callback -> W.credit()).
router.post("/me/topup-online", requirePermission("wallet.use"), () => {
    throw new AppError(501, "GATEWAY_NOT_CONFIGURED", "Online top-up is not available yet. Top up at the accounts counter");
});

async function setFrozen(req, userId, frozen, reason) {
    const w = await withTransaction(async (db) => {
        const wallet = await W.lockWallet(db, userId);
        const { rows } = await db.query(
            frozen
                ? "UPDATE wallets SET status = 'frozen', frozen_reason = $2, frozen_by = $3, frozen_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *"
                : "UPDATE wallets SET status = 'active', frozen_reason = NULL, frozen_by = NULL, frozen_at = NULL, updated_at = NOW() WHERE id = $1 RETURNING *",
            frozen ? [wallet.id, reason || null, req.user.id] : [wallet.id]
        );
        await audit(req, { action: frozen ? "wallet.freeze" : "wallet.unfreeze", entity: "wallet", entityId: wallet.id, before: { status: wallet.status }, after: { status: rows[0].status, reason } }, db);
        return rows[0];
    });
    const audience = [userId, ...(await guardianUserIds(userId))].filter((u) => u !== req.user.id);
    notifyHolder(audience, { type: "wallet", title: frozen ? "Wallet frozen" : "Wallet unfrozen", body: frozen ? reason : "Payments are enabled again." });
    emitToUser(userId, "wallet:updated", { balancePaise: Number(w.balance_paise), status: w.status });
    return W.publicWallet(w);
}

/* ================= Guardian (wallet.guardian) ================= */

router.get("/children", requirePermission("wallet.guardian"), async (req, res) => {
    if (!req.scope.childStudentIds.length) return ok(res, []);
    const { rows } = await query(
        `SELECT s.id AS student_id, s.user_id, s.student_code, u.full_name
           FROM students s JOIN users u ON u.id = s.user_id WHERE s.id = ANY($1) ORDER BY u.full_name`,
        [req.scope.childStudentIds]
    );
    const out = [];
    for (const r of rows) out.push({ ...r, wallet: await walletSummary(r.user_id) });
    ok(res, out);
});

/* ================= Any wallet by holder (self / guardian / admin / cashier) ================= */

router.get("/accounts/:userId", requirePermission("wallet.use", "wallet.guardian", "wallet.manage", "wallet.topup"), validate({ params: userParam }), async (req, res) => {
    await requireRelation(req, req.params.userId, ["self", "guardian", "admin", "cashier"]);
    const h = await assertCanHold(req.params.userId);
    ok(res, { holder: { userId: h.id, fullName: h.full_name, email: h.email, studentCode: h.student_code }, wallet: await walletSummary(h.id) });
});

router.get(
    "/accounts/:userId/transactions",
    requirePermission("wallet.use", "wallet.guardian", "wallet.manage"),
    validate({ params: userParam, query: txnQuery }),
    async (req, res) => {
        await requireRelation(req, req.params.userId, ["self", "guardian", "admin"]);
        const w = (await query("SELECT id FROM wallets WHERE user_id = $1", [req.params.userId])).rows[0];
        if (!w) return ok(res, [], pageMeta(paginate(req.validQuery), 0));
        const { rows, meta } = await listTxns(w.id, req.validQuery);
        ok(res, rows, meta);
    }
);

router.put(
    "/accounts/:userId/limit",
    requirePermission("wallet.guardian", "wallet.manage"),
    validate({ params: userParam, body: z.object({ dailyLimitPaise: z.union([z.null(), z.coerce.number().int().min(0).max(W.MAX_DAILY_LIMIT_PAISE)]) }) }),
    async (req, res) => {
        await requireRelation(req, req.params.userId, ["guardian", "admin"]);
        await assertCanHold(req.params.userId);
        const w = await withTransaction(async (db) => {
            const wallet = await W.lockWallet(db, req.params.userId);
            const { rows } = await db.query("UPDATE wallets SET daily_limit_paise = $2, updated_at = NOW() WHERE id = $1 RETURNING *", [wallet.id, req.body.dailyLimitPaise]);
            await audit(req, { action: "wallet.limit", entity: "wallet", entityId: wallet.id, before: { dailyLimitPaise: wallet.daily_limit_paise }, after: { dailyLimitPaise: req.body.dailyLimitPaise } }, db);
            return rows[0];
        });
        if (req.params.userId !== req.user.id) {
            notifyHolder([req.params.userId], { type: "wallet", title: "Daily spend limit changed", body: `New limit: ${W.rupees(W.effectiveLimit(w))} per day` });
        }
        ok(res, W.publicWallet(w));
    }
);

router.post(
    "/accounts/:userId/freeze",
    requirePermission("wallet.guardian", "wallet.manage"),
    validate({ params: userParam, body: z.object({ reason: z.string().trim().min(3).max(300) }) }),
    async (req, res) => {
        await requireRelation(req, req.params.userId, ["guardian", "admin"]);
        await assertCanHold(req.params.userId);
        ok(res, await setFrozen(req, req.params.userId, true, req.body.reason));
    }
);

router.post("/accounts/:userId/unfreeze", requirePermission("wallet.manage"), validate({ params: userParam }), async (req, res) => {
    await assertCanHold(req.params.userId);
    ok(res, await setFrozen(req, req.params.userId, false));
});

router.post("/accounts/:userId/reset-pin", requirePermission("wallet.manage"), validate({ params: userParam }), async (req, res) => {
    const w = await W.ensureWallet({ query }, req.params.userId);
    await query("UPDATE wallets SET pin_hash = NULL, pin_set_at = NULL, pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = NOW() WHERE id = $1", [w.id]);
    await audit(req, { action: "wallet.pin.reset", entity: "wallet", entityId: w.id });
    notifyHolder([req.params.userId], { type: "wallet", title: "Wallet PIN reset", body: "Set a new PIN from the Wallet page before paying." });
    ok(res, { reset: true });
});

router.post(
    "/accounts/:userId/adjust",
    requirePermission("wallet.manage"),
    validate({
        params: userParam,
        body: z.object({
            amountPaise: z.coerce.number().int().min(-W.MAX_BALANCE_PAISE).max(W.MAX_BALANCE_PAISE).refine((v) => v !== 0, "Amount cannot be zero"),
            reason: z.string().trim().min(5).max(300),
            idempotencyKey: idemKey,
        }),
    }),
    async (req, res) => {
        await assertCanHold(req.params.userId);
        const { amountPaise, reason, idempotencyKey } = req.body;
        const txn = await withTransaction(async (db) => {
            const wallet = await W.lockWallet(db, req.params.userId);
            const t = await W.adjust(db, wallet, { amountPaise, note: reason, idempotencyKey: `adj:${idempotencyKey}`, createdBy: req.user.id });
            if (!t.replayed) await audit(req, { action: "wallet.adjust", entity: "wallet_transaction", entityId: t.id, after: { walletId: wallet.id, amountPaise, reason } }, db);
            return t;
        });
        if (!txn.replayed) {
            notifyHolder([req.params.userId], { type: "wallet", title: `Wallet ${amountPaise > 0 ? "credited" : "debited"} by the college`, body: `${W.rupees(Math.abs(amountPaise))} — ${reason}` });
            emitToUser(req.params.userId, "wallet:updated", { balancePaise: Number(txn.balance_after_paise) });
        }
        created(res, txn);
    }
);

/* ================= Counter top-up (wallet.topup) ================= */

router.get("/lookup", requirePermission("wallet.topup", "wallet.manage"), validate({ query: z.object({ q: z.string().trim().min(2).max(100) }) }), async (req, res) => {
    const q = req.validQuery.q;
    const { rows } = await query(
        `SELECT u.id AS user_id, u.full_name, u.email, s.student_code, w.balance_paise, w.status,
                COALESCE(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
           FROM users u
           LEFT JOIN students s ON s.user_id = u.id
           LEFT JOIN wallets w ON w.user_id = u.id
           LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.deleted_at IS NULL AND u.is_active
            AND (u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR s.student_code ILIKE '%' || $1 || '%' OR s.admission_no ILIKE '%' || $1 || '%')
          GROUP BY u.id, s.id, w.id
          ORDER BY u.full_name LIMIT 30`,
        [q]
    );
    const out = [];
    for (const r of rows) {
        if (!(await permissionsForRoles(r.roles)).has("wallet.use")) continue;
        out.push({ userId: r.user_id, fullName: r.full_name, email: r.email, studentCode: r.student_code, balancePaise: Number(r.balance_paise || 0), status: r.status || "active" });
    }
    ok(res, out.slice(0, 15));
});

router.post(
    "/topups",
    requirePermission("wallet.topup"),
    validate({
        body: z.object({
            userId: id,
            amountPaise: paise(W.MAX_TOPUP_PAISE),
            mode: z.enum(["cash", "upi", "bank_transfer", "card"]),
            reference: z.string().trim().max(100).optional(),
            note: z.string().trim().max(300).optional(),
            idempotencyKey: idemKey,
        }),
    }),
    async (req, res) => {
        const b = req.body;
        if (b.mode !== "cash" && !b.reference) throw badRequest("A transaction reference is required for non-cash top-ups");
        const h = await assertCanHold(b.userId);
        const txn = await withTransaction(async (db) => {
            if (b.reference && b.mode !== "cash") {
                // Serialize on the reference so the same UPI/bank reference can never be credited twice.
                await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`wallet-topup:${b.mode}:${b.reference.toLowerCase()}`]);
                const dup = await db.query(
                    "SELECT 1 FROM wallet_transactions WHERE type = 'topup' AND mode = $1 AND LOWER(reference) = LOWER($2) AND idempotency_key <> $3",
                    [b.mode, b.reference, `topup:${b.idempotencyKey}`]
                );
                if (dup.rowCount) throw conflict("A top-up with this reference was already recorded");
                // ...and never also as a fee payment (shared registry across modules).
                await assertReferenceUnused(db, { mode: b.mode, reference: b.reference, ignoreWalletIdempotencyKey: `topup:${b.idempotencyKey}` });
            }
            const t = await W.credit(db, {
                userId: h.id, amountPaise: b.amountPaise, type: "topup", mode: b.mode, reference: b.reference, note: b.note,
                idempotencyKey: `topup:${b.idempotencyKey}`, createdBy: req.user.id,
            });
            if (!t.replayed) await audit(req, { action: "wallet.topup", entity: "wallet_transaction", entityId: t.id, after: { userId: h.id, amountPaise: b.amountPaise, mode: b.mode, reference: b.reference } }, db);
            return t;
        });
        if (!txn.replayed) {
            notifyHolder([h.id, ...(await guardianUserIds(h.id))], { type: "wallet", title: `Wallet topped up: ${W.rupees(b.amountPaise)}`, body: `${h.full_name} · balance ${W.rupees(txn.balance_after_paise)}` });
            emitToUser(h.id, "wallet:updated", { balancePaise: Number(txn.balance_after_paise) });
        }
        created(res, { ...txn, holder: { userId: h.id, fullName: h.full_name, studentCode: h.student_code } });
    }
);

router.get(
    "/topups",
    requirePermission("wallet.topup", "wallet.manage"),
    validate({ query: z.object({ from: dateStr.optional(), to: dateStr.optional(), page: z.coerce.number().int().positive().optional(), pageSize: z.coerce.number().int().positive().max(200).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [q.from || null, q.to || null];
        let where = `t.type = 'topup' AND ($1::date IS NULL OR (t.created_at AT TIME ZONE '${W.TZ}')::date >= $1) AND ($2::date IS NULL OR (t.created_at AT TIME ZONE '${W.TZ}')::date <= $2)`;
        if (!has(req, "wallet.manage")) {
            params.push(req.user.id);
            where += ` AND t.created_by = $${params.length}`;
        }
        const total = (await query(`SELECT COUNT(*)::int n, COALESCE(SUM(amount_paise),0)::bigint s FROM wallet_transactions t WHERE ${where}`, params)).rows[0];
        const { rows } = await query(
            `SELECT t.id, t.amount_paise, t.mode, t.reference, t.note, t.created_at, cu.full_name AS cashier_name,
                    hu.full_name AS holder_name, hu.id AS holder_user_id, s.student_code
               FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id JOIN users hu ON hu.id = w.user_id
               LEFT JOIN students s ON s.user_id = hu.id LEFT JOIN users cu ON cu.id = t.created_by
              WHERE ${where} ORDER BY t.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`,
            params
        );
        ok(res, rows, { ...pageMeta(pg, total.n), totalPaise: Number(total.s) });
    }
);

/* ================= Vendor POS (wallet.pos) ================= */

async function operatorMerchant(req, merchantId, { requireActive = false } = {}) {
    const m = (await query("SELECT * FROM merchants WHERE id = $1", [merchantId])).rows[0];
    if (!m) throw notFound("Merchant");
    if (!has(req, "wallet.manage")) {
        const op = await query("SELECT 1 FROM merchant_operators WHERE merchant_id = $1 AND user_id = $2", [merchantId, req.user.id]);
        if (!op.rowCount) throw forbidden("You are not an operator of this merchant");
    }
    if (requireActive && !m.is_active) throw new AppError(423, "MERCHANT_INACTIVE", "This merchant is not active");
    return m;
}

router.get("/pos/merchants", requirePermission("wallet.pos", "wallet.manage"), async (req, res) => {
    const { rows } = has(req, "wallet.manage")
        ? await query("SELECT * FROM merchants ORDER BY name")
        : await query("SELECT m.* FROM merchants m JOIN merchant_operators mo ON mo.merchant_id = m.id WHERE mo.user_id = $1 ORDER BY m.name", [req.user.id]);
    ok(res, rows);
});

router.post(
    "/pos/charge",
    requirePermission("wallet.pos"),
    posLimiter,
    validate({
        body: z.object({
            merchantId: id,
            token: z.string().trim().min(10).max(200),
            amountPaise: paise(W.MAX_DAILY_LIMIT_PAISE),
            note: z.string().trim().max(200).optional(),
            idempotencyKey: idemKey,
        }),
    }),
    async (req, res) => {
        const b = req.body;
        const merchant = await operatorMerchant(req, b.merchantId, { requireActive: true });
        const key = `pos:${merchant.id}:${b.idempotencyKey}`;
        // A retried request (network blip) returns the original charge instead of failing on the used token.
        const prior = await W.findByKey({ query }, key);
        if (prior) {
            if (prior.merchant_id !== merchant.id || -Number(prior.amount_paise) !== b.amountPaise) throw conflict("This idempotency key was already used for a different charge");
            return ok(res, { ...(await chargeView(prior)), replayed: true });
        }
        const nonce = W.parsePayToken(b.token);
        const txn = await withTransaction(async (db) => {
            const walletId = await W.consumeNonce(db, nonce);
            const owner = (await db.query("SELECT user_id FROM wallets WHERE id = $1", [walletId])).rows[0];
            const t = await W.debit(db, {
                userId: owner.user_id, amountPaise: b.amountPaise, type: "purchase", merchantId: merchant.id, note: b.note,
                reference: `POS-${merchant.code}`, idempotencyKey: key, createdBy: req.user.id, enforceDailyLimit: true,
            });
            await db.query("UPDATE wallet_pay_tokens SET used_txn_id = $2 WHERE nonce = $1", [nonce, t.id]);
            return { ...t, holderUserId: owner.user_id };
        });
        const view = await chargeView(txn);
        notifyUsers([txn.holderUserId], {
            type: "wallet",
            title: `Paid ${W.rupees(b.amountPaise)} at ${merchant.name}`,
            body: `Balance ${W.rupees(txn.balance_after_paise)}${b.note ? ` · ${b.note}` : ""}`,
            link: "/wallet",
        });
        emitToUser(txn.holderUserId, "wallet:debited", { txnId: txn.id, amountPaise: b.amountPaise, merchant: merchant.name, balancePaise: Number(txn.balance_after_paise) });
        created(res, view);
    }
);

async function chargeView(t) {
    const { rows } = await query(
        `SELECT t.id, t.type, t.amount_paise, t.balance_after_paise, t.note, t.created_at, m.name AS merchant_name,
                u.full_name AS holder_name, s.student_code
           FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id JOIN users u ON u.id = w.user_id
           LEFT JOIN students s ON s.user_id = u.id LEFT JOIN merchants m ON m.id = t.merchant_id
          WHERE t.id = $1`,
        [t.id]
    );
    const r = rows[0];
    // The vendor sees who paid and the amount, not the remaining balance.
    return { id: r.id, type: r.type, amountPaise: -Number(r.amount_paise), note: r.note, createdAt: r.created_at, merchantName: r.merchant_name, holderName: r.holder_name, studentCode: r.student_code };
}

router.post(
    "/pos/refund",
    requirePermission("wallet.pos", "wallet.manage"),
    validate({ body: z.object({ txnId: id, amountPaise: paise(W.MAX_DAILY_LIMIT_PAISE * 10), reason: z.string().trim().min(3).max(300), idempotencyKey: idemKey }) }),
    async (req, res) => {
        const b = req.body;
        const orig = (await query("SELECT * FROM wallet_transactions WHERE id = $1", [b.txnId])).rows[0];
        if (!orig || orig.type !== "purchase") throw notFound("Purchase");
        const merchant = await operatorMerchant(req, orig.merchant_id);
        const key = `refund:${b.idempotencyKey}`;
        const result = await withTransaction(async (db) => {
            const wallet = await W.lockWalletById(db, orig.wallet_id);
            const prior = await W.findByKey(db, key);
            if (prior) {
                if (prior.related_txn_id !== orig.id || Number(prior.amount_paise) !== b.amountPaise) throw conflict("This idempotency key was already used for a different refund");
                return { ...prior, replayed: true, holderUserId: wallet.user_id };
            }
            const fresh = (await db.query(`SELECT NOW() - created_at <= ($2 || ' hours')::interval AS in_window FROM wallet_transactions WHERE id = $1`, [orig.id, String(W.REFUND_WINDOW_HOURS)])).rows[0];
            if (!fresh.in_window && !has(req, "wallet.manage")) throw new AppError(409, "REFUND_WINDOW_CLOSED", `Refunds are allowed only within ${W.REFUND_WINDOW_HOURS} hours of the purchase`);
            const refunded = Number((await db.query("SELECT COALESCE(SUM(amount_paise),0)::bigint AS s FROM wallet_transactions WHERE related_txn_id = $1 AND type = 'refund'", [orig.id])).rows[0].s);
            const refundable = -Number(orig.amount_paise) - refunded;
            if (b.amountPaise > refundable) throw new AppError(409, "REFUND_EXCEEDS", `At most ${W.rupees(refundable)} can still be refunded on this purchase`);
            const t = await W.postTxn(db, wallet, {
                type: "refund", amountPaise: b.amountPaise, merchantId: merchant.id, relatedTxnId: orig.id, note: b.reason,
                reference: `REFUND-${orig.id}`, idempotencyKey: key, createdBy: req.user.id,
            });
            await audit(req, { action: "wallet.refund", entity: "wallet_transaction", entityId: t.id, after: { purchaseId: orig.id, amountPaise: b.amountPaise, reason: b.reason, merchantId: merchant.id } }, db);
            return { ...t, holderUserId: wallet.user_id };
        });
        if (!result.replayed) {
            notifyHolder([result.holderUserId], { type: "wallet", title: `Refund ${W.rupees(b.amountPaise)} from ${merchant.name}`, body: b.reason });
            emitToUser(result.holderUserId, "wallet:updated", { balancePaise: Number(result.balance_after_paise) });
        }
        const { holderUserId, balance_after_paise, ...rest } = result; // eslint-disable-line no-unused-vars
        created(res, rest);
    }
);

const posQuery = z.object({
    merchantId: id,
    date: dateStr.optional(),
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(200).optional(),
});

router.get("/pos/transactions", requirePermission("wallet.pos", "wallet.manage"), validate({ query: posQuery }), async (req, res) => {
    const q = req.validQuery;
    await operatorMerchant(req, q.merchantId);
    const pg = paginate(q);
    const params = [q.merchantId, q.date || null];
    const where = `t.merchant_id = $1 AND t.type IN ('purchase','refund') AND ($2::date IS NULL OR (t.created_at AT TIME ZONE '${W.TZ}')::date = $2)`;
    const total = (await query(`SELECT COUNT(*)::int n FROM wallet_transactions t WHERE ${where}`, params)).rows[0].n;
    const { rows } = await query(
        `SELECT t.id, t.type, t.amount_paise, t.note, t.related_txn_id, t.created_at, u.full_name AS holder_name, s.student_code,
                op.full_name AS operator_name,
                CASE WHEN t.type = 'purchase' THEN -t.amount_paise - COALESCE((SELECT SUM(r.amount_paise) FROM wallet_transactions r WHERE r.related_txn_id = t.id AND r.type = 'refund'), 0) END AS refundable_paise,
                CASE WHEN t.type = 'purchase' THEN NOW() - t.created_at <= ($3 || ' hours')::interval END AS refund_open
           FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id JOIN users u ON u.id = w.user_id
           LEFT JOIN students s ON s.user_id = u.id LEFT JOIN users op ON op.id = t.created_by
          WHERE ${where} ORDER BY t.id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`,
        [...params, String(W.REFUND_WINDOW_HOURS)]
    );
    ok(res, rows, pageMeta(pg, total));
});

router.get("/pos/summary", requirePermission("wallet.pos", "wallet.manage"), validate({ query: z.object({ merchantId: id }) }), async (req, res) => {
    const m = await operatorMerchant(req, req.validQuery.merchantId);
    const { rows } = await query(
        `SELECT COUNT(*) FILTER (WHERE type = 'purchase')::int AS sales_count,
                COALESCE(-SUM(amount_paise) FILTER (WHERE type = 'purchase'), 0)::bigint AS gross_paise,
                COUNT(*) FILTER (WHERE type = 'refund')::int AS refund_count,
                COALESCE(SUM(amount_paise) FILTER (WHERE type = 'refund'), 0)::bigint AS refunds_paise
           FROM wallet_transactions
          WHERE merchant_id = $1 AND (created_at AT TIME ZONE '${W.TZ}')::date = (NOW() AT TIME ZONE '${W.TZ}')::date`,
        [m.id]
    );
    const r = rows[0];
    ok(res, { merchant: m, today: { salesCount: r.sales_count, grossPaise: Number(r.gross_paise), refundCount: r.refund_count, refundsPaise: Number(r.refunds_paise), netPaise: Number(r.gross_paise) - Number(r.refunds_paise) } });
});

async function settlement(merchantIds, from, to) {
    const { rows } = await query(
        `SELECT m.id AS merchant_id, m.name AS merchant_name, (t.created_at AT TIME ZONE '${W.TZ}')::date AS day,
                COUNT(*) FILTER (WHERE t.type = 'purchase')::int AS sales_count,
                COALESCE(-SUM(t.amount_paise) FILTER (WHERE t.type = 'purchase'), 0)::bigint AS gross_paise,
                COALESCE(SUM(t.amount_paise) FILTER (WHERE t.type = 'refund'), 0)::bigint AS refunds_paise
           FROM wallet_transactions t JOIN merchants m ON m.id = t.merchant_id
          WHERE t.merchant_id = ANY($1) AND t.type IN ('purchase','refund')
            AND (t.created_at AT TIME ZONE '${W.TZ}')::date BETWEEN $2 AND $3
          GROUP BY m.id, m.name, day ORDER BY day DESC, m.name`,
        [merchantIds, from, to]
    );
    return rows.map((r) => ({ ...r, net_paise: Number(r.gross_paise) - Number(r.refunds_paise) }));
}

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() + 5.5 * 3600 * 1000 - n * 86400000).toISOString().slice(0, 10);
const rs = (p) => (Number(p) / 100).toFixed(2);

const settlementQuery = z.object({ merchantId: id.optional(), from: dateStr.optional(), to: dateStr.optional(), format: z.enum(["json", "csv"]).optional() });

router.get("/pos/settlement", requirePermission("wallet.pos", "wallet.manage"), validate({ query: settlementQuery }), async (req, res) => {
    const q = req.validQuery;
    let ids;
    if (q.merchantId) ids = [(await operatorMerchant(req, q.merchantId)).id];
    else if (has(req, "wallet.manage")) ids = (await query("SELECT id FROM merchants")).rows.map((r) => r.id);
    else ids = (await query("SELECT merchant_id FROM merchant_operators WHERE user_id = $1", [req.user.id])).rows.map((r) => r.merchant_id);
    const rows = await settlement(ids, q.from || daysAgo(30), q.to || istToday());
    if (q.format === "csv") {
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", 'attachment; filename="wallet-settlement.csv"');
        return res.send(
            toCsv(rows.map((r) => ({ ...r, gross: rs(r.gross_paise), refunds: rs(r.refunds_paise), net: rs(r.net_paise) })), [
                { key: "day", label: "Date" }, { key: "merchant_name", label: "Merchant" }, { key: "sales_count", label: "Sales" },
                { key: "gross", label: "Gross (INR)" }, { key: "refunds", label: "Refunds (INR)" }, { key: "net", label: "Net payable (INR)" },
            ])
        );
    }
    ok(res, rows);
});

/* ================= Admin (wallet.manage) ================= */

const merchantBody = z.object({
    code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/),
    name: nonEmpty.max(120),
    category: z.enum(["canteen", "stationery", "xerox", "store", "other"]),
    location: z.string().trim().max(200).optional(),
    isActive: z.boolean().optional(),
});

router.get("/admin/merchants", requirePermission("wallet.manage"), async (req, res) => {
    const { rows } = await query(
        `SELECT m.*,
                (SELECT COALESCE(json_agg(json_build_object('userId', u.id, 'fullName', u.full_name, 'email', u.email) ORDER BY u.full_name), '[]')
                   FROM merchant_operators mo JOIN users u ON u.id = mo.user_id WHERE mo.merchant_id = m.id) AS operators,
                (SELECT COALESCE(-SUM(amount_paise), 0)::bigint FROM wallet_transactions t WHERE t.merchant_id = m.id AND t.type = 'purchase') AS lifetime_sales_paise
           FROM merchants m ORDER BY m.name`
    );
    ok(res, rows);
});

router.post("/admin/merchants", requirePermission("wallet.manage"), validate({ body: merchantBody }), async (req, res) => {
    const b = req.body;
    const { rows } = await query(
        "INSERT INTO merchants (code, name, category, location, is_active) VALUES (UPPER($1), $2, $3, $4, COALESCE($5, TRUE)) RETURNING *",
        [b.code, b.name, b.category, b.location || null, b.isActive]
    );
    await audit(req, { action: "wallet.merchant.create", entity: "merchant", entityId: rows[0].id, after: rows[0] });
    created(res, rows[0]);
});

router.patch("/admin/merchants/:id", requirePermission("wallet.manage"), validate({ params: idParam, body: merchantBody.partial() }), async (req, res) => {
    const before = (await query("SELECT * FROM merchants WHERE id = $1", [req.params.id])).rows[0];
    if (!before) throw notFound("Merchant");
    const b = req.body;
    const { rows } = await query(
        `UPDATE merchants SET code = COALESCE(UPPER($2), code), name = COALESCE($3, name), category = COALESCE($4, category),
                location = COALESCE($5, location), is_active = COALESCE($6, is_active) WHERE id = $1 RETURNING *`,
        [req.params.id, b.code ?? null, b.name ?? null, b.category ?? null, b.location ?? null, b.isActive ?? null]
    );
    await audit(req, { action: "wallet.merchant.update", entity: "merchant", entityId: before.id, before, after: rows[0] });
    ok(res, rows[0]);
});

router.post(
    "/admin/merchants/:id/operators",
    requirePermission("wallet.manage"),
    validate({ params: idParam, body: z.object({ email: z.string().trim().email() }) }),
    async (req, res) => {
        const m = (await query("SELECT id FROM merchants WHERE id = $1", [req.params.id])).rows[0];
        if (!m) throw notFound("Merchant");
        const u = (await query("SELECT id, full_name, is_active FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL", [req.body.email])).rows[0];
        if (!u || !u.is_active) throw notFound("User");
        const h = await holderInfo(u.id);
        if (!(await permissionsForRoles(h.roles)).has("wallet.pos")) throw badRequest("This user's role cannot operate a POS (needs wallet.pos, e.g. the vendor role)");
        await query("INSERT INTO merchant_operators (merchant_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [m.id, u.id]);
        await audit(req, { action: "wallet.operator.add", entity: "merchant", entityId: m.id, after: { userId: u.id } });
        created(res, { merchantId: m.id, userId: u.id, fullName: u.full_name });
    }
);

router.delete(
    "/admin/merchants/:id/operators/:userId",
    requirePermission("wallet.manage"),
    validate({ params: z.object({ id, userId: id }) }),
    async (req, res) => {
        const r = await query("DELETE FROM merchant_operators WHERE merchant_id = $1 AND user_id = $2", [req.params.id, req.params.userId]);
        if (!r.rowCount) throw notFound("Operator");
        await audit(req, { action: "wallet.operator.remove", entity: "merchant", entityId: req.params.id, before: { userId: req.params.userId } });
        ok(res, { removed: true });
    }
);

router.get("/admin/overview", requirePermission("wallet.manage"), async (req, res) => {
    const today = `(t.created_at AT TIME ZONE '${W.TZ}')::date = (NOW() AT TIME ZONE '${W.TZ}')::date`;
    const totals = (
        await query(
            `SELECT (SELECT COUNT(*)::int FROM wallets) AS wallets,
                    (SELECT COUNT(*)::int FROM wallets WHERE status = 'frozen') AS frozen,
                    (SELECT COALESCE(SUM(balance_paise),0)::bigint FROM wallets) AS total_balance_paise,
                    (SELECT COALESCE(SUM(amount_paise),0)::bigint FROM wallet_transactions t WHERE type = 'topup' AND ${today}) AS topups_today_paise,
                    (SELECT COALESCE(-SUM(amount_paise),0)::bigint FROM wallet_transactions t WHERE type = 'purchase' AND ${today}) AS purchases_today_paise,
                    (SELECT COALESCE(-SUM(amount_paise),0)::bigint FROM wallet_transactions t WHERE type IN ('fee_payment','fine_payment') AND ${today}) AS dues_today_paise`
        )
    ).rows[0];
    // Ledger integrity: cached balances must equal the ledger sum.
    const mismatch = (
        await query(
            `SELECT COUNT(*)::int AS n FROM wallets w
              WHERE w.balance_paise <> COALESCE((SELECT SUM(amount_paise) FROM wallet_transactions t WHERE t.wallet_id = w.id), 0)`
        )
    ).rows[0].n;
    const merchants = await settlement((await query("SELECT id FROM merchants")).rows.map((r) => r.id), istToday(), istToday());
    ok(res, { ...Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Number(v)])), ledgerMismatches: mismatch, merchantsToday: merchants });
});

router.get(
    "/admin/wallets",
    requirePermission("wallet.manage"),
    validate({ query: z.object({ search: z.string().trim().max(100).optional(), status: z.enum(["active", "frozen"]).optional(), page: z.coerce.number().int().positive().optional(), pageSize: z.coerce.number().int().positive().max(200).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [q.search || null, q.status || null];
        const where = `($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR s.student_code ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR w.status = $2)`;
        const total = (await query(`SELECT COUNT(*)::int n FROM wallets w JOIN users u ON u.id = w.user_id LEFT JOIN students s ON s.user_id = u.id WHERE ${where}`, params)).rows[0].n;
        const { rows } = await query(
            `SELECT w.id, w.user_id, w.balance_paise, w.status, w.daily_limit_paise, (w.pin_hash IS NOT NULL) AS has_pin, w.pin_locked_until, w.updated_at,
                    u.full_name, u.email, s.student_code
               FROM wallets w JOIN users u ON u.id = w.user_id LEFT JOIN students s ON s.user_id = u.id
              WHERE ${where} ORDER BY u.full_name LIMIT ${pg.limit} OFFSET ${pg.offset}`,
            params
        );
        ok(res, rows, pageMeta(pg, total));
    }
);

router.get(
    "/admin/topups-by-cashier",
    requirePermission("wallet.manage"),
    validate({ query: z.object({ from: dateStr.optional(), to: dateStr.optional(), format: z.enum(["json", "csv"]).optional() }) }),
    async (req, res) => {
        const q = req.validQuery;
        const { rows } = await query(
            `SELECT cu.id AS cashier_id, cu.full_name AS cashier_name, t.mode, COUNT(*)::int AS count, SUM(t.amount_paise)::bigint AS total_paise
               FROM wallet_transactions t LEFT JOIN users cu ON cu.id = t.created_by
              WHERE t.type = 'topup' AND (t.created_at AT TIME ZONE '${W.TZ}')::date BETWEEN $1 AND $2
              GROUP BY cu.id, cu.full_name, t.mode ORDER BY cu.full_name, t.mode`,
            [q.from || daysAgo(30), q.to || istToday()]
        );
        if (q.format === "csv") {
            res.setHeader("Content-Type", "text/csv");
            res.setHeader("Content-Disposition", 'attachment; filename="wallet-topups-by-cashier.csv"');
            return res.send(toCsv(rows.map((r) => ({ ...r, total: rs(r.total_paise) })), [
                { key: "cashier_name", label: "Cashier" }, { key: "mode", label: "Mode" }, { key: "count", label: "Top-ups" }, { key: "total", label: "Total (INR)" },
            ]));
        }
        ok(res, rows);
    }
);

router.post(
    "/admin/transactions/:id/reverse",
    requirePermission("wallet.manage"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(5).max(300) }) }),
    async (req, res) => {
        const orig = (await query("SELECT * FROM wallet_transactions WHERE id = $1", [req.params.id])).rows[0];
        if (!orig) throw notFound("Transaction");
        if (!["topup", "adjustment"].includes(orig.type)) {
            throw badRequest("Only top-ups and adjustments can be reversed here. Use a refund for purchases; fee payments are reversed in Finance");
        }
        const t = await withTransaction(async (db) => {
            const wallet = await W.lockWalletById(db, orig.wallet_id);
            const done = await db.query("SELECT 1 FROM wallet_transactions WHERE related_txn_id = $1 AND type = 'reversal'", [orig.id]);
            if (done.rowCount) throw conflict("This transaction was already reversed");
            const r = await W.adjust(db, wallet, { type: "reversal", amountPaise: -Number(orig.amount_paise), relatedTxnId: orig.id, note: req.body.reason, reference: `REV-${orig.id}`, createdBy: req.user.id });
            await audit(req, { action: "wallet.reverse", entity: "wallet_transaction", entityId: r.id, before: orig, after: { reason: req.body.reason } }, db);
            return { ...r, holderUserId: wallet.user_id };
        });
        notifyHolder([t.holderUserId], { type: "wallet", title: "Wallet transaction reversed", body: `${W.rupees(Math.abs(t.amount_paise))} — ${req.body.reason}` });
        emitToUser(t.holderUserId, "wallet:updated", { balancePaise: Number(t.balance_after_paise) });
        created(res, t);
    }
);

module.exports = {
    key: "wallet",
    name: "Campus Wallet",
    description: "Prepaid campus wallet: counter top-ups, QR payments at canteen and stores, refunds",
    sortOrder: 63,
    basePath: "/wallet",
    router,
    permissions: [
        { key: "wallet.use", description: "Hold a campus wallet: view balance and history, set PIN, pay by QR, freeze" },
        { key: "wallet.guardian", description: "View linked children's wallets, set their daily limit, freeze them" },
        { key: "wallet.topup", description: "Top up wallets at the accounts counter (cash / UPI reference)" },
        { key: "wallet.pos", description: "Operate a merchant point of sale: charge pay codes, refund, view sales" },
        { key: "wallet.manage", description: "Administer wallets and merchants: operators, adjustments, reversals, freeze, PIN reset, reports" },
    ],
};
