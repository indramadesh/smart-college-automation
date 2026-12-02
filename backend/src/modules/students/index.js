const express = require("express");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { csvUpload } = require("../../middleware/upload");
const { parseCsv, toCsv } = require("../../core/csv");
const { badRequest, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const service = require("./students.service");

const router = express.Router();
router.use(withScope);

const optStr = (max = 200) => z.string().trim().max(max).optional().or(z.literal("").transform(() => undefined));

const base = {
    fullName: nonEmpty.max(120),
    email: z.string().trim().email(),
    phone: optStr(20),
    admissionNo: nonEmpty.max(40),
    dateOfBirth: dateStr.optional().or(z.literal("").transform(() => undefined)),
    gender: z.enum(["male", "female", "other"]).optional().or(z.literal("").transform(() => undefined)),
    address: optStr(500),
    departmentId: id,
    courseId: id,
    sectionId: id.nullable().optional(),
    admissionDate: dateStr.optional().or(z.literal("").transform(() => undefined)),
    status: z.enum(["active", "inactive", "graduated", "suspended", "dropped"]).optional(),
    guardianName: optStr(120),
    guardianPhone: optStr(20),
    guardianEmail: z.string().trim().email().optional().or(z.literal("").transform(() => undefined)),
    guardianRelation: optStr(40),
};
const createSchema = z.object({
    ...base,
    studentCode: z.string().trim().max(30).optional(),
    password: z.string().min(8).optional(),
});
const updateSchema = z.object(base).partial();

const listQuery = z.object({
    search: z.string().optional(),
    departmentId: id.optional(),
    courseId: id.optional(),
    sectionId: id.optional(),
    status: z.string().optional(),
    page: z.string().optional(),
    pageSize: z.string().optional(),
    format: z.enum(["json", "csv"]).optional(),
});

router.get("/", requirePermission("students.read", "students.manage"), validate({ query: listQuery }), async (req, res) => {
    const q = req.validQuery;
    if (q.format === "csv") {
        const { rows } = await service.list(req.scope, { ...q, limit: 100000, offset: 0 });
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", 'attachment; filename="students.csv"');
        return res.send(
            toCsv(rows, [
                { key: "student_code", label: "Student ID" },
                { key: "admission_no", label: "Admission No" },
                { key: "full_name", label: "Name" },
                { key: "email", label: "Email" },
                { key: "phone", label: "Phone" },
                { key: "department_code", label: "Department" },
                { key: "course_code", label: "Course" },
                { key: "section_label", label: "Section" },
                { key: "status", label: "Status" },
            ])
        );
    }
    const pg = paginate(req.query);
    const { rows, total } = await service.list(req.scope, { ...q, ...pg });
    ok(res, rows, pageMeta(pg, total));
});

router.get("/me", requirePermission("students.read_self"), async (req, res) => {
    if (!req.scope.studentId) throw notFound("Student profile");
    ok(res, await service.get(req.scope, req.scope.studentId));
});

router.get("/:id", requirePermission("students.read", "students.manage", "students.read_self"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.get(req.scope, req.params.id))
);

router.post("/", requirePermission("students.manage"), validate({ body: createSchema }), async (req, res) => {
    const result = await withTransaction((db) => service.create(req, req.body, db));
    created(res, result);
});

router.patch("/:id", requirePermission("students.manage"), validate({ params: idParam, body: updateSchema }), async (req, res) =>
    ok(res, await service.update(req, req.params.id, req.body))
);

// Soft delete: mark inactive and disable the login (records stay linked to attendance etc.)
router.delete("/:id", requirePermission("students.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.update(req, req.params.id, { status: "inactive" }))
);

router.post(
    "/:id/guardians",
    requirePermission("students.manage"),
    validate({
        params: idParam,
        body: z.object({
            email: z.string().trim().email(),
            fullName: nonEmpty.max(120),
            phone: optStr(20),
            relation: optStr(40),
        }),
    }),
    async (req, res) => created(res, await service.addGuardian(req, req.params.id, req.body))
);

router.delete(
    "/:id/guardians/:userId",
    requirePermission("students.manage"),
    validate({ params: z.object({ id, userId: id }) }),
    async (req, res) => {
        await query("DELETE FROM student_guardians WHERE student_id = $1 AND user_id = $2", [req.params.id, req.params.userId]);
        // A parent account with no remaining children loses the parent role (and with it any access).
        await query(
            `DELETE FROM user_roles WHERE user_id = $1 AND role_id = (SELECT id FROM roles WHERE key = 'parent')
               AND NOT EXISTS (SELECT 1 FROM student_guardians WHERE user_id = $1)`,
            [req.params.userId]
        );
        await audit(req, { action: "student.guardian.unlink", entity: "student", entityId: req.params.id, before: { userId: req.params.userId } });
        ok(res, { deleted: true });
    }
);

/**
 * Bulk import (CSV). Columns:
 * full_name,email,admission_no,course_code,semester,section,phone,gender,date_of_birth,guardian_name,guardian_phone,guardian_email[,academic_year]
 * Each row is imported in its own savepoint; the response lists per-row errors.
 */
router.post("/import", requirePermission("students.manage"), csvUpload.single("file"), async (req, res) => {
    if (!req.file) throw badRequest("Upload a CSV file in the 'file' field");
    const records = parseCsv(req.file.buffer.toString("utf8"));
    if (!records.length) throw badRequest("The CSV file has no data rows");
    if (records.length > 2000) throw badRequest("Import at most 2000 rows at a time");

    const courses = new Map((await query("SELECT id, code, department_id FROM courses")).rows.map((c) => [c.code.toUpperCase(), c]));
    const currentYear = (await query("SELECT id FROM academic_years WHERE is_current")).rows[0];
    const results = { created: 0, errors: [], credentials: [] };

    for (let i = 0; i < records.length; i++) {
        const r = records[i];
        const rowNo = i + 2; // header is row 1
        try {
            const course = courses.get((r.course_code || "").toUpperCase());
            if (!course) throw badRequest(`Unknown course_code "${r.course_code}"`);
            let sectionId = null;
            if (r.semester && r.section) {
                // Optional academic_year column (e.g. 2027-28) lets you load next term's classes; default = current year.
                const year = r.academic_year
                    ? (await query("SELECT id, name FROM academic_years WHERE name = $1", [r.academic_year.trim()])).rows[0]
                    : currentYear && { ...currentYear, name: "the current academic year" };
                if (!year) throw badRequest(r.academic_year ? `Academic year "${r.academic_year}" not found` : "No current academic year is set — add an academic_year column");
                const sec = await query(
                    "SELECT id FROM sections WHERE course_id = $1 AND academic_year_id = $2 AND semester = $3 AND name = $4",
                    [course.id, year.id, Number(r.semester), r.section.toUpperCase()]
                );
                if (!sec.rows[0]) throw badRequest(`Section S${r.semester}-${r.section.toUpperCase()} of ${r.course_code} not found in ${year.name}`);
                sectionId = sec.rows[0].id;
            }
            const parsed = createSchema.safeParse({
                fullName: r.full_name,
                email: r.email,
                phone: r.phone,
                admissionNo: r.admission_no,
                gender: r.gender?.toLowerCase(),
                dateOfBirth: r.date_of_birth,
                departmentId: course.department_id,
                courseId: course.id,
                sectionId,
                guardianName: r.guardian_name,
                guardianPhone: r.guardian_phone,
                guardianEmail: r.guardian_email,
            });
            if (!parsed.success) throw badRequest(parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; "));
            const out = await withTransaction((db) => service.create(req, parsed.data, db));
            results.created++;
            results.credentials.push({ email: r.email, studentCode: out.student.student_code, temporaryPassword: out.temporaryPassword });
        } catch (err) {
            results.errors.push({ row: rowNo, email: r.email, message: err.code === "23505" ? "Duplicate email or admission number" : err.message });
        }
    }
    await audit(req, { action: "student.import", entity: "student", after: { created: results.created, failed: results.errors.length } });
    ok(res, results);
});

module.exports = {
    key: "students",
    name: "Students",
    description: "Student information management",
    isCore: true,
    sortOrder: 10,
    basePath: "/students",
    router,
    permissions: [
        { key: "students.read", description: "View student records (within scope)" },
        { key: "students.manage", description: "Create, edit, import students and link parents" },
        { key: "students.read_self", description: "View own student profile" },
    ],
};
