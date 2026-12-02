const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const env = require("../../config/env");
const { query, withTransaction } = require("../../db");
const { unauthorized, badRequest } = require("../../core/errors");
const { clientIp } = require("../../core/http");
const { audit } = require("../../core/audit");
const { loadAuthUser } = require("../../middleware/authenticate");
const { enabledModules } = require("../../core/moduleRegistry");

const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const BCRYPT_ROUNDS = 12;

const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_ROUNDS);

function signAccessToken(userId) {
    return jwt.sign({ sub: userId, typ: "access" }, env.jwt.accessSecret, { expiresIn: env.jwt.accessTtl });
}

async function issueRefreshToken(userId, req, db = { query }) {
    const token = crypto.randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + env.jwt.refreshTtlDays * 86400_000);
    await db.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent, ip) VALUES ($1, $2, $3, $4, $5)`,
        [userId, sha256(token), expiresAt, req.headers["user-agent"]?.slice(0, 300) || null, clientIp(req)]
    );
    return { token, expiresAt };
}

async function recordLogin(req, email, userId, success, reason) {
    await query(
        `INSERT INTO login_history (user_id, email, success, reason, ip, user_agent) VALUES ($1, $2, $3, $4, $5, $6)`,
        [userId, email, success, reason, clientIp(req), req.headers["user-agent"]?.slice(0, 300) || null]
    );
}

// Constant-ish time for unknown users so email existence is not leaked via timing.
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 10);

async function login(req, email, password) {
    const { rows } = await query(
        "SELECT id, password_hash, is_active FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL",
        [email]
    );
    const user = rows[0];
    const valid = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !valid) {
        await recordLogin(req, email, user?.id || null, false, "invalid_credentials");
        throw unauthorized("Invalid email or password");
    }
    if (!user.is_active) {
        await recordLogin(req, email, user.id, false, "inactive");
        throw unauthorized("Your account has been deactivated. Contact the administrator.");
    }

    await query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);
    await recordLogin(req, email, user.id, true, null);
    const refresh = await issueRefreshToken(user.id, req);
    return { accessToken: signAccessToken(user.id), refresh, profile: await getProfile(user.id) };
}

/** Rotate a refresh token: the old one is revoked; reuse of a revoked token revokes the whole family. */
async function refresh(req, token) {
    if (!token) throw unauthorized("No refresh token");
    const result = await withTransaction(async (db) => {
        const { rows } = await db.query(
            "SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE",
            [sha256(token)]
        );
        const row = rows[0];
        if (!row) throw unauthorized("Invalid session");
        // A token rotated in the last few seconds may be replayed legitimately by a second tab
        // or a duplicate request; outside this grace window, reuse means possible theft.
        const graceMs = 20_000;
        const benignReplay = row.revoked_at && Date.now() - new Date(row.revoked_at).getTime() < graceMs;
        if (row.revoked_at && !benignReplay) {
            // Token reuse => possible theft. Revoke all sessions of this user (back-dated so the
            // grace window cannot be used to keep any of them alive).
            await db.query(
                "UPDATE refresh_tokens SET revoked_at = NOW() - INTERVAL '1 day' WHERE user_id = $1 AND (revoked_at IS NULL OR revoked_at > NOW() - INTERVAL '1 minute')",
                [row.user_id]
            );
            return { theft: true }; // commit the revocation, then reject (below)
        }
        if (new Date(row.expires_at) < new Date()) throw unauthorized("Session expired. Please log in again.");

        const user = await loadAuthUser(row.user_id);
        if (!user) throw unauthorized("Account is inactive");

        if (!row.revoked_at) await db.query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1", [row.id]);
        const next = await issueRefreshToken(row.user_id, req, db);
        return { accessToken: signAccessToken(row.user_id), refresh: next, userId: row.user_id };
    });
    if (result.theft) throw unauthorized("Session revoked. Please log in again.");
    return result;
}

async function logout(token) {
    if (token) await query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1", [sha256(token)]);
}

async function forgotPassword(req, email) {
    const { rows } = await query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL AND is_active",
        [email]
    );
    if (!rows[0]) return null; // do not reveal whether the email exists
    const token = crypto.randomBytes(32).toString("base64url");
    await query(
        `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
        [rows[0].id, sha256(token)]
    );
    const link = `${env.publicAppUrl}/reset-password?token=${token}`;
    // No email provider is configured yet (optional integration). Log the link for development.
    console.log(`[password-reset] ${email}: ${link}`);
    return link;
}

