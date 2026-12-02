// Events & college credits: event lifecycle, registration with waitlist, QR check-in
// (personal pass scanned by the coordinator, or a rotating event QR scanned by the student),
// immutable credit ledger, transcripts, leaderboard, participation certificates and reports.
const express = require("express");
const QRCode = require("qrcode");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { badRequest, forbidden, notFound, conflict } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { canAccessStudent } = require("../../core/rbac");
const { issuePass, verifyPass } = require("../../core/pass");
const { toCsv } = require("../../core/csv");
const svc = require("./events.service");

const router = express.Router();
router.use(withScope);

const READ = ["events.read", "events.participate", "events.manage"];
const has = (req, perm) => req.user.permissions.has(perm);
const zBool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const credits = z.coerce.number().min(0).max(100).multipleOf(0.25);

const EVENT_SELECT = `
    SELECT e.id, e.title, e.description, e.category, e.organizer, e.department_id, e.coordinator_user_id, e.venue,
           e.start_at, e.end_at, e.registration_deadline, e.capacity, e.audience, e.audience_department_id, e.audience_course_id,
           e.participation_credits, e.winner_credits_1, e.winner_credits_2, e.winner_credits_3, e.status, e.created_by,
           e.completed_at, e.cancelled_reason, e.created_at,
           cu.full_name AS coordinator_name, d.code AS department_code, ad.code AS audience_department_code, ac.code AS audience_course_code,
           (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id = e.id AND r.status = 'registered') AS registered_count,
           (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlist_count,
           (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id = e.id AND r.attended_at IS NOT NULL) AS attended_count
      FROM events e
      LEFT JOIN users cu ON cu.id = e.coordinator_user_id
      LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN departments ad ON ad.id = e.audience_department_id
      LEFT JOIN courses ac ON ac.id = e.audience_course_id`;

/** Coordinator, creator, HOD of the organising department, or admin-level scope. */
const canManage = (req, e) =>
    has(req, "events.manage") &&
    (req.scope.all || e.created_by === req.user.id || e.coordinator_user_id === req.user.id || (e.department_id && req.scope.departmentIds.includes(e.department_id)));

async function studentRow(studentId, db) {
    const run = db ? db.query.bind(db) : query;
    return (await run("SELECT st.id, st.user_id, st.department_id, st.course_id, st.student_code, st.status, u.full_name FROM students st JOIN users u ON u.id = st.user_id WHERE st.id = $1", [studentId])).rows[0];
}

const eligible = (e, st) =>
    e.audience === "all" || (e.audience === "department" && st.department_id === e.audience_department_id) || (e.audience === "course" && st.course_id === e.audience_course_id);

async function loadEvent(req, eventId, db) {
    const run = db ? db.query.bind(db) : query;
    const e = (await run(`${EVENT_SELECT} WHERE e.id = $1`, [eventId])).rows[0];
    if (!e) throw notFound("Event");
    if (e.status === "draft" && !canManage(req, e)) throw notFound("Event");
    return e;
}

async function lockEvent(db, eventId) {
    const e = (await db.query("SELECT * FROM events WHERE id = $1 FOR UPDATE", [eventId])).rows[0];
    if (!e) throw notFound("Event");
    return e;
}

/** User ids of active students in an event's audience. */
async function audienceUserIds(e) {
    const { rows } = await query(
        `SELECT user_id FROM students WHERE status = 'active'
            AND ($1 = 'all' OR ($1 = 'department' AND department_id = $2) OR ($1 = 'course' AND course_id = $3))`,
        [e.audience, e.audience_department_id, e.audience_course_id]
    );
    return rows.map((r) => r.user_id);
}

async function registeredUserIds(eventId, statuses = ["registered"]) {
    const { rows } = await query(
        "SELECT st.user_id FROM event_registrations r JOIN students st ON st.id = r.student_id WHERE r.event_id = $1 AND r.status = ANY($2)",
        [eventId, statuses]
    );
    return rows.map((r) => r.user_id);
}

const fmt = (d) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/* ======================= Static routes (before /:id) ======================= */

router.get("/meta", requirePermission("events.manage", "events.reports", "events.credits_manage"), async (req, res) => {
    const [departments, courses, coordinators] = await Promise.all([
        query("SELECT id, code, name FROM departments WHERE deleted_at IS NULL ORDER BY code"),
        query("SELECT id, code, name, department_id FROM courses ORDER BY code"),
        query(
            `SELECT DISTINCT u.id, u.full_name, u.email FROM users u
               JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
              WHERE r.key IN ('faculty', 'hod', 'admin', 'principal') AND u.is_active AND u.deleted_at IS NULL ORDER BY u.full_name`
        ),
    ]);
    ok(res, { categories: svc.CATEGORIES, departments: departments.rows, courses: courses.rows, coordinators: coordinators.rows, requiredCredits: await svc.requiredCredits() });
});

router.get("/departments", requirePermission(...READ, "events.reports"), async (req, res) => {
    ok(res, (await query("SELECT id, code, name FROM departments WHERE deleted_at IS NULL ORDER BY code")).rows);
});

/** Students the current user acts for (self, or a parent's linked children). */
router.get("/my-students", requirePermission(...READ), async (req, res) => {
    const ids = [req.scope.studentId, ...req.scope.childStudentIds].filter(Boolean);
    const { rows } = await query(
        "SELECT st.id, st.student_code, u.full_name FROM students st JOIN users u ON u.id = st.user_id WHERE st.id = ANY($1) ORDER BY u.full_name",
        [ids.length ? ids : [0]]
    );
    ok(res, rows);
});

// Personal pass QR (shown by the student to the coordinator at the venue).
router.get("/my-pass", requirePermission("events.participate"), async (req, res) => {
    if (!req.scope.studentId) throw forbidden("Only students have an event pass");
    const pass = issuePass(req.user.id);
    const image = await QRCode.toDataURL(pass.token, { width: 320, margin: 1, errorCorrectionLevel: "M" });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { ...pass, image });
});

