// Examinations module tests (in-process app with only auth + examinations mounted).
// Run: node --test --test-concurrency=1 tests/examinations.test.js
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const exams = require("../src/modules/examinations");
const svc = require("../src/modules/examinations/exam.service");

const PASSWORD = "Password@123";
const GRANTS = {
    super_admin: ["exam.read", "exam.marks_entry", "exam.analysis", "exam.manage"],
    admin: ["exam.manage", "exam.analysis"],
    exam_controller: ["exam.manage", "exam.analysis", "exam.read"],
    principal: ["exam.analysis"],
    hod: ["exam.analysis", "exam.marks_entry"],
    faculty: ["exam.marks_entry", "exam.analysis"],
    student: ["exam.read"],
    parent: ["exam.read"],
};
// Far-future dates so tests never collide with demo schedules.
const DAY = "2031-03-10";

let server, base;
const createdExams = [];
const shortageSessions = [];
const startedAt = new Date();

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, body: json };
}

const tokens = {};
async function login(email) {
    if (tokens[email]) return tokens[email];
    const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
    tokens[email] = r.body.data.accessToken;
    return tokens[email];
}

const facultyId = async (email) => (await query("SELECT f.id FROM faculty f JOIN users u ON u.id = f.user_id WHERE u.email = $1", [email])).rows[0].id;
const classroomId = async (name) => (await query("SELECT id FROM classrooms WHERE name = $1", [name])).rows[0].id;
const subjectId = async (code) => (await query("SELECT id FROM subjects WHERE code = $1", [code])).rows[0].id;
const sectionId = async (course, name) =>
    (await query("SELECT sec.id FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE c.code = $1 AND sec.semester = 3 AND sec.name = $2", [course, name])).rows[0].id;

let ids = {};

before(async () => {
    await query("INSERT INTO roles (key, name, is_system) VALUES ('exam_controller', 'Controller of Examinations', TRUE) ON CONFLICT (key) DO NOTHING");
    for (const p of exams.permissions)
        await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, 'examinations', $2) ON CONFLICT (key) DO NOTHING", [p.key, p.description]);
    for (const [role, perms] of Object.entries(GRANTS))
        await query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING", [role, perms]);
    invalidateRoleCache();

    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", require("../src/modules/auth").router);
    app.use("/api/v1/examinations", authenticate, exams.router);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;

    ids = {
        year: (await query("SELECT id FROM academic_years WHERE is_current")).rows[0].id,
        secA: await sectionId("BTCSE", "A"),
        secB: await sectionId("BTCSE", "B"),
        secE: await sectionId("BTECE", "A"),
        cs301: await subjectId("CS301"),
        cs302: await subjectId("CS302"),
        ec301: await subjectId("EC301"),
        cr101: await classroomId("CR-101"),
        cr102: await classroomId("CR-102"),
        cr201: await classroomId("CR-201"),
        priya: await facultyId("priya@college.edu"),
        kiran: await facultyId("kiran@college.edu"),
        hodEce: await facultyId("hod.ece@college.edu"),
        student1: (await query("SELECT s.id FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = 'student1@college.edu'")).rows[0].id,
    };
});

after(async () => {
    await new Promise((r) => setTimeout(r, 300)); // let fire-and-forget notifications finish
    if (createdExams.length) await query("DELETE FROM exams WHERE id = ANY($1)", [createdExams]);
    if (shortageSessions.length) await query("DELETE FROM attendance_sessions WHERE id = ANY($1)", [shortageSessions]);
    await query("DELETE FROM notifications WHERE type = 'exam' AND created_at >= $1", [startedAt]);
    server.close();
    await pool.end();
});

