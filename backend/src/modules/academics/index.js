// Academic configuration: departments, academic years, courses, sections, subjects, faculty allocations.
const express = require("express");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok } = require("../../core/http");
const { mountCrud } = require("../../core/crud");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { audit } = require("../../core/audit");
const { notFound, badRequest } = require("../../core/errors");

const router = express.Router();
const READ = ["academics.read", "academics.manage"];
const WRITE = "academics.manage";
const intQ = (v) => (v ? Number(v) : null);

/* ---------- Departments ---------- */
mountCrud(router, {
    path: "/departments",
    table: "departments",
    entity: "department",
    readPerm: READ,
    writePerm: WRITE,
    softDelete: true,
    columns: { name: "name", code: "code", hodUserId: "hod_user_id" },
    // Keep the HOD role in step with the department's HOD.
    afterSave: async (req, row, before) => {
        if (row.hod_user_id) {
            await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = 'hod' ON CONFLICT DO NOTHING", [row.hod_user_id]);
        }
        const prev = before?.hod_user_id;
        if (prev && prev !== row.hod_user_id) {
            await query(
                `DELETE FROM user_roles WHERE user_id = $1 AND role_id = (SELECT id FROM roles WHERE key = 'hod')
                   AND NOT EXISTS (SELECT 1 FROM departments WHERE hod_user_id = $1 AND deleted_at IS NULL)`,
                [prev]
            );
        }
    },
    createSchema: z.object({
        name: nonEmpty.max(120),
        code: z.string().trim().toUpperCase().min(2).max(12),
        hodUserId: id.nullable().optional(),
    }),
    list: async () =>
        (
            await query(
                `SELECT d.*, u.full_name AS hod_name,
                        (SELECT COUNT(*) FROM students s WHERE s.department_id = d.id AND s.status = 'active') AS student_count,
                        (SELECT COUNT(*) FROM faculty f WHERE f.department_id = d.id AND f.status <> 'inactive') AS faculty_count,
                        (SELECT COUNT(*) FROM courses c WHERE c.department_id = d.id) AS course_count
                   FROM departments d LEFT JOIN users u ON u.id = d.hod_user_id
                  WHERE d.deleted_at IS NULL ORDER BY d.name`
            )
        ).rows,
});

/* ---------- Academic years ---------- */
mountCrud(router, {
    path: "/academic-years",
    table: "academic_years",
    entity: "academic_year",
    readPerm: READ,
    writePerm: WRITE,
    columns: { name: "name", startDate: "start_date", endDate: "end_date" },
    createSchema: z
        .object({ name: nonEmpty.max(20), startDate: dateStr, endDate: dateStr })
        .refine((y) => y.endDate > y.startDate, { message: "End date must be after the start date", path: ["endDate"] }),
    updateSchema: z.object({ name: nonEmpty.max(20), startDate: dateStr, endDate: dateStr }).partial(),
    list: async () => (await query("SELECT * FROM academic_years ORDER BY start_date DESC")).rows,
});

router.post(
    "/academic-years/:id/set-current",
    requirePermission(WRITE),
    validate({ params: idParam }),
    async (req, res) => {
        await withTransaction(async (db) => {
            const { rowCount } = await db.query("SELECT 1 FROM academic_years WHERE id = $1", [req.params.id]);
            if (!rowCount) throw notFound("Academic year");
            await db.query("UPDATE academic_years SET is_current = FALSE WHERE is_current");
            await db.query("UPDATE academic_years SET is_current = TRUE WHERE id = $1", [req.params.id]);
            await audit(req, { action: "academic_year.set_current", entity: "academic_year", entityId: req.params.id }, db);
        });
        ok(res, { id: req.params.id, isCurrent: true });
    }
);

/* ---------- Courses ---------- */
mountCrud(router, {
    path: "/courses",
    table: "courses",
    entity: "course",
    readPerm: READ,
    writePerm: WRITE,
    columns: { departmentId: "department_id", name: "name", code: "code", durationSemesters: "duration_semesters" },
    createSchema: z.object({
        departmentId: id,
        name: nonEmpty.max(150),
        code: z.string().trim().toUpperCase().min(2).max(20),
        durationSemesters: z.coerce.number().int().min(1).max(16).optional(),
    }),
    list: async (req) =>
        (
            await query(
                `SELECT c.*, d.name AS department_name, d.code AS department_code
                   FROM courses c JOIN departments d ON d.id = c.department_id
                  WHERE ($1::bigint IS NULL OR c.department_id = $1) ORDER BY d.name, c.name`,
                [intQ(req.query.departmentId)]
            )
        ).rows,
});

/* ---------- Sections (class groups) ---------- */
mountCrud(router, {
    path: "/sections",
    table: "sections",
    entity: "section",
    readPerm: READ,
    writePerm: WRITE,
    columns: { courseId: "course_id", academicYearId: "academic_year_id", semester: "semester", name: "name" },
    createSchema: z.object({
        courseId: id,
        academicYearId: id,
        semester: z.coerce.number().int().min(1).max(16),
        name: z.string().trim().toUpperCase().min(1).max(10),
    }),
    list: async (req) =>
        (
            await query(
                `SELECT sec.*, c.name AS course_name, c.code AS course_code, c.department_id,
                        ay.name AS academic_year_name,
                        c.code || '-S' || sec.semester || '-' || sec.name AS label,
                        (SELECT COUNT(*) FROM students s WHERE s.section_id = sec.id AND s.status = 'active') AS student_count
                   FROM sections sec
                   JOIN courses c ON c.id = sec.course_id
                   JOIN academic_years ay ON ay.id = sec.academic_year_id
                  WHERE ($1::bigint IS NULL OR sec.course_id = $1)
                    AND ($2::bigint IS NULL OR sec.academic_year_id = $2)
                    AND ($3::bigint IS NULL OR c.department_id = $3)
                  ORDER BY c.code, sec.semester, sec.name`,
                [intQ(req.query.courseId), intQ(req.query.academicYearId), intQ(req.query.departmentId)]
            )
        ).rows,
});