async function resetPassword(req, token, newPassword) {
    await withTransaction(async (db) => {
        const { rows } = await db.query(
            `SELECT id, user_id FROM password_resets
              WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() FOR UPDATE`,
            [sha256(token)]
        );
        if (!rows[0]) throw badRequest("This reset link is invalid or has expired");
        await db.query("UPDATE password_resets SET used_at = NOW() WHERE id = $1", [rows[0].id]);
        await db.query("UPDATE users SET password_hash = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2", [
            await hashPassword(newPassword),
            rows[0].user_id,
        ]);
        await db.query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [
            rows[0].user_id,
        ]);
        await audit(req, { action: "password.reset", entity: "user", entityId: rows[0].user_id }, db);
    });
}

/**
 * Change password. Every OTHER signed-in session (other devices / a stolen session) is signed out;
 * the current session (identified by its refresh token) stays signed in.
 */
async function changePassword(req, currentPassword, newPassword, currentRefreshToken) {
    const { rows } = await query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
    if (!(await bcrypt.compare(currentPassword, rows[0].password_hash))) throw badRequest("Current password is incorrect");
    if (await bcrypt.compare(newPassword, rows[0].password_hash)) throw badRequest("Choose a password different from your current one");
    await query("UPDATE users SET password_hash = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2", [
        await hashPassword(newPassword),
        req.user.id,
    ]);
    const keep = currentRefreshToken ? sha256(currentRefreshToken) : "";
    const { rowCount } = await query(
        "UPDATE refresh_tokens SET revoked_at = NOW() - INTERVAL '1 day' WHERE user_id = $1 AND revoked_at IS NULL AND token_hash <> $2",
        [req.user.id, keep]
    );
    await audit(req, { action: "password.change", entity: "user", entityId: req.user.id, after: { otherSessionsSignedOut: rowCount } });
    return { otherSessionsSignedOut: rowCount };
}

/** Everything the frontend needs to render a role-aware UI. */
async function getProfile(userId) {
    const user = await loadAuthUser(userId);
    const { rows } = await query(
        `SELECT u.phone, u.last_login_at,
                s.id AS student_id, s.student_code, s.section_id, s.department_id AS student_department_id,
                f.id AS faculty_id, f.faculty_code, f.department_id AS faculty_department_id,
                (fe.student_id IS NOT NULL) AS face_registered
           FROM users u
           LEFT JOIN students s ON s.user_id = u.id
           LEFT JOIN faculty f ON f.user_id = u.id
           LEFT JOIN face_embeddings fe ON fe.student_id = s.id
          WHERE u.id = $1`,
        [userId]
    );
    const extra = rows[0] || {};
    return {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: extra.phone,
        roles: user.roles,
        // Plain-language duty of each built-in role (shown on the dashboard).
        duties: user.roles.map((r) => require("../../core/defaultRoles").ROLES[r]?.duty).filter(Boolean),
        permissions: [...user.permissions].sort(),
        mustChangePassword: user.mustChangePassword,
        lastLoginAt: extra.last_login_at,
        student: extra.student_id
            ? {
                  id: extra.student_id,
                  code: extra.student_code,
                  sectionId: extra.section_id,
                  departmentId: extra.student_department_id,
                  faceRegistered: extra.face_registered,
              }
            : null,
        faculty: extra.faculty_id
            ? { id: extra.faculty_id, code: extra.faculty_code, departmentId: extra.faculty_department_id }
            : null,
        modules: [...(await enabledModules())],
    };
}

module.exports = { login, refresh, logout, forgotPassword, resetPassword, changePassword, getProfile, hashPassword };