test("grading: grade scale, pass marks and absent", async () => {
    const scale = await svc.gradeScale();
    assert.equal(svc.gradePaper(scale, { marks: 95, maxMarks: 100, passMarks: 40 }).grade, "O");
    assert.equal(svc.gradePaper(scale, { marks: 20, maxMarks: 25, passMarks: 10 }).grade, "A+");
    const f = svc.gradePaper(scale, { marks: 39, maxMarks: 100, passMarks: 40 });
    assert.equal(f.grade, "F");
    assert.equal(f.passed, false);
    assert.equal(svc.gradePaper(scale, { isAbsent: true, maxMarks: 100, passMarks: 40 }).grade, "AB");
    // Pass marks met but percentage below the lowest passing band -> lowest passing grade.
    const p = svc.gradePaper(scale, { marks: 35, maxMarks: 100, passMarks: 35 });
    assert.equal(p.passed, true);
    assert.equal(p.grade, "P");
});

test("exam lifecycle: clash detection, marks entry rules, lock + audited correction, results visibility", async () => {
    const admin = await login("admin@college.edu");
    const ravi = await login("ravi@college.edu");
    const priya = await login("priya@college.edu");
    const student = await login("student1@college.edu");
    const parent = await login("parent@college.edu");
    const hod = await login("hod.cse@college.edu");

    // Non-managers cannot create exams.
    assert.equal((await call("POST", "/examinations/exams", { token: ravi, body: { name: "x", type: "midterm", academicYearId: ids.year, sectionIds: [ids.secA] } })).status, 403);

    const e1 = await call("POST", "/examinations/exams", { token: admin, body: { name: "TEST Internal 2", type: "internal_2", academicYearId: ids.year, sectionIds: [ids.secA, ids.secB] } });
    assert.equal(e1.status, 201, JSON.stringify(e1.body));
    const examId = e1.body.data.id;
    createdExams.push(examId);

    const p1 = await call("POST", `/examinations/exams/${examId}/papers`, {
        token: admin,
        body: {
            subjectId: ids.cs301, examDate: DAY, startTime: "09:00", endTime: "10:00", maxMarks: 25, passMarks: 10,
            rooms: [{ classroomId: ids.cr101, invigilatorId: ids.priya, sectionId: ids.secA }, { classroomId: ids.cr102, invigilatorId: ids.kiran, sectionId: ids.secB }],
        },
    });
    assert.equal(p1.status, 201, JSON.stringify(p1.body));
    const paperId = p1.body.data.id;

    // Invalid paper: pass > max
    assert.equal((await call("POST", `/examinations/exams/${examId}/papers`, { token: admin, body: { subjectId: ids.cs302, examDate: DAY, startTime: "11:00", endTime: "12:00", maxMarks: 25, passMarks: 30 } })).status, 400);
    // Section clash: CS302 overlaps CS301 for the same sections.
    const sc = await call("POST", `/examinations/exams/${examId}/papers`, { token: admin, body: { subjectId: ids.cs302, examDate: DAY, startTime: "09:30", endTime: "10:30", maxMarks: 25, passMarks: 10 } });
    assert.equal(sc.status, 409);
    assert.equal(sc.body.error.code, "SCHEDULE_CLASH");
    assert.match(sc.body.error.message, /Section/);

    // Another exam for ECE on the same slot: room + invigilator clashes.
    const e2 = await call("POST", "/examinations/exams", { token: admin, body: { name: "TEST ECE Practical", type: "practical", academicYearId: ids.year, courseIds: [(await query("SELECT course_id FROM sections WHERE id = $1", [ids.secE])).rows[0].course_id], semester: 3 } });
    assert.equal(e2.status, 201, JSON.stringify(e2.body));
    createdExams.push(e2.body.data.id);
    const ecePaper = (rooms) => call("POST", `/examinations/exams/${e2.body.data.id}/papers`, { token: admin, body: { subjectId: ids.ec301, examDate: DAY, startTime: "09:30", endTime: "11:00", maxMarks: 50, passMarks: 20, rooms } });
    const roomClash = await ecePaper([{ classroomId: ids.cr101, invigilatorId: ids.hodEce }]);
    assert.equal(roomClash.status, 409);
    assert.match(roomClash.body.error.message, /Room CR-101/);
    const invClash = await ecePaper([{ classroomId: ids.cr201, invigilatorId: ids.priya }]);
    assert.equal(invClash.status, 409);
    assert.match(invClash.body.error.message, /invigilating/);
    assert.equal((await ecePaper([{ classroomId: ids.cr201, invigilatorId: ids.hodEce }])).status, 201);
    // A subject no section in the exam takes.
    assert.equal((await call("POST", `/examinations/exams/${e2.body.data.id}/papers`, { token: admin, body: { subjectId: ids.cs302, examDate: "2031-03-12", startTime: "09:00", endTime: "10:00", maxMarks: 25, passMarks: 10 } })).status, 400);

    // Draft exams are invisible to students; marks entry not open yet.
    assert.equal((await call("GET", `/examinations/exams/${examId}`, { token: student })).status, 404);
    const roster = await call("GET", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi });
    assert.equal(roster.status, 200, JSON.stringify(roster.body));
    const students = roster.body.data.students;
    assert.ok(students.length >= 2);
    assert.equal((await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries: [{ studentId: students[0].student_id, marks: 10 }] } })).status, 400);

    // Publish the schedule.
    const pub = await call("POST", `/examinations/exams/${examId}/publish-schedule`, { token: admin });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));

    // Student + parent timetables; faculty invigilation duty.
    const mySched = await call("GET", "/examinations/schedule/me", { token: student });
    assert.equal(mySched.status, 200);
    const mine = mySched.body.data.exams.find((e) => e.id === examId);
    assert.ok(mine && mine.papers.some((p) => p.subject_code === "CS301" && p.rooms === "CR-101"));
    assert.ok((await call("GET", "/examinations/schedule/me", { token: parent })).body.data.exams.some((e) => e.id === examId));
    const duty = await call("GET", "/examinations/invigilation/me", { token: priya });
    assert.ok(duty.body.data.some((d) => d.exam_id === examId && d.room === "CR-101"));

    // Marks cannot be entered before the paper is written…
    const beforeExam = await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries: [{ studentId: students[0].student_id, marks: 20 }] } });
    assert.equal(beforeExam.status, 400);
    assert.match(beforeExam.body.error.message, /marks can be entered from that day/);
    // …so move this exam's papers to today for the rest of the flow.
    await query("UPDATE exam_papers SET exam_date = CURRENT_DATE WHERE exam_id = $1", [examId]);

    // Marks validation: > max rejected, other faculty forbidden.
    const over = await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries: [{ studentId: students[0].student_id, marks: 26 }] } });
    assert.equal(over.status, 400);
    assert.match(over.body.error.message, /exceed 25/);
    assert.equal((await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: priya, body: { entries: [{ studentId: students[0].student_id, marks: 20 }] } })).status, 403);
    assert.equal((await call("GET", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: student })).status, 403);
    // Student from another section is rejected.
    const otherSec = (await query("SELECT id FROM students WHERE section_id = $1 LIMIT 1", [ids.secB])).rows[0].id;
    assert.equal((await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries: [{ studentId: otherSec, marks: 5 }] } })).status, 400);

    // Bulk entry (student1 = 18, one absent, rest 5..).
    const entries = students.map((s, i) => (s.student_id === ids.student1 ? { studentId: s.student_id, marks: 18 } : i === 1 ? { studentId: s.student_id, absent: true } : { studentId: s.student_id, marks: 5 + (i % 15) }));
    const saved = await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.saved, students.length);

    // Results hidden before publish.
    const early = await call("GET", `/examinations/exams/${examId}/results/${ids.student1}`, { token: student });
    assert.equal(early.status, 403);
    assert.equal(early.body.error.code, "RESULTS_NOT_PUBLISHED");
    assert.ok(!(await call("GET", "/examinations/results/me", { token: student })).body.data.results.some((r) => r.exam.id === examId));

    // Submit -> locked; faculty can no longer edit.
    assert.equal((await call("POST", `/examinations/papers/${paperId}/sections/${ids.secA}/submit`, { token: ravi })).status, 200);
    const locked = await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secA}/marks`, { token: ravi, body: { entries: [{ studentId: ids.student1, marks: 25 }] } });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.error.code, "MARKS_LOCKED");

    // Correction: faculty forbidden; controller needs a reason; audited + history.
    assert.equal((await call("POST", "/examinations/marks/correct", { token: ravi, body: { paperId, studentId: ids.student1, marks: 20, reason: "Re-evaluation" } })).status, 403);
    assert.equal((await call("POST", "/examinations/marks/correct", { token: admin, body: { paperId, studentId: ids.student1, marks: 20 } })).status, 400);
    assert.equal((await call("POST", "/examinations/marks/correct", { token: admin, body: { paperId, studentId: ids.student1, marks: 30, reason: "Re-evaluation" } })).status, 400);
    const corr = await call("POST", "/examinations/marks/correct", { token: admin, body: { paperId, studentId: ids.student1, marks: 20, reason: "Re-evaluation totalling error" } });
    assert.equal(corr.status, 200, JSON.stringify(corr.body));
    const hist = await call("GET", `/examinations/papers/${paperId}/history?studentId=${ids.student1}`, { token: admin });
    const c = hist.body.data.find((h) => h.kind === "correction");
    assert.ok(c);
    assert.equal(c.old_marks, 18);
    assert.equal(c.new_marks, 20);
    assert.equal(c.reason, "Re-evaluation totalling error");
    const auditRow = await query("SELECT 1 FROM audit_logs WHERE action = 'exam.marks.correct' AND entity_id = $1", [`${paperId}:${ids.student1}`]);
    assert.equal(auditRow.rowCount, 1);

    // Cannot publish results while section B is pending.
    const pending = await call("POST", `/examinations/exams/${examId}/publish-results`, { token: admin });
    assert.equal(pending.status, 400);
    assert.match(pending.body.error.message, /CS301/);
    const rosterB = (await call("GET", `/examinations/papers/${paperId}/sections/${ids.secB}/marks`, { token: ravi })).body.data.students;
    assert.equal((await call("PUT", `/examinations/papers/${paperId}/sections/${ids.secB}/marks`, { token: ravi, body: { entries: rosterB.map((s, i) => ({ studentId: s.student_id, marks: 8 + i })) } })).status, 200);
    assert.equal((await call("POST", `/examinations/papers/${paperId}/sections/${ids.secB}/submit`, { token: ravi })).status, 200);
    assert.equal((await call("POST", `/examinations/exams/${examId}/publish-results`, { token: admin })).status, 200);

    // Now visible to student and parent, with grade.
    const sheet = await call("GET", `/examinations/exams/${examId}/results/${ids.student1}`, { token: student });
    assert.equal(sheet.status, 200);
    const cs = sheet.body.data.subjects.find((s) => s.subjectCode === "CS301");
    assert.equal(cs.marks, 20);
    assert.equal(cs.grade, "A+");
    assert.equal(sheet.body.data.result, "pass");
    assert.equal(sheet.body.data.sgpa, null); // only for semester_end
    assert.equal((await call("GET", `/examinations/exams/${examId}/results/${ids.student1}`, { token: parent })).status, 200);
    // A student cannot see another student's mark sheet.
    const s2 = (await query("SELECT id FROM students WHERE section_id = $1 AND id <> $2 LIMIT 1", [ids.secA, ids.student1])).rows[0].id;
    assert.equal((await call("GET", `/examinations/exams/${examId}/results/${s2}`, { token: student })).status, 403);
    assert.ok((await call("GET", "/examinations/results/me", { token: student })).body.data.results.some((r) => r.exam.id === examId));

    // Analysis for HOD + CSV export.
    const an = await call("GET", `/examinations/exams/${examId}/analysis`, { token: hod });
    assert.equal(an.status, 200);
    const rowA = an.body.data.find((r) => r.sectionId === ids.secA);
    assert.equal(rowA.absent, 1);
    assert.equal(rowA.highest, 20);
    assert.ok(rowA.passPercent > 0);
    assert.equal(rowA.topScorers[0].marks, 20);
    const csv = await call("GET", `/examinations/exams/${examId}/analysis?format=csv`, { token: hod });
    assert.equal(csv.status, 200);
    assert.match(csv.body, /^Subject,Subject name,Section/);
    assert.equal((await call("GET", `/examinations/exams/${examId}/analysis`, { token: student })).status, 403);
});

test("hall tickets: attendance eligibility, override with reason, signed QR verification", async () => {
    const admin = await login("admin@college.edu");
    const ravi = await login("ravi@college.edu");
    const student = await login("student1@college.edu");
    const e = await call("POST", "/examinations/exams", { token: admin, body: { name: "TEST Semester End", type: "semester_end", academicYearId: ids.year, sectionIds: [ids.secA] } });
    const examId = e.body.data.id;
    createdExams.push(examId);
    assert.equal((await call("POST", `/examinations/exams/${examId}/papers`, { token: admin, body: { subjectId: ids.cs301, examDate: "2031-04-01", startTime: "10:00", endTime: "13:00", maxMarks: 100, passMarks: 40, rooms: [{ classroomId: ids.cr201 }] } })).status, 201);
    assert.equal((await call("GET", `/examinations/exams/${examId}/hall-ticket`, { token: student })).status, 400); // draft
    assert.equal((await call("POST", `/examinations/exams/${examId}/publish-schedule`, { token: admin })).status, 200);

    const ht = await call("GET", `/examinations/exams/${examId}/hall-ticket`, { token: student });
    assert.equal(ht.status, 200, JSON.stringify(ht.body));
    assert.equal(ht.body.data.student.id, ids.student1);
    assert.ok(ht.body.data.qr.startsWith("data:image/png"));
    assert.equal(ht.body.data.papers.length, 1);
    assert.equal(typeof ht.body.data.eligibility.eligible, "boolean");
    // Another student's hall ticket is not reachable by a student.
    const s2 = (await query("SELECT id FROM students WHERE section_id = $1 AND id <> $2 LIMIT 1", [ids.secA, ids.student1])).rows[0].id;
    assert.equal((await call("GET", `/examinations/exams/${examId}/hall-ticket?studentId=${s2}`, { token: student })).status, 403);

    // Verification by invigilating faculty; forged code rejected.
    const v = await call("GET", `/examinations/hall-tickets/verify?code=${encodeURIComponent(ht.body.data.code)}`, { token: ravi });
    assert.equal(v.status, 200);
    assert.equal(v.body.data.student.id, ids.student1);
    const forged = ht.body.data.code.replace(`.${ids.student1}.`, `.${s2}.`);
    assert.equal((await call("GET", `/examinations/hall-tickets/verify?code=${encodeURIComponent(forged)}`, { token: ravi })).status, 400);

    // Eligibility list + override (reason required, audited).
    const list = await call("GET", `/examinations/exams/${examId}/eligibility`, { token: admin });
    assert.equal(list.status, 200);
    assert.ok(list.body.data.some((r) => r.id === ids.student1));
    assert.equal((await call("PUT", `/examinations/exams/${examId}/eligibility/${ids.student1}`, { token: admin, body: { eligible: false } })).status, 400);
    const ov = await call("PUT", `/examinations/exams/${examId}/eligibility/${ids.student1}`, { token: admin, body: { eligible: false, reason: "Disciplinary hold" } });
    assert.equal(ov.status, 200);
    assert.equal(ov.body.data.eligible, false);
    assert.equal((await call("GET", `/examinations/exams/${examId}/hall-ticket`, { token: student })).body.data.eligibility.eligible, false);
    assert.equal((await query("SELECT 1 FROM audit_logs WHERE action = 'exam.eligibility.override' AND entity_id = $1", [`${examId}:${ids.student1}`])).rowCount, 1);
    assert.equal((await call("PUT", `/examinations/exams/${examId}/eligibility/${ids.student1}`, { token: student, body: { eligible: true, reason: "please let me" } })).status, 403);

    // Remove the override, then push student1's CS301 attendance below the threshold: the subject is flagged.
    assert.equal((await call("PUT", `/examinations/exams/${examId}/eligibility/${ids.student1}`, { token: admin, body: { eligible: null, reason: "Hold lifted" } })).status, 200);
    const threshold = (await svc.eligibility(examId, ids.student1)).threshold;
    const cur = (await query(
        `SELECT COUNT(*) FILTER (WHERE ar.status <> 'excused') AS total, COUNT(*) FILTER (WHERE ar.status IN ('present','late')) AS attended
           FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id WHERE ar.student_id = $1 AND s.subject_id = $2`,
        [ids.student1, ids.cs301]
    )).rows[0];
    const need = Math.max(1, Math.ceil(cur.attended / (threshold / 100) - cur.total) + 1);
    const alloc = (await query("SELECT id, faculty_id FROM subject_allocations WHERE subject_id = $1 AND section_id = $2", [ids.cs301, ids.secA])).rows[0];
    const adminUser = (await query("SELECT id FROM users WHERE email = 'admin@college.edu'")).rows[0].id;
    const { rows: sess } = await query(
        `INSERT INTO attendance_sessions (allocation_id, subject_id, section_id, faculty_id, started_by, started_at, expires_at, closed_at, status, qr_secret, topic)
         SELECT $1, $2, $3, $4, $5, NOW() - make_interval(days => 400 + g), NOW() - make_interval(days => 400 + g), NOW() - make_interval(days => 400 + g), 'closed', 'test', 'EXAMTEST'
           FROM generate_series(1, $6::int) g RETURNING id`,
        [alloc.id, ids.cs301, ids.secA, alloc.faculty_id, adminUser, need]
    );
    shortageSessions.push(...sess.map((s) => s.id));
    await query("INSERT INTO attendance_records (session_id, student_id, status, method) SELECT unnest($1::bigint[]), $2, 'absent', 'manual'", [shortageSessions, ids.student1]);
    const ht2 = await call("GET", `/examinations/exams/${examId}/hall-ticket`, { token: student });
    const cs = ht2.body.data.papers.find((p) => p.subject_code === "CS301");
    assert.equal(cs.eligible, false, `attendance ${cs.attendancePercent}% vs ${threshold}%`);
    assert.equal(ht2.body.data.eligibility.eligible, false);
    // Admin override makes the student eligible despite the shortage.
    await call("PUT", `/examinations/exams/${examId}/eligibility/${ids.student1}`, { token: admin, body: { eligible: true, reason: "Medical certificate accepted" } });
    assert.equal((await call("GET", `/examinations/exams/${examId}/hall-ticket`, { token: student })).body.data.eligibility.eligible, true);
});

test("schedule edits re-check clashes; drafts can be deleted, scheduled exams cannot", async () => {
    const admin = await login("admin@college.edu");
    const e = await call("POST", "/examinations/exams", { token: admin, body: { name: "TEST Draft", type: "supplementary", academicYearId: ids.year, sectionIds: [ids.secA] } });
    const examId = e.body.data.id;
    createdExams.push(examId);
    const a = await call("POST", `/examinations/exams/${examId}/papers`, { token: admin, body: { subjectId: ids.cs301, examDate: "2031-05-01", startTime: "09:00", endTime: "10:00", maxMarks: 50, passMarks: 20 } });
    const b = await call("POST", `/examinations/exams/${examId}/papers`, { token: admin, body: { subjectId: ids.cs302, examDate: "2031-05-01", startTime: "10:00", endTime: "11:00", maxMarks: 50, passMarks: 20 } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201, "back-to-back papers do not overlap");
    const move = await call("PATCH", `/examinations/papers/${b.body.data.id}`, { token: admin, body: { startTime: "09:30" } });
    assert.equal(move.status, 409);
    assert.equal((await call("PATCH", `/examinations/papers/${b.body.data.id}`, { token: admin, body: { examDate: "2031-05-02", startTime: "09:30", endTime: "10:30" } })).status, 200);
    const clashes = await call("GET", `/examinations/exams/${examId}/clashes`, { token: admin });
    assert.deepEqual(clashes.body.data.clashes, []);
    assert.equal((await call("DELETE", `/examinations/exams/${examId}`, { token: admin })).status, 200);
    createdExams.pop();
});
