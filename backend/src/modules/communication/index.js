const express = require("express");
const { query } = require("../../db");
const { validate, z, idParam, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { forbidden, notFound, badRequest } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");

const router = express.Router();
router.use(withScope);

/* ---------- Notifications (own only) ---------- */
router.get("/notifications", async (req, res) => {
    const pg = paginate(req.query, { defaultSize: 20 });
    const unreadOnly = req.query.unread === "true";
    const { rows } = await query(
        `SELECT id, type, title, body, link, read_at, created_at FROM notifications
          WHERE user_id = $1 AND (NOT $2 OR read_at IS NULL)
          ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
        [req.user.id, unreadOnly, pg.limit, pg.offset]
    );
    const counts = await query(
        "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE read_at IS NULL) AS unread FROM notifications WHERE user_id = $1",
        [req.user.id]
    );
    ok(res, rows, { ...pageMeta(pg, unreadOnly ? counts.rows[0].unread : counts.rows[0].total), unread: counts.rows[0].unread });
});

router.get("/notifications/unread-count", async (req, res) => {
    const { rows } = await query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL", [req.user.id]);
    ok(res, { unread: rows[0].n });
});

router.post("/notifications/:id/read", validate({ params: idParam }), async (req, res) => {
    await query("UPDATE notifications SET read_at = NOW() WHERE id = $1 AND user_id = $2 AND read_at IS NULL", [req.params.id, req.user.id]);
    ok(res, { read: true });
});

router.post("/notifications/read-all", async (req, res) => {
    const { rowCount } = await query("UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL", [req.user.id]);
    ok(res, { updated: rowCount });
});

const NOTIFICATION_TYPES = ["attendance", "timetable", "assignment", "material", "announcement"];

router.get("/preferences", async (req, res) => {
    const { rows } = await query("SELECT type, enabled FROM notification_preferences WHERE user_id = $1 AND channel = 'in_app'", [req.user.id]);
    const map = Object.fromEntries(rows.map((r) => [r.type, r.enabled]));
    ok(res, NOTIFICATION_TYPES.map((t) => ({ type: t, enabled: map[t] ?? true })));
});

router.put(
    "/preferences",
    validate({ body: z.object({ preferences: z.array(z.object({ type: z.enum(NOTIFICATION_TYPES), enabled: z.boolean() })) }) }),
    async (req, res) => {
        for (const p of req.body.preferences) {
            await query(
                `INSERT INTO notification_preferences (user_id, type, channel, enabled) VALUES ($1, $2, 'in_app', $3)
                 ON CONFLICT (user_id, type, channel) DO UPDATE SET enabled = EXCLUDED.enabled`,
                [req.user.id, p.type, p.enabled]
            );
        }
        ok(res, { saved: true });
    }
);

/* ---------- Announcements ---------- */

/** SQL condition: announcements visible to the current user. */
async function visibleAnnouncementsSql(req, params) {
    const { rows } = await query(
        `SELECT array_remove(ARRAY[st.department_id, f.department_id], NULL) AS depts, st.section_id
           FROM users u LEFT JOIN students st ON st.user_id = u.id LEFT JOIN faculty f ON f.user_id = u.id WHERE u.id = $1`,
        [req.user.id]
    );
    const depts = (rows[0]?.depts || []).concat(req.scope.departmentIds).map(String);
    let sections = [...req.scope.sectionIds];
    if (rows[0]?.section_id) sections.push(rows[0].section_id);
    if (req.scope.childStudentIds.length) {
        const kids = await query("SELECT section_id, department_id FROM students WHERE id = ANY($1)", [req.scope.childStudentIds]);
        sections = sections.concat(kids.rows.map((k) => k.section_id).filter(Boolean));
        depts.push(...kids.rows.map((k) => String(k.department_id)));
    }
    params.push(req.user.roles, depts, sections.map(String), req.user.id);
    const n = params.length;
    return `(a.expires_at IS NULL OR a.expires_at > NOW()) AND (
                a.audience = 'all'
             OR (a.audience = 'role' AND a.audience_ref = ANY($${n - 3}))
             OR (a.audience = 'department' AND a.audience_ref = ANY($${n - 2}))
             OR (a.audience = 'section' AND a.audience_ref = ANY($${n - 1}))
             OR a.created_by = $${n})`;
}

router.get("/announcements", requirePermission("communication.read", "communication.announce"), async (req, res) => {
    const params = [];
    const where = req.scope.all && req.query.all === "true" ? "TRUE" : await visibleAnnouncementsSql(req, params);
    const pg = paginate(req.query, { defaultSize: 20 });
    const { rows } = await query(
        `SELECT a.*, u.full_name AS created_by_name,
                CASE a.audience
                    WHEN 'department' THEN (SELECT name FROM departments WHERE id::text = a.audience_ref)
                    WHEN 'section' THEN (SELECT c.code || '-S' || sec.semester || '-' || sec.name FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE sec.id::text = a.audience_ref)
                    ELSE a.audience_ref END AS audience_label
           FROM announcements a JOIN users u ON u.id = a.created_by
          WHERE ${where}
          ORDER BY (a.priority = 'emergency') DESC, a.created_at DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pg.limit, pg.offset]
    );
    ok(res, rows);
});

