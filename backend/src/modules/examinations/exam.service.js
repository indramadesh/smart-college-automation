// Examinations domain logic: visibility, clash detection, eligibility, grading and results.
const crypto = require("crypto");
const env = require("../../config/env");
const { query } = require("../../db");
const { forbidden, notFound } = require("../../core/errors");
const { getSetting } = require("../../core/settings");
const { isFeeCleared } = require("./hooks");

const EXAM_TYPES = ["internal_1", "internal_2", "midterm", "semester_end", "practical", "supplementary"];
const SECTION_LABEL = "c.code || '-S' || sec.semester || '-' || sec.name";

const has = (req, ...perms) => perms.some((p) => req.user.permissions.has(p));
const isManager = (req) => has(req, "exam.manage");

async function loadExam(examId, db = { query }) {
    const { rows } = await db.query("SELECT * FROM exams WHERE id = $1", [examId]);
    if (!rows[0]) throw notFound("Exam");
    return rows[0];
}

/**
 * Section ids the caller may see (null = everything).
 * Faculty: sections they teach; HOD: department sections; student/parent: own/children's section.
 */
async function visibleSectionIds(req) {
    const s = req.scope;
    if (s.all || isManager(req)) return null;
    const ids = new Set(s.sectionIds);
    if (s.departmentIds.length) {
        const { rows } = await query("SELECT sec.id FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE c.department_id = ANY($1)", [s.departmentIds]);
        rows.forEach((r) => ids.add(r.id));
    }
    const self = [s.studentId, ...s.childStudentIds].filter(Boolean);
    if (self.length) {
        const { rows } = await query("SELECT section_id FROM students WHERE id = ANY($1) AND section_id IS NOT NULL", [self]);
        rows.forEach((r) => ids.add(r.section_id));
    }
    return [...ids];
}

async function assertSectionVisible(req, sectionId) {
    const ids = await visibleSectionIds(req);
    if (ids && !ids.includes(Number(sectionId))) throw forbidden("You do not have access to this section");
}

/** Student targeted by a self-service request (student = self, parent = a linked child). */
function selfStudent(req, requested) {
    const s = req.scope;
    if (requested) {
        if (requested === s.studentId || s.childStudentIds.includes(requested)) return requested;
        return null;
    }
    return s.studentId || s.childStudentIds[0] || null;
}

/** Sections (of the exam) that sit a given subject's paper. */
async function paperSectionIds(db, examId, subjectId) {
    const { rows } = await db.query(
        `SELECT es.section_id FROM exam_sections es
           JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = $2
          WHERE es.exam_id = $1 ORDER BY es.section_id`,
        [examId, subjectId]
    );
    return rows.map((r) => r.section_id);
}

/**
 * Clash detection for a paper slot (against every other paper of every exam):
 *  - a section cannot sit two overlapping papers
 *  - a room cannot host two overlapping papers
 *  - an invigilator cannot be in two rooms at once
 * Returns an array of human-readable clash messages (empty = OK).
 */
