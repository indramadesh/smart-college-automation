const express = require("express");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { badRequest, notFound, forbidden } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { createUser } = require("../users/users.service");

const router = express.Router();
router.use(withScope);

const optStr = (max = 200) => z.string().trim().max(max).optional().or(z.literal("").transform(() => undefined));
const base = {
    fullName: nonEmpty.max(120),
    email: z.string().trim().email(),
    phone: optStr(20),
    departmentId: id,
    designation: optStr(80),
    qualification: optStr(200),
    joinedOn: dateStr.optional().or(z.literal("").transform(() => undefined)),
    maxWeeklyHours: z.coerce.number().int().min(1).max(60).optional(),
    status: z.enum(["active", "inactive", "on_leave"]).optional(),
};

const SELECT = `
    SELECT f.id, f.user_id, f.faculty_code, f.department_id, f.designation, f.qualification, f.joined_on,
           f.max_weekly_hours, f.status, f.created_at,
           u.full_name, u.email, u.phone, u.is_active,
           d.name AS department_name, d.code AS department_code,
           (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.faculty_id = f.id) AS weekly_periods,
           (SELECT COALESCE(SUM(sub.hours_per_week), 0) FROM subject_allocations sa JOIN subjects sub ON sub.id = sa.subject_id
             WHERE sa.faculty_id = f.id) AS allocated_hours
      FROM faculty f
      JOIN users u ON u.id = f.user_id
      JOIN departments d ON d.id = f.department_id`;

/** Faculty visible to the caller: everyone with broad scope; own department for HOD; self for faculty. */
function scopeWhere(scope, params) {
    if (scope.all) return "TRUE";
    const parts = [];
    if (scope.departmentIds.length) {
        params.push(scope.departmentIds);
        parts.push(`f.department_id = ANY($${params.length})`);
    }
    if (scope.facultyId) {
        params.push(scope.facultyId);
        parts.push(`f.id = $${params.length}`);
    }
    return parts.length ? `(${parts.join(" OR ")})` : "FALSE";
}

router.get("/", requirePermission("faculty.read", "faculty.manage"), async (req, res) => {
    const params = [];
    const where = [scopeWhere(req.scope, params)];
    if (req.query.search) {
        params.push(`%${req.query.search}%`);
        where.push(`(u.full_name ILIKE $${params.length} OR f.faculty_code ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }
    if (req.query.departmentId) {
        params.push(Number(req.query.departmentId));
        where.push(`f.department_id = $${params.length}`);
    }
    if (req.query.status) {
        params.push(req.query.status);
        where.push(`f.status = $${params.length}`);
    }
    const whereSql = where.join(" AND ");
    const pg = paginate(req.query, { defaultSize: 50 });
    const total = (await query(`SELECT COUNT(*) AS n FROM faculty f JOIN users u ON u.id = f.user_id WHERE ${whereSql}`, params)).rows[0].n;
    const { rows } = await query(
        `${SELECT} WHERE ${whereSql} ORDER BY u.full_name LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pg.limit, pg.offset]
    );
    ok(res, rows, pageMeta(pg, total));
});

router.get("/:id", requirePermission("faculty.read", "faculty.manage"), validate({ params: idParam }), async (req, res) => {
    const params = [req.params.id];
    const { rows } = await query(`${SELECT} WHERE f.id = $1 AND ${scopeWhere(req.scope, params)}`, params);
    if (!rows[0]) throw notFound("Faculty");
    ok(res, rows[0]);
});

/** FR-FAC-03: workload computed from assigned teaching periods. */
router.get("/:id/workload", requirePermission("faculty.read", "faculty.manage"), validate({ params: idParam }), async (req, res) => {
    const params = [req.params.id];
    const { rows } = await query(`SELECT f.id, f.max_weekly_hours FROM faculty f WHERE f.id = $1 AND ${scopeWhere(req.scope, params)}`, params);
    if (!rows[0]) throw forbidden();
    const allocations = await query(
        `SELECT sa.id, sub.code AS subject_code, sub.name AS subject_name, sub.hours_per_week,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.faculty_id = sa.faculty_id
                    AND ts.subject_id = sa.subject_id AND ts.section_id = sa.section_id) AS scheduled_periods
           FROM subject_allocations sa
           JOIN subjects sub ON sub.id = sa.subject_id
           JOIN sections sec ON sec.id = sa.section_id
           JOIN courses c ON c.id = sec.course_id
          WHERE sa.faculty_id = $1 ORDER BY section_label, sub.code`,
        [req.params.id]
    );
    const scheduled = allocations.rows.reduce((a, r) => a + r.scheduled_periods, 0);
    const allocated = allocations.rows.reduce((a, r) => a + r.hours_per_week, 0);
    ok(res, {
        maxWeeklyHours: rows[0].max_weekly_hours,
        allocatedHours: allocated,
        scheduledPeriods: scheduled,
        utilizationPercent: Math.round((scheduled / rows[0].max_weekly_hours) * 100),
        overloaded: allocated > rows[0].max_weekly_hours,
        allocations: allocations.rows,
    });
});