// Entry desk: events running today (or starting tomorrow) to check students into.
router.get("/checkin/today", requirePermission("events.checkin", "events.manage"), async (req, res) => {
    const { rows } = await query(
        `SELECT e.id, e.title, e.venue, e.start_at, e.end_at, e.category, e.created_by, e.coordinator_user_id, e.department_id,
                (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id = e.id AND r.status = 'registered') AS registered,
                (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id = e.id AND r.attended_at IS NOT NULL) AS checked_in
           FROM events e
          WHERE e.status = 'published'
            AND (e.start_at AT TIME ZONE 'Asia/Kolkata')::date <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date + 1
            AND e.end_at >= NOW() - INTERVAL '12 hours'
          ORDER BY e.start_at`
    );
    // Organisers see only their own events unless they hold the entry-desk permission.
    const visible = has(req, "events.checkin") ? rows : rows.filter((e) => canManage(req, e));
    ok(res, visible.map(({ created_by, coordinator_user_id, department_id, ...e }) => e)); // eslint-disable-line no-unused-vars
});

// Student scans the rotating event QR.
router.post("/self-checkin", requirePermission("events.participate"), validate({ body: z.object({ qr: z.string().trim().min(10).max(200) }) }), async (req, res) => {
    const studentId = req.scope.studentId;
    if (!studentId) throw forbidden("Only students can check in");
    const parsed = svc.parseEventQr(req.body.qr);
    if (!parsed) throw badRequest("This is not an event check-in QR");
    const result = await withTransaction(async (db) => {
        const e = await lockEvent(db, parsed.eventId);
        if (!svc.verifyEventQr(e, parsed)) throw badRequest("QR code expired or invalid. Scan the current code.");
        if (e.status !== "published") throw badRequest("Check-in is not open for this event");
        return checkIn(req, db, e, studentId, "self_qr");
    });
    ok(res, result);
});

/* ---------- Credits ---------- */

async function resolveTranscriptStudent(req, { studentId, studentCode }) {
    if (studentCode) {
        const r = (await query("SELECT id FROM students WHERE UPPER(student_code) = UPPER($1)", [studentCode])).rows[0];
        if (!r) throw notFound("Student");
        studentId = r.id;
    }
    const s = req.scope;
    if (!studentId) studentId = s.studentId || s.childStudentIds[0];
    if (!studentId) throw badRequest("Choose a student");
    const own = studentId === s.studentId || s.childStudentIds.includes(studentId);
    if (!own) {
        const staff = has(req, "events.credits_manage") || has(req, "events.reports") || has(req, "events.manage");
        if (!staff || !(await canAccessStudent(s, studentId))) throw forbidden("You cannot view this student's credits");
    }
    return studentId;
}

router.get(
    "/credits/transcript",
    requirePermission(...READ, "events.reports", "events.credits_manage"),
    validate({ query: z.object({ studentId: id.optional(), studentCode: z.string().trim().max(40).optional() }) }),
    async (req, res) => {
        const studentId = await resolveTranscriptStudent(req, req.validQuery);
        const student = (
            await query(
                `SELECT st.id, st.student_code, u.full_name, c.name AS course_name, d.name AS department_name,
                        CASE WHEN sec.id IS NULL THEN NULL ELSE c.code || '-S' || sec.semester || '-' || sec.name END AS section_label
                   FROM students st JOIN users u ON u.id = st.user_id JOIN courses c ON c.id = st.course_id
                   JOIN departments d ON d.id = st.department_id LEFT JOIN sections sec ON sec.id = st.section_id
                  WHERE st.id = $1`,
                [studentId]
            )
        ).rows[0];
        if (!student) throw notFound("Student");
        const entries = (
            await query(
                `SELECT l.id, l.created_at, l.source, l.category, l.credits, l.reason, l.event_id, l.reverses_id,
                        e.title AS event_title, e.start_at AS event_date, u.full_name AS awarded_by_name,
                        EXISTS (SELECT 1 FROM credit_ledger x WHERE x.reverses_id = l.id) AS reversed
                   FROM credit_ledger l LEFT JOIN events e ON e.id = l.event_id LEFT JOIN users u ON u.id = l.awarded_by
                  WHERE l.student_id = $1 ORDER BY l.created_at, l.id`,
                [studentId]
            )
        ).rows;
        const byCategory = {};
        let total = 0;
        for (const e of entries) {
            byCategory[e.category] = (byCategory[e.category] || 0) + Number(e.credits);
            total += Number(e.credits);
        }
        const required = await svc.requiredCredits();
        total = Math.round(total * 100) / 100;
        ok(res, {
            student,
            total,
            required,
            progressPercent: Math.min(100, Math.round((total / required) * 1000) / 10),
            byCategory: Object.entries(byCategory)
                .map(([category, c]) => ({ category, credits: Math.round(c * 100) / 100 }))
                .filter((c) => c.credits !== 0)
                .sort((a, b) => b.credits - a.credits),
            entries,
            canManage: has(req, "events.credits_manage"),
            generatedAt: new Date().toISOString(),
        });
    }
);

router.post(
    "/credits",
    requirePermission("events.credits_manage"),
    validate({
        body: z.object({
            studentId: id.optional(),
            studentCode: z.string().trim().max(40).optional(),
            credits: z.coerce.number().positive().max(50).multipleOf(0.25),
            category: z.enum(svc.CATEGORIES),
            reason: z.string().trim().min(5).max(500),
        }),
    }),
    async (req, res) => {
        const d = req.body;
        const studentId = await resolveTranscriptStudent(req, d);
        if (studentId === req.scope.studentId) throw forbidden("You cannot award credits to yourself");
        const { rows } = await query(
            `INSERT INTO credit_ledger (student_id, source, category, credits, reason, awarded_by) VALUES ($1, 'manual', $2, $3, $4, $5) RETURNING *`,
            [studentId, d.category, d.credits, d.reason, req.user.id]
        );
        await audit(req, { action: "events.credits.manual_award", entity: "credit_ledger", entityId: rows[0].id, after: rows[0] });
        const st = await studentRow(studentId);
        notifyUsers([st.user_id], { type: "credits", title: `${d.credits} college credit(s) awarded`, body: d.reason, link: "/events/credits" });
        created(res, rows[0]);
    }
);