/* ---------- Subjects ---------- */
mountCrud(router, {
    path: "/subjects",
    table: "subjects",
    entity: "subject",
    readPerm: READ,
    writePerm: WRITE,
    columns: {
        courseId: "course_id",
        semester: "semester",
        code: "code",
        name: "name",
        credits: "credits",
        type: "type",
        hoursPerWeek: "hours_per_week",
    },
    createSchema: z.object({
        courseId: id,
        semester: z.coerce.number().int().min(1).max(16),
        code: z.string().trim().toUpperCase().min(2).max(20),
        name: nonEmpty.max(150),
        credits: z.coerce.number().int().min(0).max(10).optional(),
        type: z.enum(["theory", "lab"]).optional(),
        hoursPerWeek: z.coerce.number().int().min(0).max(20).optional(),
    }),
    list: async (req) =>
        (
            await query(
                `SELECT sub.*, c.name AS course_name, c.code AS course_code
                   FROM subjects sub JOIN courses c ON c.id = sub.course_id
                  WHERE ($1::bigint IS NULL OR sub.course_id = $1)
                    AND ($2::int IS NULL OR sub.semester = $2)
                  ORDER BY c.code, sub.semester, sub.code`,
                [intQ(req.query.courseId), intQ(req.query.semester)]
            )
        ).rows,
});

/* ---------- Subject allocations (who teaches what to whom) ---------- */
router.get("/allocations", requirePermission(...READ, "attendance.session_manage", "lms.manage"), withScope, async (req, res) => {
    const params = [intQ(req.query.sectionId), intQ(req.query.facultyId)];
    let scopeSql = "";
    // Faculty without broad read access only see their own allocations.
    if (!req.user.permissions.has("academics.read") && !req.user.permissions.has("academics.manage")) {
        params.push(req.scope.facultyId || 0);
        scopeSql = ` AND sa.faculty_id = $${params.length}`;
    }
    const { rows } = await query(
        `SELECT sa.id, sa.subject_id, sa.section_id, sa.faculty_id,
                sub.code AS subject_code, sub.name AS subject_name, sub.type AS subject_type, sub.hours_per_week,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                u.full_name AS faculty_name, f.faculty_code
           FROM subject_allocations sa
           JOIN subjects sub ON sub.id = sa.subject_id
           JOIN sections sec ON sec.id = sa.section_id
           JOIN courses c ON c.id = sec.course_id
           JOIN faculty f ON f.id = sa.faculty_id
           JOIN users u ON u.id = f.user_id
          WHERE ($1::bigint IS NULL OR sa.section_id = $1)
            AND ($2::bigint IS NULL OR sa.faculty_id = $2)${scopeSql}
          ORDER BY section_label, sub.code`,
        params
    );
    ok(res, rows);
});

router.put(
    "/allocations",
    requirePermission(WRITE),
    validate({ body: z.object({ subjectId: id, sectionId: id, facultyId: id }) }),
    async (req, res) => {
        const { subjectId, sectionId, facultyId } = req.body;
        // Subject must belong to the section's course and semester.
        const { rows: check } = await query(
            `SELECT 1 FROM subjects sub JOIN sections sec ON sec.course_id = sub.course_id AND sec.semester = sub.semester
              WHERE sub.id = $1 AND sec.id = $2`,
            [subjectId, sectionId]
        );
        if (!check.length) throw badRequest("Subject does not belong to this section's course and semester");
        const { rows } = await query(
            `INSERT INTO subject_allocations (subject_id, section_id, faculty_id) VALUES ($1, $2, $3)
             ON CONFLICT (subject_id, section_id) DO UPDATE SET faculty_id = EXCLUDED.faculty_id
             RETURNING *`,
            [subjectId, sectionId, facultyId]
        );
        await audit(req, { action: "allocation.upsert", entity: "subject_allocation", entityId: rows[0].id, after: rows[0] });
        ok(res, rows[0]);
    }
);

router.delete("/allocations/:id", requirePermission(WRITE), validate({ params: idParam }), async (req, res) => {
    const { rows } = await query("DELETE FROM subject_allocations WHERE id = $1 RETURNING *", [req.params.id]);
    if (!rows[0]) throw notFound("Allocation");
    await audit(req, { action: "allocation.delete", entity: "subject_allocation", entityId: req.params.id, before: rows[0] });
    ok(res, { deleted: true });
});

module.exports = {
    key: "academics",
    name: "Academics",
    description: "Departments, academic years, courses, sections, subjects and allocations",
    isCore: true,
    sortOrder: 30,
    basePath: "/academics",
    router,
    permissions: [
        { key: "academics.read", description: "View academic configuration" },
        { key: "academics.manage", description: "Manage departments, courses, sections, subjects and allocations" },
    ],
};