async function findClashes(db, { examId, paperId = null, subjectId, examDate, startTime, endTime, rooms = [] }) {
    const clashes = [];
    const overlap = "p.exam_date = $1 AND p.start_time < $3::time AND $2::time < p.end_time AND ($4::bigint IS NULL OR p.id <> $4)";
    const base = [examDate, startTime, endTime, paperId];

    const sections = await paperSectionIds(db, examId, subjectId);
    if (sections.length) {
        const { rows } = await db.query(
            `SELECT DISTINCT e.name AS exam_name, sub.code AS subject_code, ${SECTION_LABEL} AS section_label,
                    to_char(p.start_time, 'HH24:MI') AS st, to_char(p.end_time, 'HH24:MI') AS et
               FROM exam_papers p
               JOIN exams e ON e.id = p.exam_id
               JOIN subjects sub ON sub.id = p.subject_id
               JOIN exam_sections es ON es.exam_id = p.exam_id
               JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = p.subject_id
               JOIN sections sec ON sec.id = es.section_id JOIN courses c ON c.id = sec.course_id
              WHERE ${overlap} AND es.section_id = ANY($5)`,
            [...base, sections]
        );
        for (const r of rows) clashes.push(`Section ${r.section_label} already sits ${r.subject_code} (${r.exam_name}) ${r.st}-${r.et}`);
    }

    const roomIds = rooms.map((r) => r.classroomId);
    const invigilators = rooms.map((r) => r.invigilatorId).filter(Boolean);
    if (new Set(roomIds).size !== roomIds.length) clashes.push("The same room is listed twice");
    if (new Set(invigilators).size !== invigilators.length) clashes.push("The same invigilator is assigned to two rooms of this paper");

    if (roomIds.length) {
        const { rows } = await db.query(
            `SELECT cr.name AS room, e.name AS exam_name, sub.code AS subject_code,
                    to_char(p.start_time, 'HH24:MI') AS st, to_char(p.end_time, 'HH24:MI') AS et
               FROM exam_paper_rooms r JOIN exam_papers p ON p.id = r.paper_id
               JOIN exams e ON e.id = p.exam_id JOIN subjects sub ON sub.id = p.subject_id
               JOIN classrooms cr ON cr.id = r.classroom_id
              WHERE ${overlap} AND r.classroom_id = ANY($5)`,
            [...base, roomIds]
        );
        for (const r of rows) clashes.push(`Room ${r.room} is already booked for ${r.subject_code} (${r.exam_name}) ${r.st}-${r.et}`);
    }
    if (invigilators.length) {
        const { rows } = await db.query(
            `SELECT u.full_name, cr.name AS room, sub.code AS subject_code,
                    to_char(p.start_time, 'HH24:MI') AS st, to_char(p.end_time, 'HH24:MI') AS et
               FROM exam_paper_rooms r JOIN exam_papers p ON p.id = r.paper_id
               JOIN subjects sub ON sub.id = p.subject_id JOIN classrooms cr ON cr.id = r.classroom_id
               JOIN faculty f ON f.id = r.invigilator_id JOIN users u ON u.id = f.user_id
              WHERE ${overlap} AND r.invigilator_id = ANY($5)`,
            [...base, invigilators]
        );
        for (const r of rows) clashes.push(`${r.full_name} is already invigilating ${r.subject_code} in ${r.room} ${r.st}-${r.et}`);
    }
    return clashes;
}

/** Re-check every paper of an exam (used before publishing the schedule). */
async function scheduleClashes(db, examId) {
    const { rows: papers } = await db.query(
        `SELECT p.*, sub.code AS subject_code,
                COALESCE(json_agg(json_build_object('classroomId', r.classroom_id, 'invigilatorId', r.invigilator_id))
                         FILTER (WHERE r.id IS NOT NULL), '[]') AS rooms
           FROM exam_papers p JOIN subjects sub ON sub.id = p.subject_id
           LEFT JOIN exam_paper_rooms r ON r.paper_id = p.id
          WHERE p.exam_id = $1 GROUP BY p.id, sub.code`,
        [examId]
    );
    const out = [];
    for (const p of papers) {
        const c = await findClashes(db, {
            examId, paperId: p.id, subjectId: p.subject_id, examDate: p.exam_date,
            startTime: p.start_time, endTime: p.end_time, rooms: p.rooms,
        });
        c.forEach((m) => out.push(`${p.subject_code}: ${m}`));
        if (!(await paperSectionIds(db, examId, p.subject_id)).length) out.push(`${p.subject_code}: no section in this exam takes this subject`);
    }
    return { papers, clashes: out };
}