router.post(
    "/credits/:id/revoke",
    requirePermission("events.credits_manage"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(5).max(500) }) }),
    async (req, res) => {
        const row = await withTransaction(async (db) => {
            const orig = (await db.query("SELECT * FROM credit_ledger WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
            if (!orig) throw notFound("Credit entry");
            if (orig.source === "reversal") throw badRequest("A reversal entry cannot be reversed");
            if (!(await canAccessStudent(req.scope, orig.student_id))) throw forbidden();
            const exists = await db.query("SELECT 1 FROM credit_ledger WHERE reverses_id = $1", [orig.id]);
            if (exists.rowCount) throw conflict("This entry has already been reversed");
            const { rows } = await db.query(
                `INSERT INTO credit_ledger (student_id, event_id, source, category, credits, reason, awarded_by, reverses_id)
                 VALUES ($1, $2, 'reversal', $3, $4, $5, $6, $7) RETURNING *`,
                [orig.student_id, orig.event_id, orig.category, -Number(orig.credits), `Reversal: ${req.body.reason}`, req.user.id, orig.id]
            );
            await audit(req, { action: "events.credits.revoke", entity: "credit_ledger", entityId: orig.id, before: orig, after: rows[0] }, db);
            return rows[0];
        });
        const st = await studentRow(row.student_id);
        notifyUsers([st.user_id], { type: "credits", title: `${Math.abs(row.credits)} college credit(s) revoked`, body: req.body.reason, link: "/events/credits" });
        created(res, row);
    }
);

router.get(
    "/leaderboard",
    requirePermission(...READ, "events.reports"),
    validate({ query: z.object({ departmentId: id.optional(), limit: z.coerce.number().int().min(1).max(100).optional() }) }),
    async (req, res) => {
        const { departmentId, limit = 20 } = req.validQuery;
        const { rows } = await query(
            `SELECT RANK() OVER (ORDER BY SUM(l.credits) DESC) AS rank, u.full_name,
                    CASE WHEN sec.id IS NULL THEN c.code ELSE c.code || '-S' || sec.semester || '-' || sec.name END AS section_label,
                    SUM(l.credits) AS credits, (st.id = $3) AS is_me
               FROM credit_ledger l
               JOIN students st ON st.id = l.student_id
               JOIN users u ON u.id = st.user_id
               JOIN courses c ON c.id = st.course_id
               LEFT JOIN sections sec ON sec.id = st.section_id
              WHERE ($1::bigint IS NULL OR st.department_id = $1)
              GROUP BY st.id, u.full_name, c.code, sec.id, sec.semester, sec.name
             HAVING SUM(l.credits) > 0
              ORDER BY credits DESC, u.full_name LIMIT $2`,
            [departmentId || null, limit, req.scope.studentId || 0]
        );
        ok(res, rows);
    }
);

/* ---------- Reports ---------- */

const reportQuery = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    departmentId: id.optional(),
    format: z.enum(["json", "csv"]).optional(),
});

function sendCsv(res, name, rows, cols) {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(toCsv(rows, cols));
}

router.get("/reports/participation", requirePermission("events.reports"), validate({ query: reportQuery }), async (req, res) => {
    const q = req.validQuery;
    const { rows } = await query(
        `SELECT e.id, e.title, e.category, e.organizer, e.start_at, e.status, e.capacity,
                COUNT(r.id) FILTER (WHERE r.status = 'registered') AS registered,
                COUNT(r.id) FILTER (WHERE r.status = 'waitlisted') AS waitlisted,
                COUNT(r.id) FILTER (WHERE r.attended_at IS NOT NULL) AS attended,
                COALESCE((SELECT SUM(l.credits) FROM credit_ledger l WHERE l.event_id = e.id), 0) AS credits_awarded
           FROM events e LEFT JOIN event_registrations r ON r.event_id = e.id
          WHERE e.status <> 'draft'
            AND ($1::date IS NULL OR e.start_at >= $1::date) AND ($2::date IS NULL OR e.start_at < $2::date + 1)
            AND ($3::bigint IS NULL OR e.department_id = $3)
          GROUP BY e.id ORDER BY e.start_at DESC`,
        [q.from || null, q.to || null, q.departmentId || null]
    );
    for (const r of rows) r.attendance_percent = r.registered ? Math.round((r.attended / r.registered) * 1000) / 10 : null;
    if (q.format === "csv")
        return sendCsv(res, "event-participation.csv", rows.map((r) => ({ ...r, start_at: new Date(r.start_at).toISOString().slice(0, 16).replace("T", " ") })), [
            { key: "title", label: "Event" },
            { key: "category", label: "Category" },
            { key: "organizer", label: "Organizer" },
            { key: "start_at", label: "Start" },
            { key: "status", label: "Status" },
            { key: "capacity", label: "Capacity" },
            { key: "registered", label: "Registered" },
            { key: "waitlisted", label: "Waitlisted" },
            { key: "attended", label: "Attended" },
            { key: "attendance_percent", label: "Attendance %" },
            { key: "credits_awarded", label: "Credits awarded" },
        ]);
    const totals = rows.reduce(
        (t, r) => ({ events: t.events + 1, registered: t.registered + r.registered, attended: t.attended + r.attended, credits: t.credits + Number(r.credits_awarded) }),
        { events: 0, registered: 0, attended: 0, credits: 0 }
    );
    const byCategory = {};
    for (const r of rows) {
        byCategory[r.category] = byCategory[r.category] || { category: r.category, events: 0, attended: 0 };
        byCategory[r.category].events++;
        byCategory[r.category].attended += r.attended;
    }
    ok(res, { events: rows, totals, byCategory: Object.values(byCategory) });
});

