// Signed, short-lived personal QR passes (digital ID card, library pass, event check-in).
// Token: "SCMP1.<userId>.<expiresEpochSec>.<sig>"; sig = HMAC-SHA256(QR_SECRET, "pass.<userId>.<exp>").
// The holder's screen refreshes the token; a screenshot stops working once it expires.
const crypto = require("crypto");
const env = require("../config/env");

const PREFIX = "SCMP1";
const DEFAULT_TTL_SECONDS = 120;

const sign = (userId, exp) => crypto.createHmac("sha256", env.qrSecret).update(`pass.${userId}.${exp}`).digest("base64url").slice(0, 22);

/** Issue a pass token for a user. */
function issuePass(userId, ttlSeconds = DEFAULT_TTL_SECONDS) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    return { token: `${PREFIX}.${userId}.${exp}.${sign(userId, exp)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Verify a pass token. Returns the user id, or null if forged / expired / malformed. */
function verifyPass(token) {
    const parts = String(token || "").trim().split(".");
    if (parts.length !== 4 || parts[0] !== PREFIX) return null;
    const userId = Number(parts[1]);
    const exp = Number(parts[2]);
    if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(exp)) return null;
    if (exp < Math.floor(Date.now() / 1000)) return null;
    const expected = Buffer.from(sign(userId, exp));
    const given = Buffer.from(parts[3]);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    return userId;
}

module.exports = { issuePass, verifyPass };
