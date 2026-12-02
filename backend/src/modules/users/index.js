const express = require("express");
const { query, withTransaction } = require("../../db");
const { validate, z, idParam, id } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission } = require("../../middleware/authorize");
const { audit } = require("../../core/audit");
const { badRequest, forbidden, notFound } = require("../../core/errors");
const { ROLES, resetRoleToDefaults } = require("../../core/defaultRoles");
const { invalidateRoleCache } = require("../../core/rbac");
const { hashPassword } = require("../auth/auth.service");
const service = require("./users.service");

const router = express.Router();

const userBody = z.object({
    email: z.string().trim().email(),
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(20).optional(),
    password: z.string().min(8).max(128).optional(),
    roles: z.array(z.string()).min(1),
});

router.get("/", requirePermission("users.read", "users.manage"), async (req, res) => {
    const pg = paginate(req.query);
    const { rows, total } = await service.listUsers({ search: req.query.search, role: req.query.role, ...pg });
    ok(res, rows, pageMeta(pg, total));
});

router.post("/", requirePermission("users.manage"), validate({ body: userBody }), async (req, res) => {
    const result = await withTransaction(async (db) => {
        const r = await service.createUser(db, req.user, req.body);
        await audit(req, { action: "user.create", entity: "user", entityId: r.user.id, after: r.user }, db);
        return r;
    });
    created(res, result);
});

router.get("/:id", requirePermission("users.read", "users.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.getUser(req.params.id))
);

router.patch(
    "/:id",
    requirePermission("users.manage"),
    validate({
        params: idParam,
        body: z.object({
            fullName: z.string().trim().min(2).max(120).optional(),
            phone: z.string().trim().max(20).nullable().optional(),
            roles: z.array(z.string()).min(1).optional(),
        }),
    }),
    async (req, res) => {
        const before = await service.getUser(req.params.id);
        await withTransaction(async (db) => {
            const { fullName, phone, roles } = req.body;
            await db.query(
                `UPDATE users SET full_name = COALESCE($2, full_name),
                        phone = CASE WHEN $3::boolean THEN $4 ELSE phone END, updated_at = NOW()
                  WHERE id = $1`,
                [req.params.id, fullName ?? null, phone !== undefined, phone ?? null]
            );
            if (roles) await service.setRoles(db, req.user, req.params.id, roles);
            await audit(req, { action: "user.update", entity: "user", entityId: req.params.id, before, after: req.body }, db);
        });
        ok(res, await service.getUser(req.params.id));
    }
);

// FR-AUTH-04: activate / deactivate
router.patch(
    "/:id/status",
    requirePermission("users.manage"),
    validate({ params: idParam, body: z.object({ isActive: z.boolean() }) }),
    async (req, res) => {
        if (req.params.id === req.user.id) throw badRequest("You cannot change your own account status");
        const target = await service.getUser(req.params.id);
        if (target.roles.includes("super_admin") && !req.user.roles.includes("super_admin")) throw forbidden();
        await query("UPDATE users SET is_active = $2, updated_at = NOW() WHERE id = $1", [req.params.id, req.body.isActive]);
        if (!req.body.isActive) {
            await query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [req.params.id]);
        }
        await audit(req, {
            action: req.body.isActive ? "user.activate" : "user.deactivate",
            entity: "user",
            entityId: req.params.id,
        });
        ok(res, { id: req.params.id, isActive: req.body.isActive });
    }
);

router.post("/:id/reset-password", requirePermission("users.manage"), validate({ params: idParam }), async (req, res) => {
    const target = await service.getUser(req.params.id);
    if (target.roles.includes("super_admin") && !req.user.roles.includes("super_admin")) throw forbidden();
    const temp = service.tempPassword();
    await query("UPDATE users SET password_hash = $2, must_change_password = TRUE, updated_at = NOW() WHERE id = $1", [
        req.params.id,
        await hashPassword(temp),
    ]);
    await query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [req.params.id]);
    await audit(req, { action: "user.password_reset_by_admin", entity: "user", entityId: req.params.id });
    ok(res, { temporaryPassword: temp });
});

/* ---------- Roles & permissions (FR-AUTH-08: configurable without code changes) ---------- */

const rolesRouter = express.Router();