/** Papers a student sits in an exam (their section must be in the exam and allocated the subject). */
async function studentPapers(examId, studentId) {
    const { rows } = await query(
        `SELECT p.id, p.subject_id, sub.code AS subject_code, sub.name AS subject_name, sub.credits, sub.type AS subject_type,
                p.exam_date, to_char(p.start_time, 'HH24:MI') AS start_time, to_char(p.end_time, 'HH24:MI') AS end_time,
                p.max_marks, p.pass_marks,
                (SELECT string_agg(cr.name, ', ' ORDER BY cr.name) FROM exam_paper_rooms r JOIN classrooms cr ON cr.id = r.classroom_id
                  WHERE r.paper_id = p.id AND (r.section_id = st.section_id OR r.section_id IS NULL)) AS rooms
           FROM students st
           JOIN exam_sections es ON es.section_id = st.section_id AND es.exam_id = $1
           JOIN exam_papers p ON p.exam_id = $1
           JOIN subject_allocations sa ON sa.section_id = st.section_id AND sa.subject_id = p.subject_id
           JOIN subjects sub ON sub.id = p.subject_id
          WHERE st.id = $2
          ORDER BY p.exam_date, p.start_time`,
        [examId, studentId]
    );
    return rows;
}

/** Attendance % per subject for a student (read-only use of the attendance tables). */
async function attendanceBySubject(studentId) {
    const { rows } = await query(
        `SELECT ses.subject_id,
                COUNT(*) FILTER (WHERE ar.status <> 'excused') AS total,
                ROUND(100.0 * COUNT(*) FILTER (WHERE ar.status IN ('present','late'))
                      / NULLIF(COUNT(*) FILTER (WHERE ar.status <> 'excused'), 0), 1) AS percent
           FROM attendance_records ar JOIN attendance_sessions ses ON ses.id = ar.session_id
          WHERE ar.student_id = $1 GROUP BY ses.subject_id`,
        [studentId]
    );
    return new Map(rows.map((r) => [r.subject_id, r]));
}

/**
 * Hall-ticket eligibility: attendance in each subject >= threshold, fees cleared (hook),
 * unless an admin override exists for the student.
 */
async function eligibility(examId, studentId, papers) {
    papers = papers || (await studentPapers(examId, studentId));
    const threshold = Number(await getSetting("attendance.threshold_percent"));
    const att = await attendanceBySubject(studentId);
    const subjects = papers.map((p) => {
        const a = att.get(p.subject_id);
        const percent = a ? a.percent : null;
        return { paperId: p.id, subjectId: p.subject_id, subjectCode: p.subject_code, attendancePercent: percent, eligible: percent === null || percent >= threshold };
    });
    const feeCleared = await isFeeCleared(studentId);
    const override = (await query("SELECT eligible, reason, set_at FROM exam_eligibility_overrides WHERE exam_id = $1 AND student_id = $2", [examId, studentId])).rows[0] || null;
    const computed = feeCleared && subjects.every((s) => s.eligible);
    return { threshold, feeCleared, subjects, override, computedEligible: computed, eligible: override ? override.eligible : computed };
}

/* ---------- Hall ticket verification code (HMAC-signed, not time-limited) ---------- */
const HT_PREFIX = "SCMH1";
const htSig = (examId, studentId) => crypto.createHmac("sha256", env.qrSecret).update(`hallticket.${examId}.${studentId}`).digest("base64url").slice(0, 22);
const hallTicketCode = (examId, studentId) => `${HT_PREFIX}.${examId}.${studentId}.${htSig(examId, studentId)}`;
function verifyHallTicketCode(code) {
    const parts = String(code || "").trim().split(".");
    if (parts.length !== 4 || parts[0] !== HT_PREFIX) return null;
    const examId = Number(parts[1]);
    const studentId = Number(parts[2]);
    if (!Number.isSafeInteger(examId) || !Number.isSafeInteger(studentId)) return null;
    const a = Buffer.from(htSig(examId, studentId));
    const b = Buffer.from(parts[3]);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { examId, studentId };
}

/* ---------- Grading ---------- */
async function gradeScale(db = { query }) {
    return (await db.query("SELECT grade, min_percent, grade_point, is_pass FROM exam_grade_scale ORDER BY min_percent DESC")).rows;
}

