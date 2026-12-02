// Demo data for Examinations (idempotent):
//  - exams@college.edu (role exam_controller)
//  - "Mid Term" (past): schedule, marks for every student, submitted and results published
//  - "Internal Assessment 1" (coming days): published schedule for all semester-3 sections
const bcrypt = require("bcryptjs");

const addDays = (s, n) => {
    const d = new Date(`${s}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const dow = (s) => new Date(`${s}T00:00:00Z`).getUTCDay(); // 0 = Sunday

/** n dates (skipping Sundays) starting at `from`. */
function examDays(from, n) {
    const out = [];
    let d = from;
    while (out.length < n) {
        if (dow(d) !== 0) out.push(d);
        d = addDays(d, 1);
    }
    return out;
}

async function seedDemo({ query, withTransaction, adminId, log }) {
    await query("INSERT INTO roles (key, name, is_system) VALUES ('exam_controller', 'Controller of Examinations', TRUE) ON CONFLICT (key) DO NOTHING");
    let controller = (await query("SELECT id FROM users WHERE LOWER(email) = 'exams@college.edu'")).rows[0]?.id;
    if (!controller) {
        controller = (await query(
            "INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ('exams@college.edu', $1, 'Dr. Meena Iyer (Controller of Exams)', TRUE) RETURNING id",
            [await bcrypt.hash("Password@123", 10)]
        )).rows[0].id;
        await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = 'exam_controller'", [controller]);
        log("created exams@college.edu");
    }
    const by = controller || adminId;

    if ((await query("SELECT 1 FROM exams WHERE name IN ('Mid Term', 'Internal Assessment 1') LIMIT 1")).rowCount) {
        log("exams already present");
        return;
    }
    const year = (await query("SELECT id FROM academic_years WHERE is_current")).rows[0];
    if (!year) return log("no current academic year; skipped");
    const sections = (await query(
        `SELECT sec.id, c.code AS course FROM sections sec JOIN courses c ON c.id = sec.course_id
          WHERE sec.academic_year_id = $1 AND sec.semester = 3 ORDER BY c.code, sec.name`,
        [year.id]
    )).rows;
    if (!sections.length) return log("no semester-3 sections; skipped");
    const rooms = (await query("SELECT id, name FROM classrooms WHERE type = 'lecture' ORDER BY name")).rows;
    const faculty = (await query("SELECT f.id FROM faculty f WHERE f.status = 'active' ORDER BY f.id")).rows.map((r) => r.id);
    // Subjects per course (via allocations of the sections), in code order.
    const subjectsByCourse = {};
    for (const s of sections) {
        const subs = (await query("SELECT sub.id, sub.code FROM subject_allocations sa JOIN subjects sub ON sub.id = sa.subject_id WHERE sa.section_id = $1 ORDER BY sub.code", [s.id])).rows;
        subjectsByCourse[s.course] = subjectsByCourse[s.course] || subs;
    }
    const maxPapers = Math.max(...Object.values(subjectsByCourse).map((l) => l.length));

    /** Creates an exam with one paper per subject per day (all courses in parallel, one room per section). */
    async function createExam(db, { name, type, status, days, start, end, maxMarks, passMarks }) {
        const exam = (await db.query(
            `INSERT INTO exams (name, type, academic_year_id, semester, status, created_by, schedule_published_at, schedule_published_by, results_published_at, results_published_by)
             VALUES ($1, $2, $3, 3, $4, $5, NOW(), $5, CASE WHEN $4 = 'results_published' THEN NOW() END, CASE WHEN $4 = 'results_published' THEN $5::bigint END) RETURNING *`,
            [name, type, year.id, status, by]
        )).rows[0];
        for (const s of sections) await db.query("INSERT INTO exam_sections (exam_id, section_id) VALUES ($1, $2)", [exam.id, s.id]);
        const papers = [];
        for (let i = 0; i < maxPapers; i++) {
            let roomIdx = 0;
            for (const [course, subs] of Object.entries(subjectsByCourse)) {
                const sub = subs[i];
                if (!sub) continue;
                const p = (await db.query(
                    `INSERT INTO exam_papers (exam_id, subject_id, exam_date, start_time, end_time, max_marks, pass_marks) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
                    [exam.id, sub.id, days[i], start, end, maxMarks, passMarks]
                )).rows[0];
                papers.push(p);
                for (const s of sections.filter((x) => x.course === course)) {
                    const room = rooms[roomIdx % rooms.length];
                    const inv = faculty[(roomIdx + i) % faculty.length];
                    roomIdx++;
                    await db.query("INSERT INTO exam_paper_rooms (paper_id, classroom_id, invigilator_id, section_id) VALUES ($1,$2,$3,$4)", [p.id, room.id, inv, s.id]);
                }
            }
        }
        return { exam, papers };
    }

    const today = new Date().toISOString().slice(0, 10);
    await withTransaction(async (db) => {
        // Past mid-term with results published.
        const midDays = examDays(addDays(today, -40), maxPapers);
        const mid = await createExam(db, { name: "Mid Term", type: "midterm", status: "results_published", days: midDays, start: "10:00", end: "12:00", maxMarks: 50, passMarks: 20 });
        for (const p of mid.papers) {
            const secs = (await db.query("SELECT es.section_id FROM exam_sections es JOIN subject_allocations sa ON sa.section_id = es.section_id AND sa.subject_id = $2 WHERE es.exam_id = $1", [mid.exam.id, p.subject_id])).rows;
            for (const { section_id: sid } of secs) {
                const studs = (await db.query("SELECT id FROM students WHERE section_id = $1 AND status = 'active' ORDER BY id", [sid])).rows;
                for (const st of studs) {
                    const seed = (st.id * 37 + p.subject_id * 11) % 100;
                    const absent = seed === 7;
                    const marks = absent ? null : Math.min(50, 14 + ((st.id * 13 + p.subject_id * 7) % 35) + (st.id % 3) * 0.5);
                    await db.query("INSERT INTO exam_marks (paper_id, student_id, marks, is_absent, entered_by) VALUES ($1,$2,$3,$4,$5)", [p.id, st.id, marks, absent, by]);
                    await db.query("INSERT INTO exam_marks_history (paper_id, student_id, new_marks, new_absent, kind, changed_by) VALUES ($1,$2,$3,$4,'entry',$5)", [p.id, st.id, marks, absent, by]);
                }
                await db.query("INSERT INTO exam_mark_submissions (paper_id, section_id, submitted_by) VALUES ($1,$2,$3)", [p.id, sid, by]);
            }
        }
        // Upcoming internal assessment (schedule published).
        await createExam(db, { name: "Internal Assessment 1", type: "internal_1", status: "scheduled", days: examDays(addDays(today, 3), maxPapers), start: "10:00", end: "11:30", maxMarks: 25, passMarks: 10 });
    });
    log(`created "Mid Term" (results published) and "Internal Assessment 1" (scheduled, ${maxPapers} days)`);
}

module.exports = { seedDemo };
