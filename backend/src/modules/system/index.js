// Module management, institution settings, audit logs and health (super admin).
const express = require("express");
const { query, pool } = require("../../db");
const { validate, z } = require("../../core/validate");
const { ok, paginate, pageMeta } = require("../../core/http");
const { requirePermission } = require("../../middleware/authorize");
const { badRequest, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { invalidateModuleCache } = require("../../core/moduleRegistry");
const { getAllSettings, setSetting, DEFAULTS } = require("../../core/settings");
const pkg = require("../../../package.json");

const router = express.Router();

router.get("/modules", async (req, res) => {
    // Everyone can see which modules are enabled (needed for navigation); details only for admins.
    const admin = req.user.permissions.has("system.modules");
    const { rows } = await query(
        `SELECT key, name, description, is_core, is_installed, enabled, version, sort_order${admin ? ", settings, updated_at" : ""}
           FROM modules ${admin ? "" : "WHERE enabled AND is_installed"} ORDER BY sort_order, name`
    );
    ok(res, rows);
});

router.patch(
    "/modules/:key",
    requirePermission("system.modules"),
    validate({ params: z.object({ key: z.string() }), body: z.object({ enabled: z.boolean() }) }),
    async (req, res) => {
        const m = (await query("SELECT * FROM modules WHERE key = $1", [req.params.key])).rows[0];
        if (!m) throw notFound("Module");
        if (m.is_core) throw badRequest("Core modules cannot be disabled");
        if (!m.is_installed) throw badRequest("This module is planned but not installed yet");
        await query("UPDATE modules SET enabled = $2, updated_at = NOW() WHERE key = $1", [m.key, req.body.enabled]);
        invalidateModuleCache();
        await audit(req, { action: req.body.enabled ? "module.enable" : "module.disable", entity: "module", entityId: m.key });
        ok(res, { key: m.key, enabled: req.body.enabled });
    }
);

const SETTING_SCHEMAS = {
    "institution.name": z.string().trim().min(2).max(150),
    "attendance.threshold_percent": z.number().min(0).max(100),
    "attendance.face_distance_threshold": z.number().min(0.3).max(0.8),
    "attendance.session_minutes": z.number().int().min(1).max(180),
    "attendance.qr_rotate_seconds": z.number().int().min(5).max(300),
    "attendance.require_face": z.boolean(),
    "attendance.scan_ticket_seconds": z.number().int().min(30).max(600),
    "timetable.working_days": z.array(z.number().int().min(1).max(7)).min(1).max(7),
};

router.get("/settings", async (req, res) => {
    const all = await getAllSettings();
    // Non-admins only receive public values.
    if (!req.user.permissions.has("system.settings")) {
        return ok(res, {
            "institution.name": all["institution.name"],
            "attendance.threshold_percent": all["attendance.threshold_percent"],
            "timetable.working_days": all["timetable.working_days"],
        });
    }
    ok(res, all);
});

router.put("/settings", requirePermission("system.settings"), validate({ body: z.record(z.string(), z.unknown()) }), async (req, res) => {
    const before = await getAllSettings();
    const changes = {};
    for (const [key, value] of Object.entries(req.body)) {
        if (!(key in DEFAULTS)) throw badRequest(`Unknown setting: ${key}`);
        const parsed = SETTING_SCHEMAS[key].safeParse(value);
        if (!parsed.success) throw badRequest(`Invalid value for ${key}: ${parsed.error.issues[0].message}`);
        changes[key] = parsed.data;
    }
    for (const [k, v] of Object.entries(changes)) await setSetting(k, v);
    await audit(req, {
        action: "settings.update",
        entity: "settings",
        before: Object.fromEntries(Object.keys(changes).map((k) => [k, before[k]])),
        after: changes,
    });
    ok(res, await getAllSettings());
});

router.get("/audit-logs", requirePermission("audit.read"), async (req, res) => {
    const pg = paginate(req.query, { defaultSize: 50 });
    const params = [req.query.entity || null, req.query.action ? `%${req.query.action}%` : null, req.query.userId ? Number(req.query.userId) : null];
    const where = `($1::text IS NULL OR a.entity = $1) AND ($2::text IS NULL OR a.action ILIKE $2) AND ($3::bigint IS NULL OR a.user_id = $3)`;
    const total = (await query(`SELECT COUNT(*) AS n FROM audit_logs a WHERE ${where}`, params)).rows[0].n;
    const { rows } = await query(
        `SELECT a.*, u.full_name AS user_name, u.email AS user_email
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
          WHERE ${where} ORDER BY a.created_at DESC LIMIT $4 OFFSET $5`,
        [...params, pg.limit, pg.offset]
    );
    ok(res, rows, pageMeta(pg, total));
});

router.get("/health", requirePermission("system.modules"), async (req, res) => {
    const t = Date.now();
    await query("SELECT 1");
    const counts = await query(
        `SELECT (SELECT COUNT(*) FROM users WHERE is_active) AS active_users,
                (SELECT COUNT(*) FROM refresh_tokens WHERE revoked_at IS NULL AND expires_at > NOW()) AS active_sessions,
                (SELECT COUNT(*) FROM login_history WHERE NOT success AND created_at > NOW() - INTERVAL '24 hours') AS failed_logins_24h,
                (SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1) AS schema_version`
    );
    ok(res, {
        status: "ok",
        version: pkg.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
        dbLatencyMs: Date.now() - t,
        dbPool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
        ...counts.rows[0],
    });
});

module.exports = {
    key: "system",
    name: "Settings",
    description: "Modules, institution settings, audit logs and system health",
    isCore: true,
    sortOrder: 99,
    basePath: "/system",
    router,
    permissions: [
        { key: "system.modules", description: "Enable/disable modules, view system health" },
        { key: "system.settings", description: "Change institution and attendance settings" },
        { key: "audit.read", description: "View audit logs" },
    ],
};
