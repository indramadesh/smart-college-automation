// SCM-LMS-006: subject materials, assignments, submissions, grading.
const express = require("express");
const path = require("path");
const fs = require("fs");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, nonEmpty } = require("../../core/validate");
const { ok, created } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { upload, filePathFor, removeFile } = require("../../middleware/upload");
const { badRequest, forbidden, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers, sectionAudience } = require("../../core/notify");

const router = express.Router();
router.use(withScope);

const READ = ["lms.read", "lms.manage"];

/**
 * Access to a subject (optionally within a section).
 * mode 'teach' = may upload/grade; 'view' = may read.
 */
async function access(req, subjectId, sectionId, mode = "view") {
    const s = req.scope;
    if (s.all && (mode === "view" || req.user.permissions.has("lms.manage"))) return true;
    if (s.facultyId && req.user.permissions.has("lms.manage")) {
        const { rowCount } = await query(
            "SELECT 1 FROM subject_allocations WHERE faculty_id = $1 AND subject_id = $2 AND ($3::bigint IS NULL OR section_id = $3)",
            [s.facultyId, subjectId, sectionId || null]
        );
        if (rowCount) return true;
    }
    if (mode === "teach") return false;
    const studentIds = [s.studentId, ...s.childStudentIds].filter(Boolean);
    if (studentIds.length) {
        const { rowCount } = await query(
            `SELECT 1 FROM students st JOIN subject_allocations sa ON sa.section_id = st.section_id AND sa.subject_id = $2
              WHERE st.id = ANY($1) AND ($3::bigint IS NULL OR st.section_id = $3)`,
            [studentIds, subjectId, sectionId || null]
        );
        if (rowCount) return true;
    }
    if (s.departmentIds.length) {
        const { rowCount } = await query(
            "SELECT 1 FROM subjects sub JOIN courses c ON c.id = sub.course_id WHERE sub.id = $1 AND c.department_id = ANY($2)",
            [subjectId, s.departmentIds]
        );
        if (rowCount) return true;
    }
    return false;
}

const assertAccess = async (req, subjectId, sectionId, mode) => {
    if (!(await access(req, subjectId, sectionId, mode))) throw forbidden("You do not have access to this subject");
};

function sendFile(res, storedName, downloadName, mime) {
    const full = filePathFor(storedName);
    if (!fs.existsSync(full)) throw notFound("File");
    res.setHeader("Content-Type", mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName || path.basename(storedName))}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    fs.createReadStream(full).pipe(res);
}

/* ---------- Subjects visible to me ---------- */
router.get("/subjects", requirePermission(...READ), async (req, res) => {
    const s = req.scope;
    const params = [];
    let where;
    if (s.all) where = "TRUE";
    else {
        const parts = [];
        if (s.facultyId) {
            params.push(s.facultyId);
            parts.push(`sa.faculty_id = $${params.length}`);
        }
        const studentIds = [s.studentId, ...s.childStudentIds].filter(Boolean);
        if (studentIds.length) {
            params.push(studentIds);
            parts.push(`sa.section_id IN (SELECT section_id FROM students WHERE id = ANY($${params.length}))`);
        }
        if (s.departmentIds.length) {
            params.push(s.departmentIds);
            parts.push(`c.department_id = ANY($${params.length})`);
        }
        where = parts.length ? `(${parts.join(" OR ")})` : "FALSE";
    }
    const { rows } = await query(
        `SELECT sa.id AS allocation_id, sa.subject_id, sa.section_id, sub.code AS subject_code, sub.name AS subject_name,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label, u.full_name AS faculty_name,
                (SELECT COUNT(*) FROM materials m WHERE m.subject_id = sa.subject_id AND (m.section_id IS NULL OR m.section_id = sa.section_id) AND m.deleted_at IS NULL) AS material_count,
                (SELECT COUNT(*) FROM assignments a WHERE a.subject_id = sa.subject_id AND a.section_id = sa.section_id AND a.deleted_at IS NULL) AS assignment_count
           FROM subject_allocations sa
           JOIN subjects sub ON sub.id = sa.subject_id
           JOIN sections sec ON sec.id = sa.section_id
           JOIN courses c ON c.id = sec.course_id
           JOIN faculty f ON f.id = sa.faculty_id JOIN users u ON u.id = f.user_id
          WHERE ${where}
          ORDER BY section_label, sub.code`,
        params
    );
    ok(res, rows);
});