router.get("/reports/credits-by-department", requirePermission("events.reports"), validate({ query: reportQuery }), async (req, res) => {
    const q = req.validQuery;
    const required = await svc.requiredCredits();
    const { rows } = await query(
        `WITH per_student AS (
             SELECT st.id, st.department_id, COALESCE(SUM(l.credits), 0) AS total
               FROM students st LEFT JOIN credit_ledger l ON l.student_id = st.id
                    AND ($1::date IS NULL OR l.created_at >= $1::date) AND ($2::date IS NULL OR l.created_at < $2::date + 1)
              WHERE st.status = 'active' GROUP BY st.id)
         SELECT d.id AS department_id, d.code, d.name, COUNT(ps.id) AS students,
                COUNT(ps.id) FILTER (WHERE ps.total > 0) AS students_with_credits,
                COALESCE(SUM(ps.total), 0) AS total_credits,
                ROUND(COALESCE(AVG(ps.total), 0), 2) AS avg_credits,
                COUNT(ps.id) FILTER (WHERE ps.total >= $3) AS met_requirement
           FROM departments d LEFT JOIN per_student ps ON ps.department_id = d.id
          WHERE d.deleted_at IS NULL AND ($4::bigint IS NULL OR d.id = $4)
          GROUP BY d.id ORDER BY d.code`,
        [q.from || null, q.to || null, required, q.departmentId || null]
    );
    if (q.format === "csv")
        return sendCsv(res, "credits-by-department.csv", rows, [
            { key: "code", label: "Department" },
            { key: "name", label: "Name" },
            { key: "students", label: "Active students" },
            { key: "students_with_credits", label: "Students with credits" },
            { key: "total_credits", label: "Total credits" },
            { key: "avg_credits", label: "Average credits" },
            { key: "met_requirement", label: `Met ${required}-credit requirement` },
        ]);
    ok(res, { departments: rows, required });
});

/* ======================= Events ======================= */

router.get(
    "/",
    requirePermission(...READ),
    validate({
        query: z.object({
            view: z.enum(["browse", "mine", "manage"]).optional(),
            status: z.enum(["draft", "published", "completed", "cancelled", "upcoming", "past"]).optional(),
            category: z.enum(svc.CATEGORIES).optional(),
            search: z.string().max(100).optional(),
            studentId: id.optional(),
            page: z.coerce.number().optional(),
            pageSize: z.coerce.number().optional(),
        }),
    }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q, { defaultSize: 30 });
        const s = req.scope;
        // The student whose registration status is shown (student self, or a parent's child).
        let me = s.studentId || s.childStudentIds[0] || null;
        if (q.studentId && s.childStudentIds.includes(q.studentId)) me = q.studentId;
        const params = [me || 0];
        const where = [];
        const view = q.view || "browse";
        if (view === "manage") {
            if (!has(req, "events.manage")) throw forbidden();
            if (!s.all) {
                params.push(req.user.id, s.departmentIds);
                where.push(`(e.created_by = $${params.length - 1} OR e.coordinator_user_id = $${params.length - 1} OR e.department_id = ANY($${params.length}))`);
            }
        } else {
            where.push("e.status <> 'draft'");
            if (view === "mine") where.push("my.status IN ('registered', 'waitlisted')");
            else if (me) {
                // Students/parents see events open to them (plus ones they are registered for).
                where.push(`(my.id IS NOT NULL OR e.audience = 'all'
                    OR (e.audience = 'department' AND e.audience_department_id = (SELECT department_id FROM students WHERE id = $1))
                    OR (e.audience = 'course' AND e.audience_course_id = (SELECT course_id FROM students WHERE id = $1)))`);
            }
        }
        if (q.status === "upcoming") where.push("e.end_at >= NOW() AND e.status = 'published'");
        else if (q.status === "past") where.push("(e.end_at < NOW() OR e.status IN ('completed', 'cancelled'))");
        else if (q.status) {
            params.push(q.status);
            where.push(`e.status = $${params.length}`);
        }
        if (q.category) {
            params.push(q.category);
            where.push(`e.category = $${params.length}`);
        }
        if (q.search) {
            params.push(`%${q.search}%`);
            where.push(`(e.title ILIKE $${params.length} OR e.organizer ILIKE $${params.length} OR e.venue ILIKE $${params.length})`);
        }
        params.push(pg.limit, pg.offset);
        const { rows } = await query(
            `SELECT x.*, COUNT(*) OVER() AS total_count FROM (
                 SELECT ev.*, my.status AS my_status, my.attended_at AS my_attended_at, my.position AS my_position
                   FROM (${EVENT_SELECT}) ev
                   JOIN events e ON e.id = ev.id
                   LEFT JOIN event_registrations my ON my.event_id = e.id AND my.student_id = $1 AND my.status <> 'cancelled'
                  ${where.length ? `WHERE ${where.join(" AND ")}` : ""}) x
              ORDER BY (x.status = 'published' AND x.end_at >= NOW()) DESC,
                       CASE WHEN x.end_at >= NOW() THEN x.start_at END ASC, x.start_at DESC
              LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = rows[0]?.total_count || 0;
        ok(res, rows.map(({ total_count, ...r }) => ({ ...r, can_manage: canManage(req, r) })), pageMeta(pg, total));
    }
);

const eventBody = z
    .object({
        title: nonEmpty.max(200),
        description: z.string().max(5000).optional().nullable(),
        category: z.enum(svc.CATEGORIES),
        organizer: nonEmpty.max(200),
        departmentId: id.optional().nullable(),
        coordinatorUserId: id.optional().nullable(),
        venue: z.string().max(200).optional().nullable(),
        startAt: z.coerce.date(),
        endAt: z.coerce.date(),
        registrationDeadline: z.coerce.date().optional().nullable(),
        capacity: z.coerce.number().int().positive().max(100000).optional().nullable(),
        audience: z.enum(["all", "department", "course"]).default("all"),
        audienceDepartmentId: id.optional().nullable(),
        audienceCourseId: id.optional().nullable(),
        participationCredits: credits.default(0),
        winnerCredits1: credits.default(0),
        winnerCredits2: credits.default(0),
        winnerCredits3: credits.default(0),
        publish: zBool.optional(),
    })
    .refine((d) => d.endAt > d.startAt, { message: "End must be after start", path: ["endAt"] })
    .refine((d) => !d.registrationDeadline || d.registrationDeadline <= d.endAt, { message: "Registration must close before the event ends", path: ["registrationDeadline"] })
    .refine((d) => d.audience !== "department" || d.audienceDepartmentId, { message: "Choose the department", path: ["audienceDepartmentId"] })
    .refine((d) => d.audience !== "course" || d.audienceCourseId, { message: "Choose the course", path: ["audienceCourseId"] });

function eventValues(d) {
    return [
        d.title, d.description || null, d.category, d.organizer, d.departmentId || null, d.coordinatorUserId || null, d.venue || null,
        d.startAt, d.endAt, d.registrationDeadline || d.endAt /* default: registration open until the event ends */, d.capacity || null, d.audience,
        d.audience === "department" ? d.audienceDepartmentId : null, d.audience === "course" ? d.audienceCourseId : null,
        d.participationCredits, d.winnerCredits1, d.winnerCredits2, d.winnerCredits3,
    ];
}

async function announce(e) {
    notifyUsers(await audienceUserIds(e), {
        type: "event",
        title: `New event: ${e.title}`,
        body: `${fmt(e.start_at)}${e.venue ? ` · ${e.venue}` : ""}${Number(e.participation_credits) ? ` · ${Number(e.participation_credits)} credit(s)` : ""}`,
        link: `/events/${e.id}`,
    });
}

/** Faculty may organise for their own department only; HOD for theirs; admin any. */
async function assertOrganiserDepartment(req, departmentId) {
    if (!departmentId || req.scope.all || req.scope.departmentIds.includes(departmentId)) return;
    const fac = (await query("SELECT department_id FROM faculty WHERE user_id = $1", [req.user.id])).rows[0];
    if (fac?.department_id !== departmentId) throw forbidden("You can organise events only for your own department");
}

router.post("/", requirePermission("events.manage"), validate({ body: eventBody }), async (req, res) => {
    const d = req.body;
    await assertOrganiserDepartment(req, d.departmentId);
    const { rows } = await query(
        `INSERT INTO events (title, description, category, organizer, department_id, coordinator_user_id, venue, start_at, end_at,
                             registration_deadline, capacity, audience, audience_department_id, audience_course_id,
                             participation_credits, winner_credits_1, winner_credits_2, winner_credits_3, status, qr_secret, created_by)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6::bigint,$21::bigint),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
        [...eventValues(d), d.publish ? "published" : "draft", svc.newQrSecret(), req.user.id]
    );
    const e = rows[0];
    await audit(req, { action: "events.create", entity: "event", entityId: e.id, after: { ...e, qr_secret: undefined } });
    if (e.status === "published") announce(e);
    created(res, { ...e, qr_secret: undefined });
});