rolesRouter.get("/", requirePermission("users.read", "users.manage", "roles.manage"), async (req, res) => {
    const { rows } = await query(
        `SELECT r.id, r.key, r.name, r.description, r.is_system, r.customized_at,
                COALESCE(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), '{}') AS permissions,
                (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS user_count
           FROM roles r
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id
          GROUP BY r.id ORDER BY r.is_system DESC, r.id`
    );
    // Built-in roles carry their duty description and whether they differ from defaults.
    ok(
        res,
        rows.map((r) => {
            const def = ROLES[r.key];
            const defaults = def ? (def.perms === "*" ? null : [...new Set(def.perms)].sort()) : null;
            return {
                ...r,
                duty: def?.duty || r.description,
                has_defaults: !!def,
                matches_defaults: defaults ? JSON.stringify(defaults) === JSON.stringify([...r.permissions].sort()) : null,
            };
        })
    );
});

/** Permission catalog grouped by module (only installed modules). */
rolesRouter.get("/permissions", requirePermission("roles.manage", "users.manage"), async (req, res) => {
    const { rows } = await query(
        `SELECT p.key, p.module_key, p.description, m.name AS module_name, m.enabled AS module_enabled, m.sort_order
           FROM permissions p JOIN modules m ON m.key = p.module_key
          WHERE m.is_installed
          ORDER BY m.sort_order, m.name, p.key`
    );
    ok(res, rows);
});

rolesRouter.post(
    "/",
    requirePermission("roles.manage"),
    validate({
        body: z.object({
            key: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/, "lowercase letters, digits and _"),
            name: z.string().trim().min(2).max(80),
            description: z.string().max(300).optional(),
            cloneFrom: z.string().optional(), // copy permissions from an existing role
        }),
    }),
    async (req, res) => {
        const role = await withTransaction(async (db) => {
            const { rows } = await db.query(
                "INSERT INTO roles (key, name, description, customized_at) VALUES ($1, $2, $3, NOW()) RETURNING *",
                [req.body.key, req.body.name, req.body.description || null]
            );
            if (req.body.cloneFrom) {
                if (req.body.cloneFrom === "super_admin") throw badRequest("The super administrator role cannot be cloned");
                await db.query(
                    `INSERT INTO role_permissions (role_id, permission_id)
                     SELECT $1, rp.permission_id FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.key = $2`,
                    [rows[0].id, req.body.cloneFrom]
                );
            }
            await audit(req, { action: "role.create", entity: "role", entityId: rows[0].id, after: { ...rows[0], cloneFrom: req.body.cloneFrom } }, db);
            return rows[0];
        });
        invalidateRoleCache();
        created(res, role);
    }
);

rolesRouter.delete("/:id", requirePermission("roles.manage"), validate({ params: z.object({ id }) }), async (req, res) => {
    const role = (await query("SELECT r.*, (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS users FROM roles r WHERE r.id = $1", [req.params.id])).rows[0];
    if (!role) throw notFound("Role");
    if (role.is_system || ROLES[role.key]) throw badRequest("Built-in roles cannot be deleted");
    if (role.users > 0) throw badRequest(`${role.users} user(s) still have this role. Move them to another role first.`);
    await query("DELETE FROM roles WHERE id = $1", [role.id]);
    await audit(req, { action: "role.delete", entity: "role", entityId: role.id, before: role });
    invalidateRoleCache();
    ok(res, { deleted: true });
});

rolesRouter.put(
    "/:id/permissions",
    requirePermission("roles.manage"),
    validate({ params: z.object({ id }), body: z.object({ permissions: z.array(z.string()) }) }),
    async (req, res) => {
        const role = (await query("SELECT r.*, (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS user_count FROM roles r WHERE r.id = $1", [req.params.id])).rows[0];
        if (!role) throw notFound("Role");
        if (role.key === "super_admin") throw badRequest("Super administrator always has every permission");
        // Guard against locking everyone out of role management.
        if (req.body.permissions.length === 0 && role.user_count > 0) throw badRequest("A role in use needs at least one permission");
        await withTransaction(async (db) => {
            const before = await db.query(
                "SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1",
                [role.id]
            );
            await db.query("DELETE FROM role_permissions WHERE role_id = $1", [role.id]);
            await db.query(
                "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = ANY($2)",
                [role.id, req.body.permissions]
            );
            await db.query("UPDATE roles SET customized_at = NOW() WHERE id = $1", [role.id]);
            await audit(
                req,
                {
                    action: "role.permissions.update",
                    entity: "role",
                    entityId: role.id,
                    before: { permissions: before.rows.map((r) => r.key) },
                    after: { permissions: req.body.permissions },
                },
                db
            );
        });
        invalidateRoleCache();
        ok(res, { id: role.id, permissions: req.body.permissions });
    }
);

