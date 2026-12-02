// PRD Module 07: Examinations (FR-EXAM-01..04) — exams, schedule with clash detection, hall tickets,
// marks entry with lock + audited corrections, grades/SGPA, results publishing and analysis.
const express = require("express");
const QRCode = require("qrcode");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { badRequest, forbidden, notFound, conflict, AppError } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers, sectionAudience } = require("../../core/notify");
const { toCsv } = require("../../core/csv");
const svc = require("./exam.service");

const router = express.Router();
router.use(withScope);

const ALL = ["exam.read", "exam.marks_entry", "exam.analysis", "exam.manage"];
const STAFF_VIEW = ["exam.analysis", "exam.manage"];
const time = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Expected HH:MM");
const marksNum = z.coerce.number().min(0).max(1000);

const sendCsv = (res, name, rows, columns) => {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(toCsv(rows, columns));
};

/* ===================== Reference data & grade scale ===================== */

router.get("/meta", requirePermission("exam.manage"), async (req, res) => {
    const [years, sections, classrooms, faculty, subjects] = await Promise.all([
        query("SELECT id, name, is_current FROM academic_years ORDER BY start_date DESC"),
        query(`SELECT sec.id, sec.semester, sec.academic_year_id, sec.course_id, c.code AS course_code, ${svc.SECTION_LABEL} AS label
                 FROM sections sec JOIN courses c ON c.id = sec.course_id ORDER BY label`),
        query("SELECT id, name, building, capacity, type FROM classrooms ORDER BY name"),
        query(`SELECT f.id, u.full_name, f.faculty_code, d.code AS department_code FROM faculty f JOIN users u ON u.id = f.user_id
                 JOIN departments d ON d.id = f.department_id WHERE f.status = 'active' ORDER BY u.full_name`),
        query("SELECT id, code, name, course_id, semester, credits FROM subjects ORDER BY code"),
    ]);
    ok(res, { types: svc.EXAM_TYPES, academicYears: years.rows, sections: sections.rows, classrooms: classrooms.rows, faculty: faculty.rows, subjects: subjects.rows });
});

router.get("/grade-scale", requirePermission(...ALL), async (req, res) => ok(res, await svc.gradeScale()));

router.put(
    "/grade-scale",
    requirePermission("exam.manage"),
    validate({
        body: z.object({
            grades: z.array(z.object({
                grade: nonEmpty.max(4),
                minPercent: z.coerce.number().min(0).max(100),
                gradePoint: z.coerce.number().min(0).max(10),
                isPass: z.boolean(),
            })).min(2).max(15),
        }),
    }),
    async (req, res) => {
        const g = req.body.grades;
        if (!g.some((x) => x.minPercent === 0)) throw badRequest("The scale needs a grade starting at 0%");
        if (new Set(g.map((x) => x.minPercent)).size !== g.length || new Set(g.map((x) => x.grade)).size !== g.length)
            throw badRequest("Grades and minimum percentages must be unique");
        const before = await svc.gradeScale();
        await withTransaction(async (db) => {
            await db.query("DELETE FROM exam_grade_scale");
            for (const x of g)
                await db.query("INSERT INTO exam_grade_scale (grade, min_percent, grade_point, is_pass) VALUES ($1, $2, $3, $4)", [x.grade, x.minPercent, x.gradePoint, x.isPass]);
            await audit(req, { action: "exam.grade_scale.update", entity: "exam_grade_scale", before: { grades: before }, after: { grades: g } }, db);
        });
        ok(res, await svc.gradeScale());
    }
);

/* ===================== Exams ===================== */

router.get("/exams", requirePermission(...ALL), validate({ query: z.object({ status: z.string().optional() }) }), async (req, res) => {
    const sections = await svc.visibleSectionIds(req);
    const manager = svc.isManager(req);
    const { rows } = await query(
        `SELECT e.*, ay.name AS academic_year,
                (SELECT COUNT(*) FROM exam_papers p WHERE p.exam_id = e.id) AS paper_count,
                (SELECT MIN(exam_date) FROM exam_papers p WHERE p.exam_id = e.id) AS first_date,
                (SELECT MAX(exam_date) FROM exam_papers p WHERE p.exam_id = e.id) AS last_date,
                (SELECT string_agg(c.code || '-S' || sec.semester || '-' || sec.name, ', ' ORDER BY c.code, sec.name)
                   FROM exam_sections es JOIN sections sec ON sec.id = es.section_id JOIN courses c ON c.id = sec.course_id
                  WHERE es.exam_id = e.id) AS sections
           FROM exams e JOIN academic_years ay ON ay.id = e.academic_year_id
          WHERE ($1::boolean OR e.status <> 'draft')
            AND ($2::bigint[] IS NULL OR EXISTS (SELECT 1 FROM exam_sections es WHERE es.exam_id = e.id AND es.section_id = ANY($2)))
            AND ($3::text IS NULL OR e.status = $3)
          ORDER BY COALESCE((SELECT MIN(exam_date) FROM exam_papers p WHERE p.exam_id = e.id), e.created_at::date) DESC, e.id DESC`,
        [manager, sections, req.validQuery.status || null]
    );
    ok(res, rows);
});

const examBody = z.object({
    name: nonEmpty.max(150),
    type: z.enum(svc.EXAM_TYPES),
    academicYearId: id,
    semester: z.coerce.number().int().min(1).max(16).optional(),
    description: z.string().max(2000).optional(),
    sectionIds: z.array(id).max(200).optional(),
    courseIds: z.array(id).max(50).optional(),
});

/** Resolve participating sections: explicit sectionIds, or every section of the given courses + semester in the year. */
async function resolveSections(db, b) {
    if (b.sectionIds?.length) {
        const { rows } = await db.query("SELECT id FROM sections WHERE id = ANY($1) AND academic_year_id = $2", [b.sectionIds, b.academicYearId]);
        if (rows.length !== new Set(b.sectionIds).size) throw badRequest("Some sections do not exist in the selected academic year");
        return rows.map((r) => r.id);
    }
    if (b.courseIds?.length) {
        if (!b.semester) throw badRequest("Choose a semester when selecting courses");
        const { rows } = await db.query("SELECT id FROM sections WHERE course_id = ANY($1) AND semester = $2 AND academic_year_id = $3", [b.courseIds, b.semester, b.academicYearId]);
        if (!rows.length) throw badRequest("No sections found for those courses and semester");
        return rows.map((r) => r.id);
    }
    throw badRequest("Select sections or courses");
}

