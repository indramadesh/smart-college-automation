const jwt = require("jsonwebtoken");
const env = require("../config/env");
const { query } = require("../db");
const { unauthorized, AppError } = require("../core/errors");

// Endpoints usable while a temporary password is still in place.
const PASSWORD_CHANGE_ALLOWED = ["/api/v1/auth/"];
const { permissionsForRoles } = require("../core/rbac");

/**
 * Verifies the Bearer access token, then reloads the user so deactivated accounts and
 * role changes take effect immediately. Sets req.user = { id, email, fullName, roles, permissions }.
 */
async function authenticate(req, res, next) {
    const header = req.headers.authorization || "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) return next(unauthorized());

    let payload;
    try {
        payload = jwt.verify(token, env.jwt.accessSecret);
    } catch {
        return next(unauthorized("Session expired or invalid token"));
    }
    if (payload.typ !== "access") return next(unauthorized("Invalid token"));

    req.user = await loadAuthUser(payload.sub);
    if (!req.user) return next(unauthorized("Account is inactive"));
    // A temporary password must be changed before anything else (enforced here, not only in the UI).
    if (req.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.some((p) => req.originalUrl.startsWith(p))) {
        return next(new AppError(403, "PASSWORD_CHANGE_REQUIRED", "Please change your temporary password first."));
    }
    next();
}

async function loadAuthUser(userId) {
    const { rows } = await query(
        `SELECT u.id, u.email, u.full_name, u.must_change_password,
                COALESCE(array_agg(DISTINCT r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles,
                (SELECT COALESCE(json_agg(json_build_object('key', p.key, 'effect', o.effect)), '[]'::json)
                   FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
                  WHERE o.user_id = u.id) AS overrides
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = $1 AND u.is_active AND u.deleted_at IS NULL
          GROUP BY u.id`,
        [userId]
    );
    if (!rows[0]) return null;
    const u = rows[0];
    // Effective permissions = role permissions + per-user grants - per-user denies.
    // A super administrator always keeps every permission (denies don't apply).
    const permissions = new Set(await permissionsForRoles(u.roles));
    if (!u.roles.includes("super_admin")) {
        for (const o of u.overrides) {
            if (o.effect === "grant") permissions.add(o.key);
            else permissions.delete(o.key);
        }
    }
    return {
        id: u.id,
        email: u.email,
        fullName: u.full_name,
        mustChangePassword: u.must_change_password,
        roles: u.roles,
        permissions,
    };
}

module.exports = { authenticate, loadAuthUser };