router.get("/:id", requirePermission(...READ), validate({ params: idParam }), async (req, res) => {
    const e = await loadEvent(req, req.params.id);
    const s = req.scope;
    const me = s.studentId || s.childStudentIds[0] || null;
    let my = null;
    if (me) {
        my = (await query("SELECT status, queued_at, attended_at, checkin_method, position FROM event_registrations WHERE event_id = $1 AND student_id = $2", [e.id, me])).rows[0] || null;
        if (my?.status === "waitlisted") {
            my.waitlist_position = (
                await query("SELECT COUNT(*)::int AS n FROM event_registrations WHERE event_id = $1 AND status = 'waitlisted' AND (queued_at, id) <= (SELECT queued_at, id FROM event_registrations WHERE event_id = $1 AND student_id = $2)", [e.id, me])
            ).rows[0].n;
        }
        const cert = (await query("SELECT id FROM certificates WHERE event_id = $1 AND student_id = $2", [e.id, me])).rows[0];
        if (my) my.certificate_id = cert?.id || null;
        const st = await studentRow(me);
        e.eligible = st ? eligible(e, st) : false;
    }
    const credited = me ? (await query("SELECT COALESCE(SUM(credits), 0) AS c FROM credit_ledger WHERE event_id = $1 AND student_id = $2", [e.id, me])).rows[0].c : null;
    const now = new Date();
    ok(res, {
        ...e,
        my,
        my_credits: credited,
        can_manage: canManage(req, e),
        registration_open: e.status === "published" && now <= new Date(e.registration_deadline),
        is_student: !!s.studentId,
    });
});

router.put("/:id", requirePermission("events.manage"), validate({ params: idParam, body: eventBody }), async (req, res) => {
    const d = req.body;
    await assertOrganiserDepartment(req, d.departmentId);
    const { before, after, promoted } = await withTransaction(async (db) => {
        const before = await lockEvent(db, req.params.id);
        if (!canManage(req, before)) throw forbidden("You cannot edit this event");
        if (!["draft", "published"].includes(before.status)) throw badRequest(`A ${before.status} event cannot be edited`);
        const { rows } = await db.query(
            `UPDATE events SET title=$1, description=$2, category=$3, organizer=$4, department_id=$5, coordinator_user_id=COALESCE($6::bigint, coordinator_user_id),
                    venue=$7, start_at=$8, end_at=$9, registration_deadline=$10, capacity=$11, audience=$12, audience_department_id=$13,
                    audience_course_id=$14, participation_credits=$15, winner_credits_1=$16, winner_credits_2=$17, winner_credits_3=$18,
                    updated_at = NOW()
              WHERE id = $19 RETURNING *`,
            [...eventValues(d), before.id]
        );
        const promoted = await svc.promoteWaitlist(db, rows[0]);
        await audit(req, { action: "events.update", entity: "event", entityId: before.id, before: { ...before, qr_secret: undefined }, after: { ...rows[0], qr_secret: undefined } }, db);
        return { before, after: rows[0], promoted };
    });
    notifyPromoted(after, promoted);
    if (before.status === "published" && (+before.start_at !== +after.start_at || before.venue !== after.venue)) {
        notifyUsers(await registeredUserIds(after.id, ["registered", "waitlisted"]), { type: "event", title: `Event updated: ${after.title}`, body: `${fmt(after.start_at)}${after.venue ? ` · ${after.venue}` : ""}`, link: `/events/${after.id}` });
    }
    ok(res, { ...after, qr_secret: undefined });
});

function notifyPromoted(e, promoted) {
    if (!promoted.length) return;
    notifyUsers(promoted.map((p) => p.user_id), { type: "event", title: `You're in: ${e.title}`, body: "A seat opened up and you have been moved from the waitlist to registered.", link: `/events/${e.id}` });
}