/* ---------- Materials ---------- */
router.get(
    "/materials",
    requirePermission(...READ),
    validate({ query: z.object({ subjectId: id, sectionId: id.optional(), search: z.string().optional() }) }),
    async (req, res) => {
        const { subjectId, sectionId, search } = req.validQuery;
        await assertAccess(req, subjectId, sectionId);
        const { rows } = await query(
            `SELECT m.id, m.subject_id, m.section_id, m.title, m.description, m.category, m.file_name, m.mime_type,
                    m.size_bytes, m.external_url, m.created_at, m.uploaded_by, u.full_name AS uploaded_by_name,
                    (m.file_path IS NOT NULL) AS has_file
               FROM materials m JOIN users u ON u.id = m.uploaded_by
              WHERE m.subject_id = $1 AND m.deleted_at IS NULL
                AND ($2::bigint IS NULL OR m.section_id IS NULL OR m.section_id = $2)
                AND ($3::text IS NULL OR m.title ILIKE '%' || $3 || '%' OR m.description ILIKE '%' || $3 || '%')
              ORDER BY m.created_at DESC`,
            [subjectId, sectionId || null, search || null]
        );
        ok(res, rows);
    }
);

const materialBody = z.object({
    subjectId: id,
    sectionId: id.optional().or(z.literal("").transform(() => undefined)),
    title: nonEmpty.max(200),
    description: z.string().max(2000).optional(),
    category: z.enum(["notes", "slides", "video", "reference", "recording", "other"]).optional(),
    externalUrl: z.string().url().max(500).optional().or(z.literal("").transform(() => undefined)),
});

