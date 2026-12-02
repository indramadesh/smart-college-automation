// Attendance reporting. Percentage = (present + late) / (all records except excused).
const { query } = require("../../db");
const { forbidden, badRequest } = require("../../core/errors");
const { canAccessStudent, studentScopeSql } = require("../../core/rbac");
const { getSetting } = require("../../core/settings");

const PCT = `ROUND(100.0 * COUNT(*) FILTER (WHERE ar.status IN ('present','late'))
                   / NULLIF(COUNT(*) FILTER (WHERE ar.status <> 'excused'), 0), 1)`;

/** Resolve which student a self-service request targets (student = self, parent = a linked child). */
function resolveSelfStudent(req, requestedId) {
    const s = req.scope;
    if (requestedId) {
        if (requestedId === s.studentId || s.childStudentIds.includes(requestedId)) return requestedId;
        return null;
    }
    return s.studentId || s.childStudentIds[0] || null;
}

async function studentSummary(req, studentId) {
    if (!(await canAccessStudent(req.scope, studentId))) throw forbidden();
    const threshold = Number(await getSetting("attendance.threshold_percent"));
    const { rows } = await query(
        `SELECT sub.id AS subject_id, sub.code AS subject_code, sub.name AS subject_name,
                COUNT(*) FILTER (WHERE ar.status <> 'excused') AS total,
                COUNT(*) FILTER (WHERE ar.status IN ('present','late')) AS attended,
                COUNT(*) FILTER (WHERE ar.status = 'absent') AS absent,
                ${PCT} AS percent
           FROM attendance_records ar
           JOIN attendance_sessions ses ON ses.id = ar.session_id
           JOIN subjects sub ON sub.id = ses.subject_id
          WHERE ar.student_id = $1
          GROUP BY sub.id ORDER BY sub.code`,
        [studentId]
    );
    const total = rows.reduce((a, r) => a + r.total, 0);
    const attended = rows.reduce((a, r) => a + r.attended, 0);
    const overall = total ? Math.round((1000 * attended) / total) / 10 : null;
    return {
        studentId,
        threshold,
        overall: { total, attended, percent: overall, shortage: overall !== null && overall < threshold },
        subjects: rows.map((r) => ({ ...r, shortage: r.percent !== null && r.percent < threshold })),
    };
}

async function studentHistory(req, studentId, { limit = 100, subjectId } = {}) {
    if (!(await canAccessStudent(req.scope, studentId))) throw forbidden();
    const { rows } = await query(
        `SELECT ar.id, ar.status, ar.method, ar.marked_at, ar.correction_reason,
                ses.id AS session_id, ses.started_at, ses.topic, sub.code AS subject_code, sub.name AS subject_name
           FROM attendance_records ar
           JOIN attendance_sessions ses ON ses.id = ar.session_id
           JOIN subjects sub ON sub.id = ses.subject_id
          WHERE ar.student_id = $1 AND ($2::bigint IS NULL OR ses.subject_id = $2)
          ORDER BY ses.started_at DESC LIMIT $3`,
        [studentId, subjectId || null, limit]
    );
    return rows;
}

/** Section report: one row per student with per-subject percentages. */
async function sectionReport(req, { sectionId, subjectId, from, to }) {
    if (!sectionId) throw badRequest("sectionId is required");
    const s = req.scope;
    if (!s.all) {
        const sec = await query("SELECT c.department_id FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE sec.id = $1", [sectionId]);
        const ok = s.sectionIds.includes(sectionId) || (sec.rows[0] && s.departmentIds.includes(sec.rows[0].department_id));
        if (!ok) throw forbidden();
    }
    const threshold = Number(await getSetting("attendance.threshold_percent"));
    const params = [sectionId, subjectId || null, from || null, to || null];
    const { rows } = await query(
        `SELECT st.id AS student_id, st.student_code, u.full_name,
                sub.id AS subject_id, sub.code AS subject_code,
                COUNT(ar.id) FILTER (WHERE ar.status <> 'excused') AS total,
                COUNT(ar.id) FILTER (WHERE ar.status IN ('present','late')) AS attended,
                ${PCT} AS percent
           FROM students st
           JOIN users u ON u.id = st.user_id
           JOIN attendance_records ar ON ar.student_id = st.id
           JOIN attendance_sessions ses ON ses.id = ar.session_id AND ses.section_id = $1
           JOIN subjects sub ON sub.id = ses.subject_id
          WHERE st.section_id = $1
            AND ($2::bigint IS NULL OR ses.subject_id = $2)
            AND ($3::date IS NULL OR ses.started_at >= $3::date)
            AND ($4::date IS NULL OR ses.started_at < $4::date + 1)
          GROUP BY st.id, u.full_name, sub.id
          ORDER BY st.student_code, sub.code`,
        params
    );
    const subjects = new Map();
    const students = new Map();
    for (const r of rows) {
        subjects.set(r.subject_id, r.subject_code);
        if (!students.has(r.student_id)) {
            students.set(r.student_id, { student_id: r.student_id, student_code: r.student_code, full_name: r.full_name, total: 0, attended: 0, subjects: {} });
        }
        const st = students.get(r.student_id);
        st.subjects[r.subject_code] = { total: r.total, attended: r.attended, percent: r.percent };
        st.total += r.total;
        st.attended += r.attended;
    }
    const sessions = await query(
        `SELECT COUNT(*) AS n FROM attendance_sessions WHERE section_id = $1 AND status = 'closed'
           AND ($2::bigint IS NULL OR subject_id = $2)`,
        [sectionId, subjectId || null]
    );
    const list = [...students.values()].map((st) => {
        const percent = st.total ? Math.round((1000 * st.attended) / st.total) / 10 : null;
        return { ...st, percent, shortage: percent !== null && percent < threshold };
    });
    return { threshold, sessionsHeld: sessions.rows[0].n, subjects: [...subjects.values()], students: list };
}

/** Students below the threshold (overall), within the caller's scope. */
async function shortageReport(req, { threshold, departmentId, sectionId }) {
    const limit = threshold ?? Number(await getSetting("attendance.threshold_percent"));
    const params = [];
    const scopeSql = studentScopeSql(req.scope, "st", params);
    params.push(departmentId || null, sectionId || null, limit);
    const n = params.length;
    const { rows } = await query(
        `SELECT st.id AS student_id, st.student_code, u.full_name, u.email,
                d.code AS department_code, c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                COUNT(*) FILTER (WHERE ar.status <> 'excused') AS total,
                COUNT(*) FILTER (WHERE ar.status IN ('present','late')) AS attended,
                ${PCT} AS percent
           FROM students st
           JOIN users u ON u.id = st.user_id
           JOIN departments d ON d.id = st.department_id
           LEFT JOIN sections sec ON sec.id = st.section_id
           LEFT JOIN courses c ON c.id = sec.course_id
           JOIN attendance_records ar ON ar.student_id = st.id
          WHERE st.status = 'active' AND ${scopeSql}
            AND ($${n - 2}::bigint IS NULL OR st.department_id = $${n - 2})
            AND ($${n - 1}::bigint IS NULL OR st.section_id = $${n - 1})
          GROUP BY st.id, u.full_name, u.email, d.code, c.code, sec.semester, sec.name
         HAVING ${PCT} < $${n}
          ORDER BY percent ASC`,
        params
    );
    return { threshold: limit, students: rows };
}

module.exports = { resolveSelfStudent, studentSummary, studentHistory, sectionReport, shortageReport };