router.post("/:id/publish", requirePermission("events.manage"), validate({ params: idParam }), async (req, res) => {
    const e = await withTransaction(async (db) => {
        const e = await lockEvent(db, req.params.id);
        if (!canManage(req, e)) throw forbidden();
        if (e.status !== "draft") throw badRequest("Only draft events can be published");
        if (new Date(e.end_at) < new Date()) throw badRequest("This event has already ended");
        const { rows } = await db.query("UPDATE events SET status = 'published', updated_at = NOW() WHERE id = $1 RETURNING *", [e.id]);
        await audit(req, { action: "events.publish", entity: "event", entityId: e.id, before: { status: "draft" }, after: { status: "published" } }, db);
        return rows[0];
    });
    announce(e);
    ok(res, { id: e.id, status: e.status });
});

router.post("/:id/cancel", requirePermission("events.manage"), validate({ params: idParam, body: z.object({ reason: z.string().trim().min(3).max(500) }) }), async (req, res) => {
    const e = await withTransaction(async (db) => {
        const e = await lockEvent(db, req.params.id);
        if (!canManage(req, e)) throw forbidden();
        if (!["draft", "published"].includes(e.status)) throw badRequest(`A ${e.status} event cannot be cancelled`);
        const { rows } = await db.query("UPDATE events SET status = 'cancelled', cancelled_reason = $2, updated_at = NOW() WHERE id = $1 RETURNING *", [e.id, req.body.reason]);
        await audit(req, { action: "events.cancel", entity: "event", entityId: e.id, before: { status: e.status }, after: { status: "cancelled", reason: req.body.reason } }, db);
        return rows[0];
    });
    notifyUsers(await registeredUserIds(e.id, ["registered", "waitlisted"]), { type: "event", title: `Event cancelled: ${e.title}`, body: req.body.reason, link: `/events/${e.id}` });
    ok(res, { id: e.id, status: e.status });
});

router.post("/:id/remind", requirePermission("events.manage"), validate({ params: idParam, body: z.object({ message: z.string().trim().max(300).optional() }) }), async (req, res) => {
    const e = await loadEvent(req, req.params.id);
    if (!canManage(req, e)) throw forbidden();
    if (e.status !== "published") throw badRequest("Reminders can be sent only for published events");
    const ids = await registeredUserIds(e.id);
    const sent = await notifyUsers(ids, { type: "event", title: `Reminder: ${e.title}`, body: req.body.message || `${fmt(e.start_at)}${e.venue ? ` · ${e.venue}` : ""}`, link: `/events/${e.id}` });
    ok(res, { recipients: ids.length, sent });
});

/* ---------- Registration ---------- */