/** Grade one paper. Pass requires marks >= pass marks; the grade comes from the percentage. */
function gradePaper(scale, { marks, isAbsent, maxMarks, passMarks }) {
    if (isAbsent) return { grade: "AB", gradePoint: 0, passed: false, percent: 0 };
    if (marks === null || marks === undefined) return { grade: null, gradePoint: null, passed: null, percent: null };
    const percent = Math.round((10000 * marks) / maxMarks) / 100;
    const passed = marks >= passMarks;
    const failGrade = [...scale].reverse().find((g) => !g.is_pass) || scale[scale.length - 1];
    const lowestPass = [...scale].reverse().find((g) => g.is_pass);
    let g = scale.find((x) => percent >= Number(x.min_percent)) || failGrade;
    if (!passed) g = failGrade;
    else if (!g.is_pass && lowestPass) g = lowestPass;
    return { grade: g.grade, gradePoint: Number(g.grade_point), passed, percent };
}

/** Full result of a student in an exam (mark sheet). */
async function studentResult(exam, studentId, scale) {
    scale = scale || (await gradeScale());
    const papers = await studentPapers(exam.id, studentId);
    const marks = (await query("SELECT paper_id, marks, is_absent FROM exam_marks WHERE student_id = $1 AND paper_id = ANY($2)", [studentId, papers.map((p) => p.id)])).rows;
    const byPaper = new Map(marks.map((m) => [m.paper_id, m]));
    let total = 0, max = 0, creditSum = 0, pointSum = 0, pending = false, allPassed = true;
    const subjects = papers.map((p) => {
        const m = byPaper.get(p.id);
        const g = gradePaper(scale, { marks: m?.marks ?? null, isAbsent: !!m?.is_absent, maxMarks: Number(p.max_marks), passMarks: Number(p.pass_marks) });
        if (!m) pending = true;
        else {
            total += m.marks || 0;
            max += Number(p.max_marks);
            creditSum += p.credits;
            pointSum += p.credits * g.gradePoint;
            if (!g.passed) allPassed = false;
        }
        return {
            paperId: p.id, subjectId: p.subject_id, subjectCode: p.subject_code, subjectName: p.subject_name, credits: p.credits,
            examDate: p.exam_date, maxMarks: Number(p.max_marks), passMarks: Number(p.pass_marks),
            marks: m ? m.marks : null, absent: !!m?.is_absent, ...g,
        };
    });
    const sgpa = exam.type === "semester_end" && creditSum && !pending ? Math.round((100 * pointSum) / creditSum) / 100 : null;
    return {
        subjects,
        total: Math.round(total * 100) / 100,
        maxTotal: max,
        percent: max ? Math.round((10000 * total) / max) / 100 : null,
        sgpa,
        result: pending ? "pending" : allPassed ? "pass" : "fail",
    };
}

async function studentInfo(studentId) {
    const { rows } = await query(
        `SELECT st.id, st.student_code, st.admission_no, st.user_id, st.section_id, u.full_name, u.email,
                d.name AS department_name, c.name AS course_name, ${SECTION_LABEL} AS section_label, sec.semester
           FROM students st JOIN users u ON u.id = st.user_id JOIN departments d ON d.id = st.department_id
           JOIN courses c ON c.id = st.course_id LEFT JOIN sections sec ON sec.id = st.section_id
          WHERE st.id = $1`,
        [studentId]
    );
    if (!rows[0]) throw notFound("Student");
    return rows[0];
}

module.exports = {
    EXAM_TYPES, SECTION_LABEL, has, isManager, loadExam, visibleSectionIds, assertSectionVisible, selfStudent, paperSectionIds,
    findClashes, scheduleClashes, studentPapers, eligibility, hallTicketCode, verifyHallTicketCode, gradeScale, gradePaper,
    studentResult, studentInfo,
};
