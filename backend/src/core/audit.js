const { query } = require("../db");
const { clientIp } = require("./http");

/**
 * Record a sensitive action (FR-AUTH-07). Never throws: audit failures are logged, not fatal.
 * `db` may be a transaction client so the audit row commits with the change.
 */
async function audit(req, { action, entity, entityId, before, after }, db) {
    const run = db ? db.query.bind(db) : query;
    try {
        await run(
            `INSERT INTO audit_logs (user_id, action, entity, entity_id, before_data, after_data, ip)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
                req?.user?.id || null,
                action,
                entity,
                entityId != null ? String(entityId) : null,
                before ? JSON.stringify(stripSecrets(before)) : null,
                after ? JSON.stringify(stripSecrets(after)) : null,
                req ? clientIp(req) : null,
            ]
        );
    } catch (err) {
        console.error("Audit log failed:", err.message);
    }
}

function stripSecrets(obj) {
    if (!obj || typeof obj !== "object") return obj;
    const copy = { ...obj };
    for (const k of ["password", "password_hash", "descriptor", "qr_secret", "token", "token_hash"]) delete copy[k];
    return copy;
}

module.exports = { audit };