router.post("/materials", requirePermission("lms.manage"), upload.single("file"), async (req, res) => {
    try {
        const parsed = materialBody.safeParse(req.body);
        if (!parsed.success) throw badRequest("Validation failed", parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
        const d = parsed.data;
        if (!req.file && !d.externalUrl) throw badRequest("Attach a file or provide a link");
        if (d.externalUrl && !/^https?:\/\//i.test(d.externalUrl)) throw badRequest("Links must start with http(s)://");
        await assertAccess(req, d.subjectId, d.sectionId, "teach");
        const { rows } = await query(
            `INSERT INTO materials (subject_id, section_id, title, description, category, file_path, file_name, mime_type, size_bytes, external_url, uploaded_by)
             VALUES ($1,$2,$3,$4,COALESCE($5,'notes'),$6,$7,$8,$9,$10,$11) RETURNING id, title`,
            [d.subjectId, d.sectionId || null, d.title, d.description || null, d.category, req.file?.filename || null,
             req.file?.originalname || null, req.file?.mimetype || null, req.file?.size || null, d.externalUrl || null, req.user.id]
        );
        await audit(req, { action: "lms.material.create", entity: "material", entityId: rows[0].id, after: { title: d.title } });
        const sections = d.sectionId
            ? [d.sectionId]
            : (await query("SELECT section_id FROM subject_allocations WHERE subject_id = $1", [d.subjectId])).rows.map((r) => r.section_id);
        const audience = (await Promise.all(sections.map((sid) => sectionAudience(sid)))).flat();
        notifyUsers(audience, { type: "material", title: `New material: ${d.title}`, body: d.description?.slice(0, 120), link: "/lms" });
        created(res, rows[0]);
    } catch (err) {
        if (req.file) removeFile(req.file.filename);
        throw err;
    }
});

router.get("/materials/:id/download", requirePermission(...READ), validate({ params: idParam }), async (req, res) => {
    const m = (await query("SELECT * FROM materials WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!m || !m.file_path) throw notFound("Material file");
    await assertAccess(req, m.subject_id, m.section_id);
    sendFile(res, m.file_path, m.file_name, m.mime_type);
});

router.delete("/materials/:id", requirePermission("lms.manage"), validate({ params: idParam }), async (req, res) => {
    const m = (await query("SELECT * FROM materials WHERE id = $1 AND deleted_at IS NULL", [req.params.id])).rows[0];
    if (!m) throw notFound("Material");
    if (m.uploaded_by !== req.user.id && !req.scope.all) throw forbidden("Only the uploader can delete this material");
    await query("UPDATE materials SET deleted_at = NOW() WHERE id = $1", [m.id]);
    await audit(req, { action: "lms.material.delete", entity: "material", entityId: m.id, before: { title: m.title } });
    ok(res, { deleted: true });
});

/* ---------- Assignments ---------- */
router.get(
    "/assignments",
    requirePermission(...READ),
    validate({ query: z.object({ subjectId: id.optional(), sectionId: id.optional() }) }),
    async (req, res) => {
        const { subjectId, sectionId } = req.validQuery;
        const s = req.scope;
        const studentId = s.studentId || s.childStudentIds[0] || null;
        if (subjectId) await assertAccess(req, subjectId, sectionId);
        // Without a subject: a student's upcoming work across all subjects.
        else if (!studentId) throw badRequest("subjectId is required");
        const { rows } = await query(
            `SELECT a.id, a.subject_id, a.section_id, a.title, a.description, a.due_at, a.max_marks, a.allow_late, a.created_at,
                    a.file_name, sub.code AS subject_code, sub.name AS subject_name,
                    ext.extended_until,
                    (SELECT COUNT(DISTINCT student_id) FROM submissions x WHERE x.assignment_id = a.id) AS submission_count,
                    (SELECT COUNT(*) FROM students st WHERE st.section_id = a.section_id AND st.status = 'active') AS student_count,
                    my.submitted_at AS my_submitted_at, my.marks AS my_marks, my.is_late AS my_is_late, my.version AS my_version
               FROM assignments a
               JOIN subjects sub ON sub.id = a.subject_id
               LEFT JOIN assignment_extensions ext ON ext.assignment_id = a.id AND ext.student_id = $3
               LEFT JOIN LATERAL (SELECT * FROM submissions s2 WHERE s2.assignment_id = a.id AND s2.student_id = $3
                                   ORDER BY version DESC LIMIT 1) my ON TRUE
              WHERE a.deleted_at IS NULL
                AND ($1::bigint IS NULL OR a.subject_id = $1)
                AND ($2::bigint IS NULL OR a.section_id = $2)
                AND ($1::bigint IS NOT NULL OR a.section_id = (SELECT section_id FROM students WHERE id = $3))
              ORDER BY a.due_at DESC`,
            [subjectId || null, sectionId || null, studentId]
        );
        ok(res, rows);
    }
);

const assignmentBody = z.object({
    subjectId: id,
    sectionId: id,
    title: nonEmpty.max(200),
    description: z.string().max(5000).optional(),
    dueAt: z.coerce.date(),
    maxMarks: z.coerce.number().positive().max(1000).optional(),
    allowLate: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
});

router.post("/assignments", requirePermission("lms.manage"), upload.single("file"), async (req, res) => {
    try {
        const parsed = assignmentBody.safeParse(req.body);
        if (!parsed.success) throw badRequest("Validation failed", parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
        const d = parsed.data;
        await assertAccess(req, d.subjectId, d.sectionId, "teach");
        if (d.dueAt <= new Date()) throw badRequest("Due date must be in the future");
        const { rows } = await query(
            `INSERT INTO assignments (subject_id, section_id, title, description, due_at, max_marks, allow_late, file_path, file_name, mime_type, created_by)
             VALUES ($1,$2,$3,$4,$5,COALESCE($6,10),COALESCE($7,FALSE),$8,$9,$10,$11) RETURNING *`,
            [d.subjectId, d.sectionId, d.title, d.description || null, d.dueAt, d.maxMarks, d.allowLate,
             req.file?.filename || null, req.file?.originalname || null, req.file?.mimetype || null, req.user.id]
        );
        await audit(req, { action: "lms.assignment.create", entity: "assignment", entityId: rows[0].id, after: { title: d.title } });
        notifyUsers(await sectionAudience(d.sectionId), {
            type: "assignment",
            title: `New assignment: ${d.title}`,
            body: `Due ${d.dueAt.toLocaleString("en-IN")}`,
            link: `/lms/assignments/${rows[0].id}`,
        });
        created(res, rows[0]);
    } catch (err) {
        if (req.file) removeFile(req.file.filename);
        throw err;
    }
});

async function loadAssignment(req, assignmentId) {
    const a = (await query("SELECT * FROM assignments WHERE id = $1 AND deleted_at IS NULL", [assignmentId])).rows[0];
    if (!a) throw notFound("Assignment");
    await assertAccess(req, a.subject_id, a.section_id);
    return a;
}

router.get("/assignments/:id", requirePermission(...READ), validate({ params: idParam }), async (req, res) => {
    const a = await loadAssignment(req, req.params.id);
    const canGrade = await access(req, a.subject_id, a.section_id, "teach");
    const sub = (await query("SELECT code, name FROM subjects WHERE id = $1", [a.subject_id])).rows[0];
    const out = { ...a, file_path: undefined, has_file: !!a.file_path, subject_code: sub.code, subject_name: sub.name, canGrade };
    if (canGrade) {
        // Latest submission per student, plus students who have not submitted.
        out.submissions = (
            await query(
                `SELECT st.id AS student_id, st.student_code, u.full_name, s.id, s.version, s.submitted_at, s.is_late,
                        s.marks, s.feedback, s.file_name, s.text_answer, s.graded_at, ext.extended_until
                   FROM students st
                   JOIN users u ON u.id = st.user_id
                   LEFT JOIN LATERAL (SELECT * FROM submissions x WHERE x.assignment_id = $1 AND x.student_id = st.id
                                       ORDER BY version DESC LIMIT 1) s ON TRUE
                   LEFT JOIN assignment_extensions ext ON ext.assignment_id = $1 AND ext.student_id = st.id
                  WHERE st.section_id = $2 AND (st.status = 'active' OR s.id IS NOT NULL)
                  ORDER BY st.student_code`,
                [a.id, a.section_id]
            )
        ).rows;
    }
    const studentId = req.scope.studentId || req.scope.childStudentIds[0];
    if (studentId) {
        out.mySubmissions = (
            await query(
                `SELECT id, version, submitted_at, is_late, marks, feedback, file_name, text_answer, graded_at
                   FROM submissions WHERE assignment_id = $1 AND student_id = $2 ORDER BY version DESC`,
                [a.id, studentId]
            )
        ).rows;
        out.extendedUntil = (
            await query("SELECT extended_until FROM assignment_extensions WHERE assignment_id = $1 AND student_id = $2", [a.id, studentId])
        ).rows[0]?.extended_until || null;
    }
    ok(res, out);
});

router.get("/assignments/:id/attachment", requirePermission(...READ), validate({ params: idParam }), async (req, res) => {
    const a = await loadAssignment(req, req.params.id);
    if (!a.file_path) throw notFound("Attachment");
    sendFile(res, a.file_path, a.file_name, a.mime_type);
});

router.delete("/assignments/:id", requirePermission("lms.manage"), validate({ params: idParam }), async (req, res) => {
    const a = await loadAssignment(req, req.params.id);
    await assertAccess(req, a.subject_id, a.section_id, "teach");
    await query("UPDATE assignments SET deleted_at = NOW() WHERE id = $1", [a.id]);
    await audit(req, { action: "lms.assignment.delete", entity: "assignment", entityId: a.id, before: { title: a.title } });
    ok(res, { deleted: true });
});

// FR-LMS-03: authorized extension
router.put(
    "/assignments/:id/extensions",
    requirePermission("lms.manage"),
    validate({ params: idParam, body: z.object({ studentId: id, extendedUntil: z.coerce.date() }) }),
    async (req, res) => {
        const a = await loadAssignment(req, req.params.id);
        await assertAccess(req, a.subject_id, a.section_id, "teach");
        const inSection = await query("SELECT 1 FROM students WHERE id = $1 AND section_id = $2", [req.body.studentId, a.section_id]);
        if (!inSection.rowCount) throw badRequest("This student is not in the assignment's class");
        if (req.body.extendedUntil <= new Date()) throw badRequest("The new deadline must be in the future");
        if (req.body.extendedUntil <= new Date(a.due_at)) throw badRequest("An extension must be later than the original due date");
        await query(
            `INSERT INTO assignment_extensions (assignment_id, student_id, extended_until, granted_by) VALUES ($1, $2, $3, $4)
             ON CONFLICT (assignment_id, student_id) DO UPDATE SET extended_until = EXCLUDED.extended_until, granted_by = EXCLUDED.granted_by`,
            [a.id, req.body.studentId, req.body.extendedUntil, req.user.id]
        );
        await audit(req, { action: "lms.assignment.extension", entity: "assignment", entityId: a.id, after: req.body });
        const st = (await query("SELECT user_id FROM students WHERE id = $1", [req.body.studentId])).rows[0];
        if (st) notifyUsers([st.user_id], { type: "assignment", title: `Extension granted: ${a.title}`, body: `New deadline ${req.body.extendedUntil.toLocaleString("en-IN")}`, link: `/lms/assignments/${a.id}` });
        ok(res, { extended: true });
    }
);

/* ---------- Submissions ---------- */
router.post("/assignments/:id/submissions", requirePermission("lms.submit"), upload.single("file"), async (req, res) => {
    try {
        const assignmentId = Number(req.params.id);
        if (!Number.isInteger(assignmentId)) throw badRequest("Invalid assignment");
        const studentId = req.scope.studentId;
        if (!studentId) throw forbidden("Only students can submit");
        const a = await loadAssignment(req, assignmentId);
        const text = typeof req.body.textAnswer === "string" ? req.body.textAnswer.trim().slice(0, 20000) : "";
        if (!req.file && !text) throw badRequest("Attach a file or write an answer");

        const ext = (await query("SELECT extended_until FROM assignment_extensions WHERE assignment_id = $1 AND student_id = $2", [a.id, studentId])).rows[0];
        const deadline = ext ? new Date(Math.max(new Date(ext.extended_until), new Date(a.due_at))) : new Date(a.due_at);
        const late = new Date() > deadline;
        if (late && !a.allow_late) throw badRequest("The deadline has passed and late submissions are not allowed");

        const row = await withTransaction(async (db) => {
            await db.query("SELECT pg_advisory_xact_lock($1, $2)", [a.id, studentId]);
            const graded = await db.query("SELECT 1 FROM submissions WHERE assignment_id = $1 AND student_id = $2 AND marks IS NOT NULL", [a.id, studentId]);
            if (graded.rowCount) throw badRequest("This assignment has already been graded");
            // Double-click / retry protection: a new version within a few seconds of the last one is a duplicate.
            const recent = await db.query(
                "SELECT 1 FROM submissions WHERE assignment_id = $1 AND student_id = $2 AND submitted_at > NOW() - INTERVAL '5 seconds'",
                [a.id, studentId]
            );
            if (recent.rowCount) throw Object.assign(badRequest("Already submitted — your work was received a moment ago"), { code: "DUPLICATE_SUBMISSION" });
            const { rows } = await db.query(
                `INSERT INTO submissions (assignment_id, student_id, version, text_answer, file_path, file_name, mime_type, is_late)
                 VALUES ($1, $2, (SELECT COALESCE(MAX(version), 0) + 1 FROM submissions WHERE assignment_id = $1 AND student_id = $2),
                         $3, $4, $5, $6, $7)
                 RETURNING id, version, submitted_at, is_late`,
                [a.id, studentId, text || null, req.file?.filename || null, req.file?.originalname || null, req.file?.mimetype || null, late]
            );
            return rows[0];
        });
        created(res, row);
    } catch (err) {
        if (req.file) removeFile(req.file.filename);
        throw err;
    }
});

async function loadSubmission(req, submissionId) {
    const s = (await query("SELECT s.*, a.subject_id, a.section_id, a.max_marks, a.title FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = $1", [submissionId])).rows[0];
    if (!s) throw notFound("Submission");
    const own = s.student_id === req.scope.studentId || req.scope.childStudentIds.includes(s.student_id);
    if (!own && !(await access(req, s.subject_id, s.section_id, "teach"))) throw forbidden();
    return s;
}

router.get("/submissions/:id/download", requirePermission(...READ, "lms.submit"), validate({ params: idParam }), async (req, res) => {
    const s = await loadSubmission(req, req.params.id);
    if (!s.file_path) throw notFound("File");
    sendFile(res, s.file_path, s.file_name, s.mime_type);
});

router.patch(
    "/submissions/:id/grade",
    requirePermission("lms.manage"),
    validate({ params: idParam, body: z.object({ marks: z.coerce.number().min(0), feedback: z.string().max(5000).optional() }) }),
    async (req, res) => {
        const s = await loadSubmission(req, req.params.id);
        if (!(await access(req, s.subject_id, s.section_id, "teach"))) throw forbidden();
        if (req.body.marks > s.max_marks) throw badRequest(`Marks cannot exceed ${s.max_marks}`);
        const { rows } = await query(
            `UPDATE submissions SET marks = $2, feedback = $3, graded_by = $4, graded_at = NOW() WHERE id = $1 RETURNING id, marks, feedback, graded_at`,
            [s.id, req.body.marks, req.body.feedback || null, req.user.id]
        );
        await audit(req, { action: "lms.submission.grade", entity: "submission", entityId: s.id, before: { marks: s.marks }, after: rows[0] });
        const st = (await query("SELECT user_id FROM students WHERE id = $1", [s.student_id])).rows[0];
        notifyUsers([st.user_id], { type: "assignment", title: `Graded: ${s.title}`, body: `You scored ${req.body.marks}/${s.max_marks}`, link: `/lms/assignments/${s.assignment_id}` });
        ok(res, rows[0]);
    }
);

module.exports = {
    key: "lms",
    name: "Learning Management",
    description: "Subject materials, assignments, submissions and grading",
    sortOrder: 60,
    basePath: "/lms",
    router,
    permissions: [
        { key: "lms.read", description: "View materials and assignments for own subjects" },
        { key: "lms.manage", description: "Upload materials, create assignments, grade (own subjects)" },
        { key: "lms.submit", description: "Submit assignments" },
    ],
};
