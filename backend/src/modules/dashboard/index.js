// SCM-ANALYTICS-018 (MVP): role-aware dashboard data.
const express = require("express");
const { query } = require("../../db");
const { ok } = require("../../core/http");
const { withScope } = require("../../middleware/authorize");
const { getSetting } = require("../../core/settings");
const { studentScopeSql } = require("../../core/rbac");
const reports = require("../attendance/attendance.reports");
const { isModuleEnabled } = require("../../core/moduleRegistry");
const { buildWork } = require("./work");

const router = express.Router();
router.use(withScope);

const isoDow = () => {
    const d = new Date().getDay();
    return d === 0 ? 7 : d;
};

async function todaysSlots(where, param) {
    const { rows } = await query(
        `SELECT ts.id, p.period_no, p.label, p.start_time, p.end_time, sub.code AS subject_code, sub.name AS subject_name,
                cr.name AS classroom_name, u.full_name AS faculty_name, ts.section_id, ts.subject_id,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label
           FROM timetable_slots ts
           JOIN periods p ON p.id = ts.period_id
           JOIN subjects sub ON sub.id = ts.subject_id
           JOIN sections sec ON sec.id = ts.section_id JOIN courses c ON c.id = sec.course_id
           JOIN faculty f ON f.id = ts.faculty_id JOIN users u ON u.id = f.user_id
           LEFT JOIN classrooms cr ON cr.id = ts.classroom_id
          WHERE ts.day_of_week = $1 AND ${where}
          ORDER BY p.period_no`,
        [isoDow(), param]
    );
    return rows;
}

async function institutionStats(req) {
    const params = [];
    const scopeSql = studentScopeSql(req.scope, "st", params);
    const deptFilter = req.scope.all ? "TRUE" : "d.id = ANY($1)";
    const deptParams = req.scope.all ? [] : [req.scope.departmentIds];
    const [totals, byDept, trend, today, shortage, active] = await Promise.all([
        query(
            `SELECT (SELECT COUNT(*) FROM students st WHERE st.status = 'active' AND ${scopeSql}) AS students,
                    (SELECT COUNT(*) FROM faculty f WHERE f.status <> 'inactive' ${req.scope.all ? "" : `AND f.department_id = ANY($${params.length + 1})`}) AS faculty,
                    (SELECT COUNT(*) FROM departments WHERE deleted_at IS NULL) AS departments,
                    (SELECT COUNT(*) FROM sections) AS sections,
                    (SELECT COUNT(*) FROM subjects) AS subjects`,
            req.scope.all ? params : [...params, req.scope.departmentIds]
        ),
        query(
            `SELECT d.code, d.name,
                    ROUND(100.0 * COUNT(ar.id) FILTER (WHERE ar.status IN ('present','late'))
                          / NULLIF(COUNT(ar.id) FILTER (WHERE ar.status <> 'excused'), 0), 1) AS percent,
                    COUNT(DISTINCT ses.id) AS sessions
               FROM departments d
               LEFT JOIN courses c ON c.department_id = d.id
               LEFT JOIN sections sec ON sec.course_id = c.id
               LEFT JOIN attendance_sessions ses ON ses.section_id = sec.id AND ses.started_at > NOW() - INTERVAL '30 days'
               LEFT JOIN attendance_records ar ON ar.session_id = ses.id
              WHERE d.deleted_at IS NULL AND ${deptFilter}
              GROUP BY d.id ORDER BY d.code`,
            deptParams
        ),
        query(
            `SELECT to_char(day, 'YYYY-MM-DD') AS date,
                    ROUND(100.0 * COUNT(ar.id) FILTER (WHERE ar.status IN ('present','late'))
                          / NULLIF(COUNT(ar.id) FILTER (WHERE ar.status <> 'excused'), 0), 1) AS percent,
                    COUNT(DISTINCT ses.id) AS sessions
               FROM generate_series(CURRENT_DATE - 13, CURRENT_DATE, INTERVAL '1 day') AS day
               LEFT JOIN attendance_sessions ses ON ses.started_at::date = day::date
                    ${req.scope.all ? "" : "AND ses.section_id IN (SELECT sec.id FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE c.department_id = ANY($1))"}
               LEFT JOIN attendance_records ar ON ar.session_id = ses.id
              GROUP BY day ORDER BY day`,
            deptParams
        ),
        query(
            `SELECT COUNT(DISTINCT ses.id) AS sessions,
                    ROUND(100.0 * COUNT(ar.id) FILTER (WHERE ar.status IN ('present','late'))
                          / NULLIF(COUNT(ar.id) FILTER (WHERE ar.status <> 'excused'), 0), 1) AS percent
               FROM attendance_sessions ses LEFT JOIN attendance_records ar ON ar.session_id = ses.id
              WHERE ses.started_at::date = CURRENT_DATE
                ${req.scope.all ? "" : "AND ses.section_id IN (SELECT sec.id FROM sections sec JOIN courses c ON c.id = sec.course_id WHERE c.department_id = ANY($1))"}`,
            deptParams
        ),
        reports.shortageReport(req, {}),
        query(
            `SELECT ses.id, sub.code AS subject_code, c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                    u.full_name AS faculty_name, ses.expires_at,
                    (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ses.id AND ar.status = 'present') AS present,
                    (SELECT COUNT(*) FROM students st WHERE st.section_id = ses.section_id AND st.status = 'active') AS enrolled
               FROM attendance_sessions ses
               JOIN subjects sub ON sub.id = ses.subject_id
               JOIN sections sec ON sec.id = ses.section_id JOIN courses c ON c.id = sec.course_id
               JOIN faculty f ON f.id = ses.faculty_id JOIN users u ON u.id = f.user_id
              WHERE ses.status = 'active' AND ses.expires_at > NOW()
                ${req.scope.all ? "" : "AND c.department_id = ANY($1)"}
              ORDER BY ses.started_at DESC`,
            deptParams
        ),
    ]);
    return {
        totals: totals.rows[0],
        attendanceByDepartment: byDept.rows,
        attendanceTrend: trend.rows,
        today: today.rows[0],
        shortageCount: shortage.students.length,
        shortageTop: shortage.students.slice(0, 8),
        threshold: shortage.threshold,
        activeSessions: active.rows,
    };
}