router.post("/:id/register", requirePermission("events.participate"), validate({ params: idParam }), async (req, res) => {
    const studentId = req.scope.studentId;
    if (!studentId) throw forbidden("Only students can register for events");
    const result = await withTransaction(async (db) => {
        const e = await lockEvent(db, req.params.id);
        if (e.status === "draft") throw notFound("Event");
        if (e.status !== "published") throw badRequest("Registration is not open for this event");
        if (new Date() > new Date(e.registration_deadline)) throw badRequest("The registration deadline has passed");
        const st = await studentRow(studentId, db);
        if (st.status !== "active") throw forbidden("Only active students can register");
        if (!eligible(e, st)) throw forbidden("This event is not open to your department or course");
        const existing = (await db.query("SELECT * FROM event_registrations WHERE event_id = $1 AND student_id = $2 FOR UPDATE", [e.id, studentId])).rows[0];
        if (existing && existing.status !== "cancelled") throw conflict(existing.status === "waitlisted" ? "You are already on the waitlist" : "You are already registered");
        const taken = (await db.query("SELECT COUNT(*)::int AS n FROM event_registrations WHERE event_id = $1 AND status = 'registered'", [e.id])).rows[0].n;
        const status = e.capacity != null && taken >= e.capacity ? "waitlisted" : "registered";
        const { rows } = existing
            ? await db.query(
                  `UPDATE event_registrations SET status = $2, queued_at = NOW(), attended_at = NULL, checkin_method = NULL, checked_in_by = NULL,
                          position = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
                  [existing.id, status]
              )
            : await db.query("INSERT INTO event_registrations (event_id, student_id, status) VALUES ($1, $2, $3) RETURNING *", [e.id, studentId, status]);
        return { e, reg: rows[0], userId: st.user_id };
    });
    const { e, reg, userId } = result;
    notifyUsers([userId], {
        type: "event",
        title: reg.status === "registered" ? `Registration confirmed: ${e.title}` : `Waitlisted: ${e.title}`,
        body: reg.status === "registered" ? `${fmt(e.start_at)}${e.venue ? ` · ${e.venue}` : ""}` : "The event is full. You will be registered automatically if a seat opens.",
        link: `/events/${e.id}`,
    });
    created(res, { id: reg.id, status: reg.status });
});

router.delete("/:id/register", requirePermission("events.participate"), validate({ params: idParam }), async (req, res) => {
    const studentId = req.scope.studentId;
    if (!studentId) throw forbidden("Only students can unregister");
    const { e, promoted } = await withTransaction(async (db) => {
        const e = await lockEvent(db, req.params.id);
        const reg = (await db.query("SELECT * FROM event_registrations WHERE event_id = $1 AND student_id = $2 FOR UPDATE", [e.id, studentId])).rows[0];
        if (!reg || reg.status === "cancelled") throw badRequest("You are not registered for this event");
        if (reg.attended_at) throw badRequest("You have already attended this event");
        if (e.status !== "published") throw badRequest("Registrations can no longer be changed");
        if (new Date() > new Date(e.registration_deadline)) throw badRequest("The registration deadline has passed");
        await db.query("UPDATE event_registrations SET status = 'cancelled', updated_at = NOW() WHERE id = $1", [reg.id]);
        const promoted = reg.status === "registered" ? await svc.promoteWaitlist(db, e) : [];
        return { e, promoted };
    });
    notifyPromoted(e, promoted);
    ok(res, { status: "cancelled", promoted: promoted.length });
});

router.get("/:id/registrations", requirePermission("events.manage"), validate({ params: idParam }), async (req, res) => {
    const e = await loadEvent(req, req.params.id);
    if (!canManage(req, e)) throw forbidden();
    const { rows } = await query(
        `SELECT r.id, r.student_id, r.status, r.queued_at, r.attended_at, r.checkin_method, r.position, r.created_at,
                st.student_code, u.full_name, cu.full_name AS checked_in_by_name,
                CASE WHEN sec.id IS NULL THEN c.code ELSE c.code || '-S' || sec.semester || '-' || sec.name END AS section_label,
                COALESCE((SELECT SUM(l.credits) FROM credit_ledger l WHERE l.event_id = r.event_id AND l.student_id = r.student_id), 0) AS credits
           FROM event_registrations r
           JOIN students st ON st.id = r.student_id JOIN users u ON u.id = st.user_id
           JOIN courses c ON c.id = st.course_id LEFT JOIN sections sec ON sec.id = st.section_id
           LEFT JOIN users cu ON cu.id = r.checked_in_by
          WHERE r.event_id = $1
          ORDER BY CASE r.status WHEN 'registered' THEN 0 WHEN 'waitlisted' THEN 1 ELSE 2 END, r.position NULLS LAST, r.queued_at, r.id`,
        [e.id]
    );
    ok(res, rows);
});

/* ---------- Check-in ---------- */

// Check-in opens an hour before the event and closes an hour after it ends.
// The event's own organiser may still record attendance up to a day later (corrections).
const CHECKIN_OPENS_BEFORE_MS = 60 * 60 * 1000;
const CHECKIN_CLOSES_AFTER_MS = 60 * 60 * 1000;
const ORGANISER_GRACE_MS = 24 * 60 * 60 * 1000;

function assertCheckinWindow(req, e, method) {
    const now = Date.now();
    const start = new Date(e.start_at).getTime();
    const end = new Date(e.end_at).getTime();
    const lateLimit = method !== "self_qr" && canManage(req, e) ? ORGANISER_GRACE_MS : CHECKIN_CLOSES_AFTER_MS;
    const fmt = (t) => new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    if (now < start - CHECKIN_OPENS_BEFORE_MS) {
        throw Object.assign(badRequest(`Check-in opens at ${fmt(start - CHECKIN_OPENS_BEFORE_MS)}`), { code: "CHECKIN_NOT_OPEN" });
    }
    if (now > end + lateLimit) throw Object.assign(badRequest("Check-in for this event has closed"), { code: "CHECKIN_CLOSED" });
}

async function checkIn(req, db, e, studentId, method) {
    assertCheckinWindow(req, e, method);
    const reg = (await db.query("SELECT * FROM event_registrations WHERE event_id = $1 AND student_id = $2 FOR UPDATE", [e.id, studentId])).rows[0];
    const st = await studentRow(studentId, db);
    const who = { studentId, studentCode: st?.student_code, fullName: st?.full_name };
    if (!reg || reg.status === "cancelled") throw Object.assign(badRequest(`${st?.full_name || "Student"} is not registered for this event`), { code: "NOT_REGISTERED" });
    if (reg.status === "waitlisted") throw Object.assign(badRequest(`${st.full_name} is on the waitlist, not registered`), { code: "WAITLISTED" });
    if (reg.attended_at) return { ...who, alreadyCheckedIn: true, attendedAt: reg.attended_at };
    const { rows } = await db.query(
        "UPDATE event_registrations SET attended_at = NOW(), checkin_method = $2, checked_in_by = $3, updated_at = NOW() WHERE id = $1 RETURNING attended_at",
        [reg.id, method, method === "self_qr" ? null : req.user.id]
    );
    await audit(req, { action: "events.checkin", entity: "event_registration", entityId: reg.id, after: { eventId: e.id, studentId, method } }, db);
    return { ...who, alreadyCheckedIn: false, attendedAt: rows[0].attended_at };
}

router.post(
    "/:id/checkin",
    requirePermission("events.manage", "events.checkin"),
    validate({ params: idParam, body: z.object({ pass: z.string().trim().max(200).optional(), studentCode: z.string().trim().max(40).optional() }).refine((b) => b.pass || b.studentCode, { message: "Scan a pass or enter a student code" }) }),
    async (req, res) => {
        const result = await withTransaction(async (db) => {
            const e = await lockEvent(db, req.params.id);
            // Organisers check in to their own events; entry-desk staff (events.checkin) to any running event.
            if (!canManage(req, e) && !has(req, "events.checkin")) throw forbidden();
            if (e.status !== "published") throw badRequest("Check-in is only possible for published events");
            let student;
            if (req.body.pass) {
                const userId = verifyPass(req.body.pass);
                if (!userId) throw Object.assign(badRequest("Pass is invalid or expired. Ask the student to refresh it."), { code: "PASS_INVALID" });
                student = (await db.query("SELECT id FROM students WHERE user_id = $1", [userId])).rows[0];
            } else {
                student = (await db.query("SELECT id FROM students WHERE UPPER(student_code) = UPPER($1)", [req.body.studentCode])).rows[0];
            }
            if (!student) throw notFound("Student");
            return checkIn(req, db, e, student.id, req.body.pass ? "pass" : "code");
        });
        ok(res, result);
    }
);

router.get("/:id/checkin-qr", requirePermission("events.manage"), validate({ params: idParam }), async (req, res) => {
    const e = (await query("SELECT * FROM events WHERE id = $1", [req.params.id])).rows[0];
    if (!e) throw notFound("Event");
    if (!canManage(req, e)) throw forbidden();
    if (e.status !== "published") throw badRequest("Check-in is only possible for published events");
    const data = svc.makeEventQr(e);
    const image = await QRCode.toDataURL(data.token, { width: 420, margin: 1, errorCorrectionLevel: "M" });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { ...data, image });
});

/* ---------- Completion & credits ---------- */

router.post(
    "/:id/complete",
    requirePermission("events.manage"),
    validate({
        params: idParam,
        body: z.object({
            winners: z
                .array(z.object({ studentId: id.optional(), studentCode: z.string().trim().max(40).optional(), position: z.coerce.number().int().min(1).max(3) }).refine((w) => w.studentId || w.studentCode, { message: "studentId or studentCode required" }))
                .max(3)
                .optional(),
        }),
    }),
    async (req, res) => {
        const winners = req.body.winners || [];
        const { e, awarded, wasCompleted } = await withTransaction(async (db) => {
            const e = await lockEvent(db, req.params.id);
            if (!canManage(req, e)) throw forbidden();
            if (!["published", "completed"].includes(e.status)) throw badRequest(`A ${e.status} event cannot be completed`);
            const wasCompleted = e.status === "completed";
            if (winners.length) {
                if (wasCompleted) throw badRequest("Winners are locked once the event is completed and credits awarded");
                if (new Set(winners.map((w) => w.position)).size !== winners.length) throw badRequest("Each position can be given to one student");
                await db.query("UPDATE event_registrations SET position = NULL WHERE event_id = $1 AND position IS NOT NULL", [e.id]);
                const seen = new Set();
                for (const w of winners) {
                    const r = (
                        await db.query(
                            `SELECT r.id, r.attended_at, r.student_id, u.full_name FROM event_registrations r JOIN students st ON st.id = r.student_id JOIN users u ON u.id = st.user_id
                              WHERE r.event_id = $1 AND r.status = 'registered' AND ($2::bigint IS NULL OR r.student_id = $2) AND ($3::text IS NULL OR UPPER(st.student_code) = UPPER($3))`,
                            [e.id, w.studentId || null, w.studentCode || null]
                        )
                    ).rows[0];
                    if (!r) throw badRequest(`Winner ${w.studentCode || w.studentId} is not registered for this event`);
                    if (!r.attended_at) throw badRequest(`${r.full_name} did not check in, so cannot be a winner`);
                    if (seen.has(r.student_id)) throw badRequest(`${r.full_name} is listed twice`);
                    seen.add(r.student_id);
                    await db.query("UPDATE event_registrations SET position = $2 WHERE id = $1", [r.id, w.position]);
                }
            }
            if (!wasCompleted) {
                await db.query("UPDATE events SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1", [e.id]);
                // Waitlisted students did not get a seat; close their entries.
                await db.query("UPDATE event_registrations SET status = 'cancelled', updated_at = NOW() WHERE event_id = $1 AND status = 'waitlisted'", [e.id]);
            }
            const awarded = await svc.awardEventCredits(db, e, req.user.id);
            await audit(req, { action: "events.complete", entity: "event", entityId: e.id, before: { status: e.status }, after: { status: "completed", winners, creditEntries: awarded.length } }, db);
            return { e, awarded, wasCompleted };
        });
        // One notification per student with their total for this event.
        const perStudent = new Map();
        for (const a of awarded) perStudent.set(a.student_id, (perStudent.get(a.student_id) || 0) + Number(a.credits));
        if (perStudent.size) {
            const { rows } = await query("SELECT id, user_id FROM students WHERE id = ANY($1)", [[...perStudent.keys()]]);
            for (const r of rows) notifyUsers([r.user_id], { type: "credits", title: `${perStudent.get(r.id)} college credit(s) earned`, body: e.title, link: "/events/credits" });
        }
        ok(res, { id: e.id, status: "completed", alreadyCompleted: wasCompleted, creditEntries: awarded.length, studentsCredited: perStudent.size });
    }
);

// Participation certificate for an attended, completed event (verifiable through /verify/<code>).
router.post("/:id/certificate", requirePermission("events.participate"), validate({ params: idParam }), async (req, res) => {
    const studentId = req.scope.studentId;
    if (!studentId) throw forbidden("Only students can request participation certificates");
    const e = await loadEvent(req, req.params.id);
    if (e.status !== "completed") throw badRequest("Certificates are available after the event is completed");
    const reg = (await query("SELECT * FROM event_registrations WHERE event_id = $1 AND student_id = $2", [e.id, studentId])).rows[0];
    if (!reg?.attended_at) throw forbidden("Certificates are issued only to students who attended");
    const existing = (await query("SELECT id, serial_no FROM certificates WHERE event_id = $1 AND student_id = $2", [e.id, studentId])).rows[0];
    if (existing) return ok(res, { ...existing, existing: true });
    const documents = require("../documents/documents.service");
    const type = (await query("SELECT id FROM certificate_types WHERE key = 'participation'")).rows[0];
    if (!type) throw notFound("Participation certificate type");
    const ordinal = { 1: "1st", 2: "2nd", 3: "3rd" };
    try {
        const cert = await withTransaction(async (db) => {
            const c = await documents.issueCertificate(db, {
                typeId: type.id,
                studentId,
                eventId: e.id,
                issuedBy: req.user.id,
                vars: {
                    event_title: e.title,
                    organizer: e.organizer,
                    event_date: documents.fmtLongDate(e.start_at),
                    position_text: reg.position ? ` The student secured ${ordinal[reg.position]} place.` : "",
                    purpose: "event participation",
                },
            });
            await audit(req, { action: "events.certificate.issue", entity: "certificate", entityId: c.id, after: { eventId: e.id, serial: c.serial_no } }, db);
            return c;
        });
        created(res, { id: cert.id, serial_no: cert.serial_no, existing: false });
    } catch (err) {
        if (err.code === "23505") {
            const again = (await query("SELECT id, serial_no FROM certificates WHERE event_id = $1 AND student_id = $2", [e.id, studentId])).rows[0];
            if (again) return ok(res, { ...again, existing: true });
        }
        throw err;
    }
});

module.exports = {
    key: "events",
    name: "Events & College Credits",
    description: "Events, registrations, QR check-in, college credits and transcripts",
    sortOrder: 73,
    basePath: "/events",
    router,
    permissions: [
        { key: "events.read", description: "Browse events and view credit transcripts (own / linked child)" },
        { key: "events.participate", description: "Register for events, check in, view own credits (students)" },
        { key: "events.manage", description: "Create and run events: publish, check-in, complete and award credits" },
        { key: "events.checkin", description: "Scan students in at the entry of any running event (entry-desk staff)" },
        { key: "events.credits_manage", description: "Manually award or revoke college credits (audited)" },
        { key: "events.reports", description: "Event participation and credit reports, CSV export" },
    ],
};