async function nextFacultyCode(db, departmentId) {
    const { rows } = await db.query("SELECT code FROM departments WHERE id = $1", [departmentId]);
    if (!rows[0]) throw badRequest("Department not found");
    const prefix = `FAC${rows[0].code}`;
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`faculty_code:${prefix}`]);
    const { rows: last } = await db.query(
        "SELECT faculty_code FROM faculty WHERE faculty_code LIKE $1 ORDER BY faculty_code DESC LIMIT 1",
        [`${prefix}%`]
    );
    const seq = last[0] ? parseInt(last[0].faculty_code.slice(prefix.length), 10) + 1 : 1;
    return `${prefix}${String(seq).padStart(3, "0")}`;
}

router.post(
    "/",
    requirePermission("faculty.manage"),
    validate({
        body: z.object({ ...base, facultyCode: z.string().trim().max(30).optional(), password: z.string().min(8).optional(), isHod: z.boolean().optional() }),
    }),
    async (req, res) => {
        const d = req.body;
        const result = await withTransaction(async (db) => {
            const { user, temporaryPassword } = await createUser(db, req.user, {
                email: d.email,
                fullName: d.fullName,
                phone: d.phone,
                password: d.password,
                roles: d.isHod ? ["faculty", "hod"] : ["faculty"],
            });
            const code = d.facultyCode || (await nextFacultyCode(db, d.departmentId));
            const { rows } = await db.query(
                `INSERT INTO faculty (user_id, faculty_code, department_id, designation, qualification, joined_on, max_weekly_hours, status)
                 VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,18),COALESCE($8,'active')) RETURNING *`,
                [user.id, code, d.departmentId, d.designation || null, d.qualification || null, d.joinedOn || null, d.maxWeeklyHours, d.status]
            );
            if (d.isHod) await db.query("UPDATE departments SET hod_user_id = $1 WHERE id = $2", [user.id, d.departmentId]);
            await audit(req, { action: "faculty.create", entity: "faculty", entityId: rows[0].id, after: rows[0] }, db);
            return { faculty: rows[0], temporaryPassword };
        });
        created(res, result);
    }
);

router.patch(
    "/:id",
    requirePermission("faculty.manage"),
    validate({ params: idParam, body: z.object(base).partial() }),
    async (req, res) => {
        const d = req.body;
        const out = await withTransaction(async (db) => {
            const before = (await db.query("SELECT * FROM faculty WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
            if (!before) throw notFound("Faculty");
            const cols = { departmentId: "department_id", designation: "designation", qualification: "qualification", joinedOn: "joined_on", maxWeeklyHours: "max_weekly_hours", status: "status" };
            const sets = [];
            const vals = [req.params.id];
            for (const [k, c] of Object.entries(cols)) {
                if (d[k] !== undefined) {
                    vals.push(d[k]);
                    sets.push(`${c} = $${vals.length}`);
                }
            }
            if (sets.length) await db.query(`UPDATE faculty SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1`, vals);
            if (d.fullName || d.phone || d.email) {
                await db.query(
                    "UPDATE users SET full_name = COALESCE($2, full_name), phone = COALESCE($3, phone), email = COALESCE(LOWER($4), email), updated_at = NOW() WHERE id = $1",
                    [before.user_id, d.fullName || null, d.phone || null, d.email || null]
                );
            }
            if (d.status) await db.query("UPDATE users SET is_active = $2 WHERE id = $1", [before.user_id, d.status !== "inactive"]);
            const after = (await db.query("SELECT * FROM faculty WHERE id = $1", [req.params.id])).rows[0];
            await audit(req, { action: "faculty.update", entity: "faculty", entityId: req.params.id, before, after }, db);
            return after;
        });
        ok(res, out);
    }
);

module.exports = {
    key: "faculty",
    name: "Faculty",
    description: "Faculty profiles, allocations and workload",
    isCore: true,
    sortOrder: 20,
    basePath: "/faculty",
    router,
    permissions: [
        { key: "faculty.read", description: "View faculty records (within scope)" },
        { key: "faculty.manage", description: "Create and edit faculty" },
    ],
};