async function facultyStats(req) {
    const fid = req.scope.facultyId;
    const [allocs, recent, pending] = await Promise.all([
        query(
            `SELECT sa.id, sub.code AS subject_code, sub.name AS subject_name, c.code || '-S' || sec.semester || '-' || sec.name AS section_label
               FROM subject_allocations sa JOIN subjects sub ON sub.id = sa.subject_id
               JOIN sections sec ON sec.id = sa.section_id JOIN courses c ON c.id = sec.course_id
              WHERE sa.faculty_id = $1 ORDER BY section_label, sub.code`,
            [fid]
        ),
        query(
            `SELECT ses.id, ses.status, ses.started_at, sub.code AS subject_code, c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
                    (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ses.id AND ar.status IN ('present','late')) AS present,
                    (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ses.id) AS recorded,
                    (SELECT COUNT(*) FROM students st WHERE st.section_id = ses.section_id AND st.status = 'active') AS enrolled
               FROM attendance_sessions ses JOIN subjects sub ON sub.id = ses.subject_id
               JOIN sections sec ON sec.id = ses.section_id JOIN courses c ON c.id = sec.course_id
              WHERE ses.faculty_id = $1 ORDER BY ses.started_at DESC LIMIT 8`,
            [fid]
        ),
        query(
            `SELECT COUNT(*) AS n FROM assignments a
               JOIN subject_allocations sa ON sa.subject_id = a.subject_id AND sa.section_id = a.section_id AND sa.faculty_id = $1
               JOIN LATERAL (SELECT DISTINCT ON (student_id) * FROM submissions s WHERE s.assignment_id = a.id ORDER BY student_id, version DESC) s ON TRUE
              WHERE a.deleted_at IS NULL AND s.marks IS NULL`,
            [fid]
        ),
    ]);
    return {
        allocations: allocs.rows,
        todaysClasses: await todaysSlots("ts.faculty_id = $2", fid),
        recentSessions: recent.rows,
        pendingEvaluations: pending.rows[0].n,
    };
}

async function studentStats(req, studentId) {
    const st = (await query("SELECT section_id FROM students WHERE id = $1", [studentId])).rows[0];
    const [summary, upcoming, materials] = await Promise.all([
        reports.studentSummary(req, studentId),
        query(
            `SELECT a.id, a.title, a.due_at, sub.code AS subject_code,
                    EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = $2) AS submitted
               FROM assignments a JOIN subjects sub ON sub.id = a.subject_id
              WHERE a.section_id = $1 AND a.deleted_at IS NULL AND a.due_at > NOW() - INTERVAL '1 day'
              ORDER BY a.due_at LIMIT 6`,
            [st?.section_id || 0, studentId]
        ),
        query(
            `SELECT m.id, m.title, m.category, m.created_at, sub.code AS subject_code, m.subject_id
               FROM materials m JOIN subjects sub ON sub.id = m.subject_id
               JOIN subject_allocations sa ON sa.subject_id = m.subject_id AND sa.section_id = $1
              WHERE m.deleted_at IS NULL AND (m.section_id IS NULL OR m.section_id = $1)
              ORDER BY m.created_at DESC LIMIT 5`,
            [st?.section_id || 0]
        ),
    ]);
    const published = st?.section_id
        ? (await query("SELECT 1 FROM timetable_publications WHERE section_id = $1", [st.section_id])).rowCount
        : 0;
    return {
        attendance: summary,
        todaysClasses: published ? await todaysSlots("ts.section_id = $2", st.section_id) : [],
        upcomingAssignments: upcoming.rows,
        recentMaterials: materials.rows,
    };
}

router.get("/", async (req, res) => {
    const out = { roles: req.user.roles, generatedAt: new Date().toISOString() };
    out.work = await buildWork(req);
    const s = req.scope;
    const perms = req.user.permissions;

    if (perms.has("analytics.view") && (s.all || s.departmentIds.length)) out.institution = await institutionStats(req);
    if (s.facultyId) out.faculty = await facultyStats(req);
    if (s.studentId) out.student = await studentStats(req, s.studentId);
    if (s.childStudentIds.length) {
        out.children = [];
        for (const cid of s.childStudentIds) {
            const info = (await query("SELECT st.id, st.student_code, u.full_name FROM students st JOIN users u ON u.id = st.user_id WHERE st.id = $1", [cid])).rows[0];
            out.children.push({ ...info, ...(await studentStats(req, cid)) });
        }
    }
    if (await isModuleEnabled("communication")) {
        out.unreadNotifications = (await query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL", [req.user.id])).rows[0].n;
    }
    out.threshold = await getSetting("attendance.threshold_percent");
    ok(res, out);
});

module.exports = {
    key: "dashboard",
    name: "Dashboard & Analytics",
    description: "Role-aware dashboards and institutional analytics",
    isCore: true,
    sortOrder: 1,
    basePath: "/dashboard",
    router,
    permissions: [{ key: "analytics.view", description: "View institutional / departmental analytics" }],
};