router.post(
    "/announcements",
    requirePermission("communication.announce"),
    validate({
        body: z.object({
            title: nonEmpty.max(200),
            body: nonEmpty.max(5000),
            audience: z.enum(["all", "role", "department", "section"]),
            audienceRef: z.string().max(40).optional(),
            priority: z.enum(["normal", "important", "emergency"]).optional(),
            expiresAt: z.coerce.date().optional(),
        }),
    }),
    async (req, res) => {
        const d = req.body;
        const s = req.scope;
        if (d.audience !== "all" && !d.audienceRef) throw badRequest("Choose who should receive this announcement");
        // Faculty may only address sections they teach; HOD their departments; institution-wide needs broad scope.
        if (!s.all) {
            const okSection = d.audience === "section" && s.sectionIds.includes(Number(d.audienceRef));
            const okDept = (d.audience === "department" && s.departmentIds.includes(Number(d.audienceRef))) ||
                (d.audience === "section" && s.departmentIds.length &&
                    (await query("SELECT 1 FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE sec.id = $1 AND c.department_id = ANY($2)", [Number(d.audienceRef), s.departmentIds])).rowCount);
            if (!okSection && !okDept) throw forbidden("You can only send announcements to your own classes or department");
        }
        if (d.priority === "emergency" && !s.all) throw forbidden("Only administrators can send emergency announcements");

        const { rows } = await query(
            `INSERT INTO announcements (title, body, audience, audience_ref, priority, created_by, expires_at)
             VALUES ($1, $2, $3, $4, COALESCE($5, 'normal'), $6, $7) RETURNING *`,
            [d.title, d.body, d.audience, d.audience === "all" ? null : d.audienceRef, d.priority, req.user.id, d.expiresAt || null]
        );
        await audit(req, { action: "announcement.create", entity: "announcement", entityId: rows[0].id, after: rows[0] });

        // Fan out in-app notifications.
        let recipients;
        const ref = d.audienceRef;
        if (d.audience === "all") recipients = await query("SELECT id AS user_id FROM users WHERE is_active AND deleted_at IS NULL");
        else if (d.audience === "role")
            recipients = await query("SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.key = $1", [ref]);
        else if (d.audience === "department")
            recipients = await query(
                `SELECT user_id FROM students WHERE department_id = $1 AND status = 'active'
                 UNION SELECT user_id FROM faculty WHERE department_id = $1
                 UNION SELECT sg.user_id FROM student_guardians sg JOIN students st ON st.id = sg.student_id WHERE st.department_id = $1`,
                [Number(ref)]
            );
        else
            recipients = await query(
                `SELECT user_id FROM students WHERE section_id = $1 AND status = 'active'
                 UNION SELECT sg.user_id FROM student_guardians sg JOIN students st ON st.id = sg.student_id WHERE st.section_id = $1`,
                [Number(ref)]
            );
        notifyUsers(recipients.rows.map((r) => r.user_id).filter((u) => u !== req.user.id), {
            type: "announcement",
            title: `${d.priority === "emergency" ? "🚨 " : ""}${d.title}`,
            body: d.body.slice(0, 160),
            link: "/announcements",
        });
        created(res, rows[0]);
    }
);

router.delete("/announcements/:id", requirePermission("communication.announce"), validate({ params: idParam }), async (req, res) => {
    const a = (await query("SELECT * FROM announcements WHERE id = $1", [req.params.id])).rows[0];
    if (!a) throw notFound("Announcement");
    if (a.created_by !== req.user.id && !req.scope.all) throw forbidden();
    await query("DELETE FROM announcements WHERE id = $1", [a.id]);
    await audit(req, { action: "announcement.delete", entity: "announcement", entityId: a.id, before: a });
    ok(res, { deleted: true });
});

module.exports = {
    key: "communication",
    name: "Communication",
    description: "Announcements and in-app notifications",
    sortOrder: 70,
    basePath: "/communication",
    router,
    permissions: [
        { key: "communication.read", description: "Read announcements" },
        { key: "communication.announce", description: "Publish announcements (within scope)" },
    ],
};
