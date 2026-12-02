const crypto = require("crypto");
const { query } = require("../../db");
const { badRequest, forbidden, notFound } = require("../../core/errors");
const { hashPassword } = require("../auth/auth.service");

/** Readable temporary password, e.g. "Kx7m-Qp2a-9Rtz". Always contains a letter and a digit. */
function tempPassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    const bytes = crypto.randomBytes(12);
    let s = "";
    for (let i = 0; i < 12; i++) s += alphabet[bytes[i] % alphabet.length];
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}7a`;
}

async function roleIds(db, keys) {
    const { rows } = await db.query("SELECT id, key FROM roles WHERE key = ANY($1)", [keys]);
    if (rows.length !== new Set(keys).size) throw badRequest("One or more roles do not exist");
    return rows.map((r) => r.id);
}

/** Only a super admin may grant super_admin. */
function assertCanGrant(actor, roles) {
    if (roles.includes("super_admin") && !actor.roles.includes("super_admin")) {
        throw forbidden("Only a super administrator can grant the super_admin role");
    }
}

/**
 * Create a user inside an existing transaction. Returns { user, temporaryPassword? }.
 * If no password is given a temporary one is generated and must be changed at first login.
 */
async function createUser(db, actor, { email, fullName, phone, password, roles }) {
    assertCanGrant(actor, roles);
    const temp = password ? null : tempPassword();
    const { rows } = await db.query(
        `INSERT INTO users (email, password_hash, full_name, phone, must_change_password)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, email, full_name, phone, is_active, created_at`,
        [email.toLowerCase(), await hashPassword(password || temp), fullName, phone || null, !password]
    );
    const user = rows[0];
    const ids = await roleIds(db, roles);
    await db.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, unnest($2::bigint[])", [user.id, ids]);
    return { user: { ...user, roles }, temporaryPassword: temp };
}

async function setRoles(db, actor, userId, roles) {
    assertCanGrant(actor, roles);
    const current = await db.query(
        "SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1",
        [userId]
    );
    if (current.rows.some((r) => r.key === "super_admin") && !actor.roles.includes("super_admin")) {
        throw forbidden("Only a super administrator can modify a super administrator");
    }
    const ids = await roleIds(db, roles);
    await db.query("DELETE FROM user_roles WHERE user_id = $1", [userId]);
    await db.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, unnest($2::bigint[])", [userId, ids]);
}

async function listUsers({ search, role, limit, offset }) {
    const params = [];
    const where = ["u.deleted_at IS NULL"];
    if (search) {
        params.push(`%${search}%`);
        where.push(`(u.full_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }
    if (role) {
        params.push(role);
        where.push(`EXISTS (SELECT 1 FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id
                             WHERE ur2.user_id = u.id AND r2.key = $${params.length})`);
    }
    const whereSql = where.join(" AND ");
    const total = (await query(`SELECT COUNT(*) AS n FROM users u WHERE ${whereSql}`, params)).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `SELECT u.id, u.email, u.full_name, u.phone, u.is_active, u.last_login_at, u.created_at,
                (SELECT COUNT(*) FILTER (WHERE effect = 'grant') FROM user_permission_overrides o WHERE o.user_id = u.id) AS extra_grants,
                (SELECT COUNT(*) FILTER (WHERE effect = 'deny') FROM user_permission_overrides o WHERE o.user_id = u.id) AS extra_denies,
                COALESCE(array_agg(r.key ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE ${whereSql}
          GROUP BY u.id
          ORDER BY u.created_at DESC
          LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

async function getUser(id) {
    const { rows } = await query(
        `SELECT u.id, u.email, u.full_name, u.phone, u.is_active,
                COALESCE(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
           FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
          WHERE u.id = $1 AND u.deleted_at IS NULL GROUP BY u.id`,
        [id]
    );
    if (!rows[0]) throw notFound("User");
    return rows[0];
}

module.exports = { createUser, setRoles, listUsers, getUser, tempPassword };