rolesRouter.post("/:id/reset", requirePermission("roles.manage"), validate({ params: z.object({ id }) }), async (req, res) => {
    const role = (await query("SELECT * FROM roles WHERE id = $1", [req.params.id])).rows[0];
    if (!role) throw notFound("Role");
    if (!ROLES[role.key]) throw badRequest("Only built-in roles have defaults to reset to");
    await withTransaction(async (db) => {
        await resetRoleToDefaults(db, role.key);
        await audit(req, { action: "role.permissions.reset", entity: "role", entityId: role.id }, db);
    });
    ok(res, { id: role.id, reset: true });
});

/* ---------- Per-user access overrides (grant / deny individual features) ---------- */

async function accessView(userId) {
    const user = await service.getUser(userId);
    const rolePerms = (
        await query(
            `SELECT DISTINCT p.key FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id
               JOIN permissions p ON p.id = rp.permission_id WHERE ur.user_id = $1 ORDER BY p.key`,
            [userId]
        )
    ).rows.map((r) => r.key);
    const overrides = (
        await query(
            `SELECT p.key, o.effect, o.created_at, g.full_name AS granted_by_name
               FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
               LEFT JOIN users g ON g.id = o.granted_by WHERE o.user_id = $1 ORDER BY p.key`,
            [userId]
        )
    ).rows;
    const effective = new Set(rolePerms);
    if (!user.roles.includes("super_admin")) {
        for (const o of overrides) o.effect === "grant" ? effective.add(o.key) : effective.delete(o.key);
    }
    return { user, rolePermissions: rolePerms, overrides, effective: [...effective].sort() };
}

router.get("/:id/access", requirePermission("roles.manage", "users.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await accessView(req.params.id))
);

router.put(
    "/:id/access",
    requirePermission("roles.manage"),
    validate({ params: idParam, body: z.object({ grants: z.array(z.string()).max(200), denies: z.array(z.string()).max(200) }) }),
    async (req, res) => {
        const target = await service.getUser(req.params.id);
        if (target.roles.includes("super_admin")) throw badRequest("A super administrator always has full access");
        const { grants, denies } = req.body;
        if (grants.some((g) => denies.includes(g))) throw badRequest("A permission cannot be both granted and denied");
        // Nobody may grant themselves extra access.
        if (req.params.id === req.user.id && grants.length) throw forbidden("You cannot grant extra access to yourself");
        const known = new Set((await query("SELECT key FROM permissions")).rows.map((r) => r.key));
        const unknown = [...grants, ...denies].filter((k) => !known.has(k));
        if (unknown.length) throw badRequest(`Unknown permission(s): ${unknown.join(", ")}`);

        const before = await accessView(req.params.id);
        await withTransaction(async (db) => {
            await db.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [req.params.id]);
            for (const [effect, keys] of [["grant", grants], ["deny", denies]]) {
                if (!keys.length) continue;
                await db.query(
                    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by)
                     SELECT $1, id, $2, $3 FROM permissions WHERE key = ANY($4)`,
                    [req.params.id, effect, req.user.id, keys]
                );
            }
            await audit(
                req,
                {
                    action: "user.access.update",
                    entity: "user",
                    entityId: req.params.id,
                    before: { overrides: before.overrides.map((o) => `${o.effect}:${o.key}`) },
                    after: { grants, denies },
                },
                db
            );
        });
        ok(res, await accessView(req.params.id));
    }
);

module.exports = [
    {
        key: "users",
        name: "Users & Roles",
        description: "User accounts, roles and permissions",
        isCore: true,
        sortOrder: 90,
        basePath: "/users",
        router,
        permissions: [
            { key: "users.read", description: "View user accounts" },
            { key: "users.manage", description: "Create, edit, activate and deactivate users" },
            { key: "roles.manage", description: "Configure roles and permissions" },
        ],
    },
    { key: "users", isCore: true, basePath: "/roles", router: rolesRouter, mountOnly: true },
];
