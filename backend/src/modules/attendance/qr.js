// Rotating, signed QR tokens (FR-ATT-03/04).
// Token = "SCM1.<sessionId>.<window>.<sig>", window = floor(now / rotateSeconds),
// sig = HMAC-SHA256(session.qr_secret, "<sessionId>.<window>"). The per-session secret never leaves the server,
// so a QR cannot be forged, and a photographed QR stops working after the next rotation.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const env = require("../../config/env");

const PREFIX = "SCM1";

const currentWindow = (rotateSeconds, now = Date.now()) => Math.floor(now / 1000 / rotateSeconds);

const sign = (secret, sessionId, window) =>
    crypto.createHmac("sha256", secret).update(`${sessionId}.${window}`).digest("base64url").slice(0, 22);

function makeToken(session, now = Date.now()) {
    const window = currentWindow(session.qr_rotate_seconds, now);
    const secondsLeft = session.qr_rotate_seconds - (Math.floor(now / 1000) % session.qr_rotate_seconds);
    return { token: `${PREFIX}.${session.id}.${window}.${sign(session.qr_secret, session.id, window)}`, secondsLeft };
}

/** Parse without verifying (to find the session). Returns null if the format is wrong. */
function parseToken(token) {
    const parts = String(token || "").trim().split(".");
    if (parts.length !== 4 || parts[0] !== PREFIX) return null;
    const sessionId = Number(parts[1]);
    const window = Number(parts[2]);
    if (!Number.isSafeInteger(sessionId) || !Number.isSafeInteger(window)) return null;
    return { sessionId, window, sig: parts[3] };
}

/** Accept the current window and the previous one (grace for scan latency). */
function verifyToken(session, parsed, now = Date.now()) {
    const cur = currentWindow(session.qr_rotate_seconds, now);
    if (parsed.window !== cur && parsed.window !== cur - 1) return false;
    const expected = Buffer.from(sign(session.qr_secret, session.id, parsed.window));
    const given = Buffer.from(parsed.sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

// Scan ticket: proves "this student scanned a valid QR for this session" for a short time,
// so the face step can complete without the QR being re-scanned.
const issueScanTicket = (sessionId, studentId, seconds) =>
    jwt.sign({ typ: "scan", sid: sessionId, stu: studentId }, env.qrSecret, { expiresIn: seconds });

function verifyScanTicket(ticket) {
    try {
        const p = jwt.verify(ticket, env.qrSecret);
        return p.typ === "scan" ? p : null;
    } catch {
        return null;
    }
}

module.exports = { makeToken, parseToken, verifyToken, issueScanTicket, verifyScanTicket, currentWindow };
