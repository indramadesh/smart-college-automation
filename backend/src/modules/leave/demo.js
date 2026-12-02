// Demo leave requests: an approved student medical leave (which excuses that day's absences), pending
// student / faculty / staff requests, and an approved faculty sick leave.
const svc = require("./leave.service");

const addDays = (s, n) => {
    const d = new Date(`${s}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

async function seedDemo({ query, withTransaction, log }) {
    if ((await query("SELECT 1 FROM leave_requests LIMIT 1")).rowCount) {
        log("leave requests already present");
        return;
    }
    const user = async (email) => (await query("SELECT id, full_name FROM users WHERE email = $1", [email])).rows[0];
    const type = async (code) => (await query("SELECT id FROM leave_types WHERE code = $1", [code])).rows[0].id;
    const hod = await user("hod.cse@college.edu");
    const principal = await user("principal@college.edu");
    const registrar = await user("registrar@college.edu");
    const today = svc.todayStr();
    const workingDays = (await query("SELECT value FROM settings WHERE key = 'timetable.working_days'")).rows[0]?.value || [1, 2, 3, 4, 5, 6];
    // Next working day on/after a date.
    const nextWorking = (s) => {
        let d = s;
        while (!svc.workingDates(d, d, workingDays).length) d = addDays(d, 1);
        return d;
    };

    const s1 = (await query("SELECT st.id, st.user_id, st.department_id FROM students st JOIN users u ON u.id = st.user_id WHERE u.email = 'student1@college.edu'")).rows[0];
    const s2 = (await query("SELECT st.id, st.user_id, st.department_id FROM students st JOIN users u ON u.id = st.user_id WHERE u.email = 'student2@college.edu'")).rows[0];
    const fac = async (email) => (await query("SELECT f.id, f.user_id, f.department_id FROM faculty f JOIN users u ON u.id = f.user_id WHERE u.email = $1", [email])).rows[0];
    const ravi = await fac("ravi@college.edu");
    const priya = await fac("priya@college.edu");
    const accounts = (await query("SELECT sm.id, sm.user_id, sm.department_id FROM staff_members sm JOIN users u ON u.id = sm.user_id WHERE u.email = 'accounts@college.edu'")).rows[0];

    // The approved student leave covers student1's most recent absent day (so the demo shows "excused").
    let s1Day = null;
    if (s1) {
        s1Day = (
            await query(
                `SELECT s.started_at::date AS d FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id
                  WHERE ar.student_id = $1 AND ar.status = 'absent' AND s.started_at > NOW() - INTERVAL '25 days'
                  ORDER BY s.started_at DESC LIMIT 1`,
                [s1.id]
            )
        ).rows[0]?.d;
        s1Day = s1Day ? String(s1Day).slice(0, 10) : nextWorking(addDays(today, -5));
    }

    const plan = [];
    if (s1) plan.push({ who: s1, kind: "student", code: "ST_MED", start: s1Day, end: s1Day, reason: "Fever; doctor's advice to rest.", approve: hod });
    if (s2) {
        const d = nextWorking(addDays(today, 7));
        plan.push({ who: s2, kind: "student", code: "ST_OD", start: d, end: d, reason: "Representing the college at the inter-college hackathon." });
    }
    if (ravi) {
        const d = nextWorking(addDays(today, 8));
        plan.push({ who: ravi, kind: "faculty", code: "CL", start: d, end: nextWorking(addDays(d, 1)), reason: "Family function out of town." });
    }
    if (priya) {
        const d = nextWorking(addDays(today, -12));
        plan.push({ who: priya, kind: "faculty", code: "SL", start: d, end: d, reason: "Medical appointment.", approve: hod });
    }
    if (accounts) {
        const d = nextWorking(addDays(today, 10));
        plan.push({ who: accounts, kind: "staff", code: "CL", start: d, end: d, reason: "Personal work at the bank.", stage: "admin" });
    }

    for (const p of plan) {
        const days = svc.workingDates(p.start, p.end, workingDays).length;
        if (!days) continue;
        await withTransaction(async (db) => {
            const stage = p.stage || "hod";
            const approved = !!p.approve;
            const { rows } = await db.query(
                `INSERT INTO leave_requests (user_id, applicant_kind, student_id, faculty_id, staff_id, department_id, leave_type_id,
                                             start_date, end_date, days, reason, status, current_stage, decided_by, decided_at, decision_remarks, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, $8::date - 2)
                 RETURNING *`,
                [p.who.user_id, p.kind, p.kind === "student" ? p.who.id : null, p.kind === "faculty" ? p.who.id : null,
                 p.kind === "staff" ? p.who.id : null, p.who.department_id, await type(p.code), p.start, p.end, days, p.reason,
                 approved ? "approved" : "pending", approved ? null : stage, approved ? p.approve.id : null,
                 approved ? new Date() : null, approved ? "Approved. Take care." : null]
            );
            await db.query("INSERT INTO leave_actions (request_id, action, acted_by) VALUES ($1, 'submitted', $2)", [rows[0].id, p.who.user_id]);
            if (approved) {
                await db.query("INSERT INTO leave_actions (request_id, stage, action, remarks, acted_by) VALUES ($1, 'hod', 'approved', 'Approved. Take care.', $2)", [rows[0].id, p.approve.id]);
                if (p.kind === "student") await svc.excuseAttendanceForLeave({ user: { id: p.approve.id } }, db, rows[0]);
            }
        });
    }
    log(`${plan.length} leave requests (approvers: ${hod?.full_name || "-"}, ${principal?.full_name || "-"}, ${registrar?.full_name || "-"})`);
}

module.exports = { seedDemo };