router.post("/exams", requirePermission("exam.manage"), validate({ body: examBody }), async (req, res) => {
    const b = req.body;
    const exam = await withTransaction(async (db) => {
        const sections = await resolveSections(db, b);
        const { rows } = await db.query(
            `INSERT INTO exams (name, type, academic_year_id, semester, description, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [b.name, b.type, b.academicYearId, b.semester || null, b.description || null, req.user.id]
        );
        await db.query("INSERT INTO exam_sections (exam_id, section_id) SELECT $1, unnest($2::bigint[])", [rows[0].id, sections]);
        await audit(req, { action: "exam.create", entity: "exam", entityId: rows[0].id, after: { ...rows[0], sections } }, db);
        return rows[0];
    });
    created(res, exam);
});

router.get("/exams/:id", requirePermission(...ALL), validate({ params: idParam }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    const manager = svc.isManager(req);
    const visible = await svc.visibleSectionIds(req);
    const { rows: sections } = await query(
        `SELECT sec.id, ${svc.SECTION_LABEL} AS label,
                (SELECT COUNT(*) FROM students st WHERE st.section_id = sec.id AND st.status = 'active') AS student_count
           FROM exam_sections es JOIN sections sec ON sec.id = es.section_id JOIN courses c ON c.id = sec.course_id
          WHERE es.exam_id = $1 ORDER BY label`,
        [exam.id]
    );
    if (!manager && (exam.status === "draft" || (visible && !sections.some((s) => visible.includes(s.id))))) throw notFound("Exam");
    const { rows: papers } = await query(
        `SELECT p.id, p.subject_id, sub.code AS subject_code, sub.name AS subject_name, sub.credits, p.exam_date,
                to_char(p.start_time, 'HH24:MI') AS start_time, to_char(p.end_time, 'HH24:MI') AS end_time,
                p.max_marks, p.pass_marks, p.notes,
                COALESCE(json_agg(json_build_object('id', r.id, 'classroomId', r.classroom_id, 'room', cr.name,
                         'invigilatorId', r.invigilator_id, 'invigilator', iu.full_name, 'sectionId', r.section_id) ORDER BY cr.name)
                         FILTER (WHERE r.id IS NOT NULL), '[]') AS rooms,
                (SELECT array_agg(es.section_id ORDER BY es.section_id) FROM exam_sections es
                   JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id WHERE es.exam_id = p.exam_id) AS section_ids
           FROM exam_papers p JOIN subjects sub ON sub.id = p.subject_id
           LEFT JOIN exam_paper_rooms r ON r.paper_id = p.id
           LEFT JOIN classrooms cr ON cr.id = r.classroom_id
           LEFT JOIN faculty f ON f.id = r.invigilator_id LEFT JOIN users iu ON iu.id = f.user_id
          WHERE p.exam_id = $1
          GROUP BY p.id, sub.code, sub.name, sub.credits
          ORDER BY p.exam_date, p.start_time`,
        [exam.id]
    );
    // Marks progress per paper-section (staff only).
    let progress = [];
    if (manager || svc.has(req, "exam.analysis", "exam.marks_entry")) {
        progress = (
            await query(
                `SELECT p.id AS paper_id, es.section_id,
                        (SELECT COUNT(*) FROM students st WHERE st.section_id = es.section_id AND st.status = 'active') AS students,
                        (SELECT COUNT(*) FROM exam_marks m JOIN students st ON st.id = m.student_id WHERE m.paper_id = p.id AND st.section_id = es.section_id) AS entered,
                        ms.submitted_at
                   FROM exam_papers p JOIN exam_sections es ON es.exam_id = p.exam_id
                   JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id
                   LEFT JOIN exam_mark_submissions ms ON ms.paper_id = p.id AND ms.section_id = es.section_id
                  WHERE p.exam_id = $1`,
                [exam.id]
            )
        ).rows.filter((r) => !visible || visible.includes(r.section_id));
    }
    ok(res, { ...exam, sections: visible ? sections.filter((s) => visible.includes(s.id)) : sections, papers, progress, canManage: manager });
});

router.patch(
    "/exams/:id",
    requirePermission("exam.manage"),
    validate({ params: idParam, body: examBody.partial() }),
    async (req, res) => {
        const b = req.body;
        const out = await withTransaction(async (db) => {
            const before = (await db.query("SELECT * FROM exams WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
            if (!before) throw notFound("Exam");
            const changesSections = b.sectionIds || b.courseIds;
            if (before.status !== "draft" && (changesSections || b.academicYearId || b.type)) throw badRequest("Sections, year and type can only change while the exam is a draft");
            const { rows } = await db.query(
                `UPDATE exams SET name = COALESCE($2, name), type = COALESCE($3, type), academic_year_id = COALESCE($4, academic_year_id),
                        semester = COALESCE($5, semester), description = COALESCE($6, description), updated_at = NOW()
                  WHERE id = $1 RETURNING *`,
                [before.id, b.name, b.type, b.academicYearId, b.semester, b.description]
            );
            if (changesSections) {
                const sections = await resolveSections(db, { ...b, academicYearId: rows[0].academic_year_id, semester: b.semester || rows[0].semester });
                await db.query("DELETE FROM exam_sections WHERE exam_id = $1", [before.id]);
                await db.query("INSERT INTO exam_sections (exam_id, section_id) SELECT $1, unnest($2::bigint[])", [before.id, sections]);
            }
            await audit(req, { action: "exam.update", entity: "exam", entityId: before.id, before, after: { ...rows[0], ...b } }, db);
            return rows[0];
        });
        ok(res, out);
    }
);

router.delete("/exams/:id", requirePermission("exam.manage"), validate({ params: idParam }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    if (exam.status !== "draft") throw badRequest("Only draft exams can be deleted");
    await query("DELETE FROM exams WHERE id = $1", [exam.id]);
    await audit(req, { action: "exam.delete", entity: "exam", entityId: exam.id, before: exam });
    ok(res, { deleted: true });
});

/* ===================== Schedule (papers, rooms, invigilators) ===================== */

const roomSchema = z.object({ classroomId: id, invigilatorId: id.optional().nullable(), sectionId: id.optional().nullable() });
const paperBody = z.object({
    subjectId: id,
    examDate: dateStr,
    startTime: time,
    endTime: time,
    maxMarks: z.coerce.number().positive().max(1000),
    passMarks: z.coerce.number().min(0).max(1000),
    notes: z.string().max(500).optional(),
    rooms: z.array(roomSchema).max(30).optional(),
});

async function lockSchedule(db) {
    // Serialize schedule edits so two concurrent edits can't both pass the clash check.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('exam_schedule'))");
}

async function validatePaper(db, exam, p, paperId) {
    if (p.endTime <= p.startTime) throw badRequest("End time must be after start time");
    if (p.passMarks > p.maxMarks) throw badRequest("Pass marks cannot exceed max marks");
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    // New papers and changed dates must not be in the past (editing an already-held paper's notes stays possible).
    if (!p.keepsExistingDate && String(p.examDate).slice(0, 10) < todayIst) throw badRequest("A paper cannot be scheduled on a date that has already passed");
    const sections = await svc.paperSectionIds(db, exam.id, p.subjectId);
    if (!sections.length) throw badRequest("No section in this exam studies that subject");
    for (const r of p.rooms || []) if (r.sectionId && !sections.includes(r.sectionId)) throw badRequest("A room's section does not sit this paper");
    const clashes = await svc.findClashes(db, { examId: exam.id, paperId, subjectId: p.subjectId, examDate: p.examDate, startTime: p.startTime, endTime: p.endTime, rooms: p.rooms || [] });
    if (clashes.length) throw new AppError(409, "SCHEDULE_CLASH", clashes[0], clashes.map((m) => ({ field: "schedule", message: m })));
    return sections;
}

async function saveRooms(db, paperId, rooms) {
    await db.query("DELETE FROM exam_paper_rooms WHERE paper_id = $1", [paperId]);
    for (const r of rooms)
        await db.query("INSERT INTO exam_paper_rooms (paper_id, classroom_id, invigilator_id, section_id) VALUES ($1, $2, $3, $4)", [paperId, r.classroomId, r.invigilatorId || null, r.sectionId || null]);
}

async function notifyScheduleChange(exam, paperId, title) {
    const { rows } = await query(
        `SELECT p.subject_id, sub.code, (SELECT array_agg(f.user_id) FROM exam_paper_rooms r JOIN faculty f ON f.id = r.invigilator_id WHERE r.paper_id = p.id) AS inv
           FROM exam_papers p JOIN subjects sub ON sub.id = p.subject_id WHERE p.id = $1`,
        [paperId]
    );
    if (!rows[0]) return;
    const sections = await svc.paperSectionIds({ query }, exam.id, rows[0].subject_id);
    const audience = (await Promise.all(sections.map((s) => sectionAudience(s, { includeGuardians: true })))).flat();
    notifyUsers([...audience, ...(rows[0].inv || [])], { type: "exam", title: `${title}: ${rows[0].code} (${exam.name})`, link: `/examinations/${exam.id}` });
}

router.post("/exams/:id/papers", requirePermission("exam.manage"), validate({ params: idParam, body: paperBody }), async (req, res) => {
    const p = req.body;
    const { paper, exam } = await withTransaction(async (db) => {
        await lockSchedule(db);
        const exam = (await db.query("SELECT * FROM exams WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!exam) throw notFound("Exam");
        if (exam.status === "results_published") throw badRequest("Results are already published for this exam");
        if ((await db.query("SELECT 1 FROM exam_papers WHERE exam_id = $1 AND subject_id = $2", [exam.id, p.subjectId])).rowCount)
            throw conflict("This subject already has a paper in this exam");
        await validatePaper(db, exam, p, null);
        const { rows } = await db.query(
            `INSERT INTO exam_papers (exam_id, subject_id, exam_date, start_time, end_time, max_marks, pass_marks, notes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [exam.id, p.subjectId, p.examDate, p.startTime, p.endTime, p.maxMarks, p.passMarks, p.notes || null]
        );
        await saveRooms(db, rows[0].id, p.rooms || []);
        await audit(req, { action: "exam.paper.create", entity: "exam_paper", entityId: rows[0].id, after: p }, db);
        return { paper: rows[0], exam };
    });
    if (exam.status === "scheduled") notifyScheduleChange(exam, paper.id, "Exam added");
    created(res, paper);
});

router.patch("/papers/:id", requirePermission("exam.manage"), validate({ params: idParam, body: paperBody.partial() }), async (req, res) => {
    const { paper, exam } = await withTransaction(async (db) => {
        await lockSchedule(db);
        const before = (await db.query("SELECT * FROM exam_papers WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!before) throw notFound("Paper");
        const exam = (await db.query("SELECT * FROM exams WHERE id = $1", [before.exam_id])).rows[0];
        if (exam.status === "results_published") throw badRequest("Results are already published for this exam");
        const rooms = req.body.rooms ?? (await db.query("SELECT classroom_id AS \"classroomId\", invigilator_id AS \"invigilatorId\", section_id AS \"sectionId\" FROM exam_paper_rooms WHERE paper_id = $1", [before.id])).rows;
        const p = {
            subjectId: before.subject_id,
            examDate: req.body.examDate ?? before.exam_date,
            keepsExistingDate: !req.body.examDate || String(req.body.examDate).slice(0, 10) === String(before.exam_date).slice(0, 10),
            startTime: (req.body.startTime ?? before.start_time).slice(0, 5),
            endTime: (req.body.endTime ?? before.end_time).slice(0, 5),
            maxMarks: req.body.maxMarks ?? Number(before.max_marks),
            passMarks: req.body.passMarks ?? Number(before.pass_marks),
            notes: req.body.notes ?? before.notes,
            rooms,
        };
        if (req.body.subjectId && req.body.subjectId !== before.subject_id) throw badRequest("Delete and re-create the paper to change its subject");
        const maxEntered = (await db.query("SELECT MAX(marks) AS m FROM exam_marks WHERE paper_id = $1", [before.id])).rows[0].m;
        if (maxEntered !== null && p.maxMarks < maxEntered) throw badRequest(`Marks up to ${maxEntered} are already entered; max marks cannot be lower`);
        await validatePaper(db, exam, p, before.id);
        const { rows } = await db.query(
            `UPDATE exam_papers SET exam_date = $2, start_time = $3, end_time = $4, max_marks = $5, pass_marks = $6, notes = $7, updated_at = NOW()
              WHERE id = $1 RETURNING *`,
            [before.id, p.examDate, p.startTime, p.endTime, p.maxMarks, p.passMarks, p.notes || null]
        );
        if (req.body.rooms) await saveRooms(db, before.id, rooms);
        await audit(req, { action: "exam.paper.update", entity: "exam_paper", entityId: before.id, before, after: p }, db);
        return { paper: rows[0], exam };
    });
    if (exam.status === "scheduled") notifyScheduleChange(exam, paper.id, "Exam schedule changed");
    ok(res, paper);
});

router.delete("/papers/:id", requirePermission("exam.manage"), validate({ params: idParam }), async (req, res) => {
    const p = (await query("SELECT p.*, e.status FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = $1", [req.params.id])).rows[0];
    if (!p) throw notFound("Paper");
    if ((await query("SELECT 1 FROM exam_marks WHERE paper_id = $1 LIMIT 1", [p.id])).rowCount) throw badRequest("Marks have been entered for this paper; it cannot be deleted");
    await query("DELETE FROM exam_papers WHERE id = $1", [p.id]);
    await audit(req, { action: "exam.paper.delete", entity: "exam_paper", entityId: p.id, before: p });
    ok(res, { deleted: true });
});

router.get("/exams/:id/clashes", requirePermission("exam.manage"), validate({ params: idParam }), async (req, res) => {
    await svc.loadExam(req.params.id);
    const { clashes } = await svc.scheduleClashes({ query }, req.params.id);
    ok(res, { clashes });
});

router.post("/exams/:id/publish-schedule", requirePermission("exam.manage"), validate({ params: idParam }), async (req, res) => {
    const { exam, papers } = await withTransaction(async (db) => {
        await lockSchedule(db);
        const exam = (await db.query("SELECT * FROM exams WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!exam) throw notFound("Exam");
        if (exam.status !== "draft") throw badRequest("The schedule is already published");
        const { papers, clashes } = await svc.scheduleClashes(db, exam.id);
        if (!papers.length) throw badRequest("Add at least one paper before publishing");
        if (clashes.length) throw new AppError(409, "SCHEDULE_CLASH", clashes[0], clashes.map((m) => ({ field: "schedule", message: m })));
        await db.query("UPDATE exams SET status = 'scheduled', schedule_published_at = NOW(), schedule_published_by = $2, updated_at = NOW() WHERE id = $1", [exam.id, req.user.id]);
        await audit(req, { action: "exam.schedule.publish", entity: "exam", entityId: exam.id, after: { papers: papers.length } }, db);
        return { exam, papers };
    });
    // Notify students + parents of every section, invigilators and the subject faculty.
    const sections = (await query("SELECT section_id FROM exam_sections WHERE exam_id = $1", [exam.id])).rows.map((r) => r.section_id);
    const audience = (await Promise.all(sections.map((s) => sectionAudience(s, { includeGuardians: true })))).flat();
    const staff = (
        await query(
            `SELECT f.user_id FROM exam_paper_rooms r JOIN exam_papers p ON p.id = r.paper_id JOIN faculty f ON f.id = r.invigilator_id WHERE p.exam_id = $1
             UNION SELECT f.user_id FROM exam_papers p JOIN exam_sections es ON es.exam_id = p.exam_id
               JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id JOIN faculty f ON f.id = sa.faculty_id
              WHERE p.exam_id = $1`,
            [exam.id]
        )
    ).rows.map((r) => r.user_id);
    const dates = papers.map((p) => p.exam_date).sort();
    notifyUsers([...audience, ...staff], {
        type: "exam",
        title: `Exam schedule published: ${exam.name}`,
        body: `${papers.length} paper(s), ${dates[0]} to ${dates[dates.length - 1]}`,
        link: `/examinations/${exam.id}`,
    });
    ok(res, { published: true });
});

/* ===================== Timetables & duties ===================== */

router.get("/schedule/me", requirePermission(...ALL), validate({ query: z.object({ studentId: id.optional() }) }), async (req, res) => {
    const studentId = svc.selfStudent(req, req.validQuery.studentId);
    if (!studentId) throw forbidden("No student linked to this account");
    const exams = (
        await query(
            `SELECT e.id, e.name, e.type, e.status FROM exams e JOIN exam_sections es ON es.exam_id = e.id
               JOIN students st ON st.section_id = es.section_id AND st.id = $1
              WHERE e.status <> 'draft' ORDER BY e.id DESC`,
            [studentId]
        )
    ).rows;
    const out = [];
    for (const e of exams) out.push({ ...e, papers: await svc.studentPapers(e.id, studentId) });
    ok(res, { studentId, exams: out });
});

router.get("/invigilation/me", requirePermission("exam.marks_entry", "exam.manage"), async (req, res) => {
    if (!req.scope.facultyId) return ok(res, []);
    const { rows } = await query(
        `SELECT r.id, e.id AS exam_id, e.name AS exam_name, sub.code AS subject_code, sub.name AS subject_name, p.exam_date,
                to_char(p.start_time, 'HH24:MI') AS start_time, to_char(p.end_time, 'HH24:MI') AS end_time, cr.name AS room,
                CASE WHEN r.section_id IS NULL THEN NULL ELSE (SELECT ${svc.SECTION_LABEL} FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE sec.id = r.section_id) END AS section_label
           FROM exam_paper_rooms r JOIN exam_papers p ON p.id = r.paper_id JOIN exams e ON e.id = p.exam_id
           JOIN subjects sub ON sub.id = p.subject_id JOIN classrooms cr ON cr.id = r.classroom_id
          WHERE r.invigilator_id = $1 AND e.status <> 'draft'
          ORDER BY p.exam_date, p.start_time`,
        [req.scope.facultyId]
    );
    ok(res, rows);
});

/* ===================== Eligibility & hall tickets ===================== */

router.get("/exams/:id/eligibility", requirePermission("exam.manage"), validate({ params: idParam, query: z.object({ sectionId: id.optional() }) }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    const { rows: students } = await query(
        `SELECT st.id, st.student_code, u.full_name, ${svc.SECTION_LABEL} AS section_label
           FROM students st JOIN users u ON u.id = st.user_id JOIN exam_sections es ON es.section_id = st.section_id AND es.exam_id = $1
           JOIN sections sec ON sec.id = st.section_id JOIN courses c ON c.id = sec.course_id
          WHERE st.status = 'active' AND ($2::bigint IS NULL OR st.section_id = $2)
          ORDER BY section_label, st.student_code`,
        [exam.id, req.validQuery.sectionId || null]
    );
    const out = [];
    for (const s of students) {
        const e = await svc.eligibility(exam.id, s.id);
        out.push({ ...s, eligible: e.eligible, computedEligible: e.computedEligible, feeCleared: e.feeCleared, override: e.override, shortSubjects: e.subjects.filter((x) => !x.eligible).map((x) => `${x.subjectCode} (${x.attendancePercent}%)`) });
    }
    ok(res, out);
});

router.put(
    "/exams/:id/eligibility/:studentId",
    requirePermission("exam.manage"),
    validate({ params: z.object({ id, studentId: id }), body: z.object({ eligible: z.boolean().nullable(), reason: z.string().trim().min(5).max(500) }) }),
    async (req, res) => {
        const exam = await svc.loadExam(req.params.id);
        const sid = req.params.studentId;
        const inExam = await query("SELECT 1 FROM students st JOIN exam_sections es ON es.section_id = st.section_id AND es.exam_id = $1 WHERE st.id = $2", [exam.id, sid]);
        if (!inExam.rowCount) throw badRequest("Student is not part of this exam");
        const before = (await query("SELECT * FROM exam_eligibility_overrides WHERE exam_id = $1 AND student_id = $2", [exam.id, sid])).rows[0] || null;
        if (req.body.eligible === null) await query("DELETE FROM exam_eligibility_overrides WHERE exam_id = $1 AND student_id = $2", [exam.id, sid]);
        else
            await query(
                `INSERT INTO exam_eligibility_overrides (exam_id, student_id, eligible, reason, set_by) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (exam_id, student_id) DO UPDATE SET eligible = EXCLUDED.eligible, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by, set_at = NOW()`,
                [exam.id, sid, req.body.eligible, req.body.reason, req.user.id]
            );
        await audit(req, { action: "exam.eligibility.override", entity: "exam_eligibility", entityId: `${exam.id}:${sid}`, before, after: req.body });
        ok(res, await svc.eligibility(exam.id, sid));
    }
);

router.get("/exams/:id/hall-ticket", requirePermission("exam.read", "exam.manage"), validate({ params: idParam, query: z.object({ studentId: id.optional() }) }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    let studentId = req.validQuery.studentId;
    if (!svc.isManager(req)) {
        studentId = svc.selfStudent(req, studentId);
        if (!studentId) throw forbidden("You can only view your own hall ticket");
    }
    if (!studentId) throw badRequest("studentId is required");
    if (exam.status === "draft") throw badRequest("Hall tickets are available once the schedule is published");
    const student = await svc.studentInfo(studentId);
    const papers = await svc.studentPapers(exam.id, studentId);
    if (!papers.length) throw notFound("Hall ticket");
    const elig = await svc.eligibility(exam.id, studentId, papers);
    const code = svc.hallTicketCode(exam.id, studentId);
    const qr = await QRCode.toDataURL(code, { width: 220, margin: 1 });
    const inst = (await query("SELECT value FROM settings WHERE key = 'institution.name'")).rows[0]?.value || "Smart College";
    ok(res, {
        institution: inst,
        exam: { id: exam.id, name: exam.name, type: exam.type },
        student: { id: student.id, fullName: student.full_name, studentCode: student.student_code, admissionNo: student.admission_no, course: student.course_name, department: student.department_name, section: student.section_label, semester: student.semester },
        papers: papers.map((p) => ({ ...p, eligible: elig.subjects.find((s) => s.paperId === p.id)?.eligible ?? true, attendancePercent: elig.subjects.find((s) => s.paperId === p.id)?.attendancePercent ?? null })),
        eligibility: elig,
        code,
        qr,
    });
});

router.get("/hall-tickets/verify", requirePermission("exam.manage", "exam.marks_entry"), validate({ query: z.object({ code: nonEmpty.max(200) }) }), async (req, res) => {
    const v = svc.verifyHallTicketCode(req.validQuery.code);
    if (!v) throw new AppError(400, "INVALID_HALL_TICKET", "This hall ticket code is not valid");
    const exam = await svc.loadExam(v.examId);
    const student = await svc.studentInfo(v.studentId);
    const elig = await svc.eligibility(exam.id, v.studentId);
    ok(res, { valid: true, exam: { id: exam.id, name: exam.name }, student: { id: student.id, fullName: student.full_name, studentCode: student.student_code, section: student.section_label }, eligible: elig.eligible, ineligibleSubjects: elig.subjects.filter((s) => !s.eligible).map((s) => s.subjectCode) });
});

/* ===================== Marks entry (FR-EXAM-02, FR-EXAM-04) ===================== */

/** Load a paper + check the caller may enter marks for it in the section. */
async function paperForEntry(req, paperId, sectionId, db = { query }) {
    const p = (await db.query("SELECT p.*, e.status AS exam_status, e.name AS exam_name, e.id AS exam_id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = $1", [paperId])).rows[0];
    if (!p) throw notFound("Paper");
    const alloc = (await db.query(
        `SELECT sa.faculty_id FROM exam_sections es JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = $2
          WHERE es.exam_id = $1 AND es.section_id = $3`,
        [p.exam_id, p.subject_id, sectionId]
    )).rows[0];
    if (!alloc) throw notFound("This section does not sit this paper");
    const allowed = svc.isManager(req) || (svc.has(req, "exam.marks_entry") && req.scope.facultyId && alloc.faculty_id === req.scope.facultyId);
    return { paper: p, allowed };
}

router.get("/marks-entry", requirePermission("exam.marks_entry", "exam.manage"), async (req, res) => {
    const manager = svc.isManager(req);
    if (!manager && !req.scope.facultyId) return ok(res, []);
    const { rows } = await query(
        `SELECT p.id AS paper_id, es.section_id, e.id AS exam_id, e.name AS exam_name, e.status AS exam_status, sub.code AS subject_code, sub.name AS subject_name,
                ${svc.SECTION_LABEL} AS section_label, p.exam_date, p.max_marks, u.full_name AS faculty_name,
                (SELECT COUNT(*) FROM students st WHERE st.section_id = es.section_id AND st.status = 'active') AS students,
                (SELECT COUNT(*) FROM exam_marks m JOIN students st ON st.id = m.student_id WHERE m.paper_id = p.id AND st.section_id = es.section_id) AS entered,
                ms.submitted_at
           FROM exam_papers p JOIN exams e ON e.id = p.exam_id
           JOIN exam_sections es ON es.exam_id = e.id
           JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id
           JOIN subjects sub ON sub.id = p.subject_id
           JOIN sections sec ON sec.id = es.section_id JOIN courses c ON c.id = sec.course_id
           JOIN faculty f ON f.id = sa.faculty_id JOIN users u ON u.id = f.user_id
           LEFT JOIN exam_mark_submissions ms ON ms.paper_id = p.id AND ms.section_id = es.section_id
          WHERE e.status <> 'draft' AND ($1::boolean OR sa.faculty_id = $2)
          ORDER BY (ms.submitted_at IS NOT NULL), p.exam_date DESC, sub.code, section_label`,
        [manager, req.scope.facultyId]
    );
    ok(res, rows);
});

const psParams = z.object({ id, sectionId: id });

router.get("/papers/:id/sections/:sectionId/marks", requirePermission("exam.marks_entry", ...STAFF_VIEW), validate({ params: psParams }), async (req, res) => {
    const { paper, allowed } = await paperForEntry(req, req.params.id, req.params.sectionId);
    if (!allowed) {
        if (!svc.has(req, "exam.analysis")) throw forbidden("You are not allocated to this subject and section");
        await svc.assertSectionVisible(req, req.params.sectionId);
    }
    const { rows: students } = await query(
        `SELECT st.id AS student_id, st.student_code, u.full_name, m.marks, m.is_absent, m.updated_at
           FROM students st JOIN users u ON u.id = st.user_id
           LEFT JOIN exam_marks m ON m.paper_id = $1 AND m.student_id = st.id
          WHERE st.section_id = $2 AND (st.status = 'active' OR m.id IS NOT NULL)
          ORDER BY st.student_code`,
        [paper.id, req.params.sectionId]
    );
    const lock = (await query("SELECT ms.submitted_at, u.full_name AS submitted_by FROM exam_mark_submissions ms LEFT JOIN users u ON u.id = ms.submitted_by WHERE paper_id = $1 AND section_id = $2", [paper.id, req.params.sectionId])).rows[0] || null;
    const info = (await query(`SELECT sub.code, sub.name, ${svc.SECTION_LABEL} AS section_label FROM subjects sub, sections sec JOIN courses c ON c.id = sec.course_id WHERE sub.id = $1 AND sec.id = $2`, [paper.subject_id, req.params.sectionId])).rows[0];
    ok(res, {
        paper: { id: paper.id, examId: paper.exam_id, examName: paper.exam_name, examStatus: paper.exam_status, subjectCode: info.code, subjectName: info.name, sectionLabel: info.section_label, examDate: paper.exam_date, maxMarks: Number(paper.max_marks), passMarks: Number(paper.pass_marks) },
        locked: !!lock,
        lock,
        canEdit: allowed && !lock && paper.exam_status === "scheduled",
        canCorrect: svc.isManager(req),
        students,
    });
});

const entrySchema = z.object({ studentId: id, marks: marksNum.nullable().optional(), absent: z.boolean().optional() });

router.put(
    "/papers/:id/sections/:sectionId/marks",
    requirePermission("exam.marks_entry", "exam.manage"),
    validate({ params: psParams, body: z.object({ entries: z.array(entrySchema).min(1).max(500) }) }),
    async (req, res) => {
        const sectionId = req.params.sectionId;
        const result = await withTransaction(async (db) => {
            // Row lock on the paper serializes entry/submit/correct for it.
            await db.query("SELECT id FROM exam_papers WHERE id = $1 FOR UPDATE", [req.params.id]);
            const { paper, allowed } = await paperForEntry(req, req.params.id, sectionId, db);
            if (!allowed) throw forbidden("You are not allocated to this subject and section");
            if (paper.exam_status === "draft") throw badRequest("Marks can be entered after the exam schedule is published");
            if (paper.exam_status === "results_published") throw conflict("Results are published; use a correction");
            // Marks only after the paper has been written (IST date).
            const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
            if (String(paper.exam_date).slice(0, 10) > todayIst) {
                throw badRequest(`This paper is on ${String(paper.exam_date).slice(0, 10)}; marks can be entered from that day`);
            }
            if ((await db.query("SELECT 1 FROM exam_mark_submissions WHERE paper_id = $1 AND section_id = $2", [paper.id, sectionId])).rowCount)
                throw new AppError(409, "MARKS_LOCKED", "Marks are locked after submission. Ask the exam controller for a correction.");
            const max = Number(paper.max_marks);
            const roster = new Set((await db.query("SELECT id FROM students WHERE section_id = $1", [sectionId])).rows.map((r) => r.id));
            const errors = [];
            req.body.entries.forEach((e, i) => {
                if (!roster.has(e.studentId)) errors.push({ field: `entries.${i}.studentId`, message: "Student is not in this section" });
                if (!e.absent && e.marks != null && e.marks > max) errors.push({ field: `entries.${i}.marks`, message: `Marks cannot exceed ${max}` });
            });
            if (errors.length) throw badRequest(errors[0].message, errors);
            let saved = 0;
            for (const e of req.body.entries) {
                const absent = !!e.absent;
                const marks = absent ? null : e.marks ?? null;
                const prev = (await db.query("SELECT marks, is_absent FROM exam_marks WHERE paper_id = $1 AND student_id = $2", [paper.id, e.studentId])).rows[0];
                if (!absent && marks === null) {
                    if (prev) {
                        await db.query("DELETE FROM exam_marks WHERE paper_id = $1 AND student_id = $2", [paper.id, e.studentId]);
                        await db.query("INSERT INTO exam_marks_history (paper_id, student_id, old_marks, old_absent, new_marks, new_absent, kind, changed_by) VALUES ($1,$2,$3,$4,NULL,FALSE,'entry',$5)", [paper.id, e.studentId, prev.marks, prev.is_absent, req.user.id]);
                    }
                    continue;
                }
                if (prev && prev.is_absent === absent && prev.marks === marks) continue;
                await db.query(
                    `INSERT INTO exam_marks (paper_id, student_id, marks, is_absent, entered_by) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (paper_id, student_id) DO UPDATE SET marks = EXCLUDED.marks, is_absent = EXCLUDED.is_absent, entered_by = EXCLUDED.entered_by, updated_at = NOW()`,
                    [paper.id, e.studentId, marks, absent, req.user.id]
                );
                await db.query(
                    "INSERT INTO exam_marks_history (paper_id, student_id, old_marks, old_absent, new_marks, new_absent, kind, changed_by) VALUES ($1,$2,$3,$4,$5,$6,'entry',$7)",
                    [paper.id, e.studentId, prev?.marks ?? null, prev ? prev.is_absent : null, marks, absent, req.user.id]
                );
                saved++;
            }
            if (saved) await audit(req, { action: "exam.marks.enter", entity: "exam_paper", entityId: paper.id, after: { sectionId, changed: saved } }, db);
            return { saved };
        });
        ok(res, result);
    }
);

router.post("/papers/:id/sections/:sectionId/submit", requirePermission("exam.marks_entry", "exam.manage"), validate({ params: psParams }), async (req, res) => {
    const sectionId = req.params.sectionId;
    await withTransaction(async (db) => {
        await db.query("SELECT id FROM exam_papers WHERE id = $1 FOR UPDATE", [req.params.id]);
        const { paper, allowed } = await paperForEntry(req, req.params.id, sectionId, db);
        if (!allowed) throw forbidden("You are not allocated to this subject and section");
        if (paper.exam_status !== "scheduled") throw badRequest("This exam is not open for marks entry");
        const missing = (await db.query(
            `SELECT st.student_code FROM students st LEFT JOIN exam_marks m ON m.paper_id = $1 AND m.student_id = st.id
              WHERE st.section_id = $2 AND st.status = 'active' AND m.id IS NULL ORDER BY st.student_code`,
            [paper.id, sectionId]
        )).rows;
        if (missing.length) throw badRequest(`Enter marks (or mark absent) for every student first. Missing: ${missing.slice(0, 5).map((m) => m.student_code).join(", ")}${missing.length > 5 ? "…" : ""}`);
        const ins = await db.query("INSERT INTO exam_mark_submissions (paper_id, section_id, submitted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [paper.id, sectionId, req.user.id]);
        if (!ins.rowCount) throw conflict("Marks are already submitted");
        await audit(req, { action: "exam.marks.submit", entity: "exam_paper", entityId: paper.id, after: { sectionId } }, db);
    });
    ok(res, { locked: true });
});

router.post(
    "/papers/:id/sections/:sectionId/unlock",
    requirePermission("exam.manage"),
    validate({ params: psParams, body: z.object({ reason: z.string().trim().min(5).max(500) }) }),
    async (req, res) => {
        const p = (await query("SELECT p.id, e.status FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = $1", [req.params.id])).rows[0];
        if (!p) throw notFound("Paper");
        if (p.status === "results_published") throw badRequest("Results are published; use individual corrections instead");
        const del = await query("DELETE FROM exam_mark_submissions WHERE paper_id = $1 AND section_id = $2 RETURNING *", [p.id, req.params.sectionId]);
        if (!del.rowCount) throw badRequest("Marks are not locked");
        await audit(req, { action: "exam.marks.unlock", entity: "exam_paper", entityId: p.id, before: del.rows[0], after: { reason: req.body.reason } });
        ok(res, { locked: false });
    }
);

// FR-EXAM-04: audited correction of a locked (or published) mark by the exam controller / admin.
router.post(
    "/marks/correct",
    requirePermission("exam.manage"),
    validate({ body: z.object({ paperId: id, studentId: id, marks: marksNum.nullable().optional(), absent: z.boolean().optional(), reason: z.string().trim().min(5).max(500) }) }),
    async (req, res) => {
        const b = req.body;
        const absent = !!b.absent;
        if (!absent && (b.marks === null || b.marks === undefined)) throw badRequest("Enter marks or mark the student absent");
        const out = await withTransaction(async (db) => {
            const paper = (await db.query("SELECT p.*, e.status AS exam_status, e.name AS exam_name FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE p.id = $1 FOR UPDATE OF p", [b.paperId])).rows[0];
            if (!paper) throw notFound("Paper");
            const st = (await db.query("SELECT id, user_id, section_id FROM students WHERE id = $1", [b.studentId])).rows[0];
            if (!st || !(await svc.paperSectionIds(db, paper.exam_id, paper.subject_id)).includes(st.section_id)) throw badRequest("The student does not sit this paper");
            if (!absent && b.marks > Number(paper.max_marks)) throw badRequest(`Marks cannot exceed ${Number(paper.max_marks)}`);
            const prev = (await db.query("SELECT * FROM exam_marks WHERE paper_id = $1 AND student_id = $2", [paper.id, st.id])).rows[0];
            const marks = absent ? null : b.marks;
            await db.query(
                `INSERT INTO exam_marks (paper_id, student_id, marks, is_absent, entered_by) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (paper_id, student_id) DO UPDATE SET marks = EXCLUDED.marks, is_absent = EXCLUDED.is_absent, entered_by = EXCLUDED.entered_by, updated_at = NOW()`,
                [paper.id, st.id, marks, absent, req.user.id]
            );
            await db.query(
                "INSERT INTO exam_marks_history (paper_id, student_id, old_marks, old_absent, new_marks, new_absent, kind, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6,'correction',$7,$8)",
                [paper.id, st.id, prev?.marks ?? null, prev ? prev.is_absent : null, marks, absent, b.reason, req.user.id]
            );
            await audit(req, { action: "exam.marks.correct", entity: "exam_marks", entityId: `${paper.id}:${st.id}`, before: prev || null, after: { marks, absent, reason: b.reason } }, db);
            return { paper, st, marks, absent };
        });
        if (out.paper.exam_status === "results_published")
            notifyUsers([out.st.user_id], { type: "exam", title: `Result updated: ${out.paper.exam_name}`, body: "A mark on your result was corrected.", link: `/examinations/${out.paper.exam_id}/results/${out.st.id}` });
        ok(res, { paperId: out.paper.id, studentId: out.st.id, marks: out.marks, absent: out.absent });
    }
);

router.get("/papers/:id/history", requirePermission(...STAFF_VIEW, "exam.marks_entry"), validate({ params: idParam, query: z.object({ studentId: id.optional() }) }), async (req, res) => {
    const p = (await query("SELECT * FROM exam_papers WHERE id = $1", [req.params.id])).rows[0];
    if (!p) throw notFound("Paper");
    // Non-managers only see history for students in sections they can see (not the whole paper).
    let visible = null;
    if (!svc.isManager(req)) {
        const sections = await svc.paperSectionIds({ query }, p.exam_id, p.subject_id);
        visible = await svc.visibleSectionIds(req);
        if (visible && !sections.some((s) => visible.includes(s))) throw forbidden();
    }
    const { rows } = await query(
        `SELECT h.*, st.student_code, su.full_name AS student_name, u.full_name AS changed_by_name
           FROM exam_marks_history h JOIN students st ON st.id = h.student_id JOIN users su ON su.id = st.user_id
           LEFT JOIN users u ON u.id = h.changed_by
          WHERE h.paper_id = $1 AND ($2::bigint IS NULL OR h.student_id = $2)
            AND ($3::bigint[] IS NULL OR st.section_id = ANY($3))
          ORDER BY h.changed_at DESC LIMIT 500`,
        [p.id, req.validQuery.studentId || null, visible]
    );
    ok(res, rows);
});

/* ===================== Results (FR-EXAM-03) ===================== */

router.post("/exams/:id/publish-results", requirePermission("exam.manage"), validate({ params: idParam }), async (req, res) => {
    const exam = await withTransaction(async (db) => {
        const exam = (await db.query("SELECT * FROM exams WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
        if (!exam) throw notFound("Exam");
        if (exam.status !== "scheduled") throw badRequest(exam.status === "draft" ? "Publish the schedule first" : "Results are already published");
        const pending = (await db.query(
            `SELECT sub.code, ${svc.SECTION_LABEL} AS section_label
               FROM exam_papers p JOIN exam_sections es ON es.exam_id = p.exam_id
               JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id
               JOIN subjects sub ON sub.id = p.subject_id JOIN sections sec ON sec.id = es.section_id JOIN courses c ON c.id = sec.course_id
               LEFT JOIN exam_mark_submissions ms ON ms.paper_id = p.id AND ms.section_id = es.section_id
              WHERE p.exam_id = $1 AND ms.paper_id IS NULL ORDER BY 1, 2`,
            [exam.id]
        )).rows;
        if (pending.length) throw badRequest(`Marks are not submitted for: ${pending.map((p) => `${p.code} ${p.section_label}`).join(", ")}`, pending.map((p) => ({ field: "pending", message: `${p.code} ${p.section_label}` })));
        await db.query("UPDATE exams SET status = 'results_published', results_published_at = NOW(), results_published_by = $2, updated_at = NOW() WHERE id = $1", [exam.id, req.user.id]);
        await audit(req, { action: "exam.results.publish", entity: "exam", entityId: exam.id }, db);
        return exam;
    });
    const sections = (await query("SELECT section_id FROM exam_sections WHERE exam_id = $1", [exam.id])).rows.map((r) => r.section_id);
    const audience = (await Promise.all(sections.map((s) => sectionAudience(s, { includeGuardians: true })))).flat();
    notifyUsers(audience, { type: "exam", title: `Results published: ${exam.name}`, link: "/examinations" });
    ok(res, { published: true });
});

router.get("/results/me", requirePermission("exam.read", "exam.manage"), validate({ query: z.object({ studentId: id.optional() }) }), async (req, res) => {
    const studentId = svc.selfStudent(req, req.validQuery.studentId);
    if (!studentId) throw forbidden("No student linked to this account");
    const exams = (await query(
        `SELECT e.* FROM exams e JOIN exam_sections es ON es.exam_id = e.id JOIN students st ON st.section_id = es.section_id AND st.id = $1
          WHERE e.status = 'results_published' ORDER BY e.results_published_at DESC`,
        [studentId]
    )).rows;
    const scale = await svc.gradeScale();
    const out = [];
    for (const e of exams) out.push({ exam: { id: e.id, name: e.name, type: e.type, publishedAt: e.results_published_at }, ...(await svc.studentResult(e, studentId, scale)) });
    ok(res, { studentId, results: out });
});

// Mark sheet for one student (printable).
router.get("/exams/:id/results/:studentId", requirePermission(...ALL), validate({ params: z.object({ id, studentId: id }) }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    const sid = req.params.studentId;
    const own = svc.selfStudent(req, sid) === sid;
    const staff = svc.has(req, ...STAFF_VIEW, "exam.marks_entry");
    if (!own && !staff) throw forbidden();
    if (!svc.isManager(req)) {
        if (own && !staff && exam.status !== "results_published") throw new AppError(403, "RESULTS_NOT_PUBLISHED", "Results have not been published yet");
        if (!own) {
            const st = (await query("SELECT section_id FROM students WHERE id = $1", [sid])).rows[0];
            if (!st) throw notFound("Student");
            await svc.assertSectionVisible(req, st.section_id);
        }
    }
    const student = await svc.studentInfo(sid);
    // A student who does not sit this exam has no mark sheet (never a blank "pass").
    if (!(await svc.studentPapers(exam.id, sid)).length) throw notFound("This student does not sit this exam; mark sheet");
    const inst = (await query("SELECT value FROM settings WHERE key = 'institution.name'")).rows[0]?.value || "Smart College";
    ok(res, {
        institution: inst,
        exam: { id: exam.id, name: exam.name, type: exam.type, status: exam.status, publishedAt: exam.results_published_at },
        student: { id: student.id, fullName: student.full_name, studentCode: student.student_code, admissionNo: student.admission_no, course: student.course_name, section: student.section_label, semester: student.semester },
        ...(await svc.studentResult(exam, sid)),
    });
});

/** Students of the exam visible to the caller, with their results. */
async function examResults(req, exam, sectionId) {
    const visible = await svc.visibleSectionIds(req);
    if (sectionId) await svc.assertSectionVisible(req, sectionId);
    const { rows: students } = await query(
        `SELECT st.id, st.student_code, u.full_name, st.section_id, ${svc.SECTION_LABEL} AS section_label
           FROM students st JOIN users u ON u.id = st.user_id JOIN exam_sections es ON es.section_id = st.section_id AND es.exam_id = $1
           JOIN sections sec ON sec.id = st.section_id JOIN courses c ON c.id = sec.course_id
          WHERE st.status = 'active' AND ($2::bigint IS NULL OR st.section_id = $2) AND ($3::bigint[] IS NULL OR st.section_id = ANY($3))
          ORDER BY section_label, st.student_code`,
        [exam.id, sectionId || null, visible]
    );
    const scale = await svc.gradeScale();
    const out = [];
    for (const s of students) out.push({ ...s, ...(await svc.studentResult(exam, s.id, scale)) });
    return out;
}

router.get("/exams/:id/results", requirePermission(...STAFF_VIEW), validate({ params: idParam, query: z.object({ sectionId: id.optional(), format: z.enum(["json", "csv"]).optional() }) }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    const rows = await examResults(req, exam, req.validQuery.sectionId);
    if (req.validQuery.format === "csv") {
        const codes = [...new Set(rows.flatMap((r) => r.subjects.map((s) => s.subjectCode)))];
        const flat = rows.map((r) => {
            const o = { student_code: r.student_code, full_name: r.full_name, section: r.section_label, total: r.total, max: r.maxTotal, percent: r.percent, sgpa: r.sgpa ?? "", result: r.result };
            for (const s of r.subjects) {
                o[`${s.subjectCode}_marks`] = s.absent ? "AB" : s.marks ?? "";
                o[`${s.subjectCode}_grade`] = s.grade ?? "";
            }
            return o;
        });
        const cols = [{ key: "student_code", label: "Student ID" }, { key: "full_name", label: "Name" }, { key: "section", label: "Section" },
            ...codes.flatMap((c) => [{ key: `${c}_marks`, label: `${c} marks` }, { key: `${c}_grade`, label: `${c} grade` }]),
            { key: "total", label: "Total" }, { key: "max", label: "Max" }, { key: "percent", label: "Percent" }, { key: "sgpa", label: "SGPA" }, { key: "result", label: "Result" }];
        return sendCsv(res, `results-exam-${exam.id}.csv`, flat, cols);
    }
    ok(res, rows);
});

router.get("/exams/:id/analysis", requirePermission(...STAFF_VIEW), validate({ params: idParam, query: z.object({ sectionId: id.optional(), format: z.enum(["json", "csv"]).optional() }) }), async (req, res) => {
    const exam = await svc.loadExam(req.params.id);
    const visible = await svc.visibleSectionIds(req);
    const sectionId = req.validQuery.sectionId || null;
    if (sectionId) await svc.assertSectionVisible(req, sectionId);
    const { rows: marks } = await query(
        `SELECT p.id AS paper_id, sub.code AS subject_code, sub.name AS subject_name, p.max_marks, p.pass_marks,
                st.section_id, ${svc.SECTION_LABEL} AS section_label, st.student_code, u.full_name, m.marks, m.is_absent
           FROM exam_papers p JOIN subjects sub ON sub.id = p.subject_id
           JOIN exam_sections es ON es.exam_id = p.exam_id
           JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id
           JOIN students st ON st.section_id = es.section_id AND st.status = 'active'
           JOIN users u ON u.id = st.user_id
           JOIN sections sec ON sec.id = st.section_id JOIN courses c ON c.id = sec.course_id
           LEFT JOIN exam_marks m ON m.paper_id = p.id AND m.student_id = st.id
          WHERE p.exam_id = $1 AND ($2::bigint IS NULL OR st.section_id = $2) AND ($3::bigint[] IS NULL OR st.section_id = ANY($3))`,
        [exam.id, sectionId, visible]
    );
    const groups = new Map();
    for (const r of marks) {
        const key = `${r.paper_id}:${r.section_id}`;
        if (!groups.has(key)) groups.set(key, { paperId: r.paper_id, subjectCode: r.subject_code, subjectName: r.subject_name, sectionId: r.section_id, sectionLabel: r.section_label, maxMarks: Number(r.max_marks), passMarks: Number(r.pass_marks), rows: [] });
        groups.get(key).rows.push(r);
    }
    const out = [...groups.values()].map((g) => {
        const appeared = g.rows.filter((r) => r.marks !== null && !r.is_absent);
        const passed = appeared.filter((r) => r.marks >= g.passMarks);
        const avg = appeared.length ? appeared.reduce((a, r) => a + r.marks, 0) / appeared.length : null;
        const top = [...appeared].sort((a, b) => b.marks - a.marks).slice(0, 3).map((r) => ({ studentCode: r.student_code, fullName: r.full_name, marks: r.marks }));
        return {
            paperId: g.paperId, subjectCode: g.subjectCode, subjectName: g.subjectName, sectionId: g.sectionId, sectionLabel: g.sectionLabel, maxMarks: g.maxMarks,
            students: g.rows.length, appeared: appeared.length, absent: g.rows.filter((r) => r.is_absent).length,
            pending: g.rows.filter((r) => r.marks === null && !r.is_absent).length, passed: passed.length,
            passPercent: appeared.length ? Math.round((1000 * passed.length) / appeared.length) / 10 : null,
            average: avg === null ? null : Math.round(avg * 100) / 100,
            highest: appeared.length ? Math.max(...appeared.map((r) => r.marks)) : null,
            topScorers: top,
        };
    }).sort((a, b) => a.subjectCode.localeCompare(b.subjectCode) || a.sectionLabel.localeCompare(b.sectionLabel));
    if (req.validQuery.format === "csv") {
        return sendCsv(res, `analysis-exam-${exam.id}.csv`, out.map((r) => ({ ...r, top: r.topScorers.map((t) => `${t.fullName} (${t.marks})`).join("; ") })), [
            { key: "subjectCode", label: "Subject" }, { key: "subjectName", label: "Subject name" }, { key: "sectionLabel", label: "Section" },
            { key: "students", label: "Students" }, { key: "appeared", label: "Appeared" }, { key: "absent", label: "Absent" }, { key: "passed", label: "Passed" },
            { key: "passPercent", label: "Pass %" }, { key: "average", label: "Average" }, { key: "highest", label: "Highest" }, { key: "maxMarks", label: "Max marks" },
            { key: "top", label: "Top scorers" },
        ]);
    }
    ok(res, out);
});

module.exports = {
    key: "examinations",
    name: "Examinations",
    description: "Exams, schedules, hall tickets, marks, grades and results",
    sortOrder: 61,
    basePath: "/examinations",
    router,
    permissions: [
        { key: "exam.read", description: "View own/child exam timetable, hall ticket and published results" },
        { key: "exam.marks_entry", description: "Enter marks for own allocated subjects; view invigilation duties" },
        { key: "exam.analysis", description: "View results and result analysis within scope" },
        { key: "exam.manage", description: "Create exams and schedules, publish, eligibility overrides, mark corrections" },
    ],
};
