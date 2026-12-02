// Leave management (PRD Module 13): apply, multi-stage approval, balances, calendar,
// substitute suggestions, and the attendance "excused" hook for approved student leave.
const db0 = require("../../db");
const { query, withTransaction } = db0;
const { badRequest, conflict, forbidden, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { getSetting } = require("../../core/settings");

const PRINCIPAL_THRESHOLD_DAYS = 3; // faculty leave longer than this also needs the principal
const BACKDATE_LIMIT_DAYS = 30;     // e.g. a medical leave applied after recovery
const AFTERNOON_FROM = "13:00";     // half-day split: morning sessions start before this time

/* ---------------- Date helpers (pure, UTC-based to avoid timezone drift) ---------------- */
const parseDate = (s) => {
    const [y, m, d] = String(s).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
};
const fmt = (d) => d.toISOString().slice(0, 10);
const isoDow = (d) => (d.getUTCDay() === 0 ? 7 : d.getUTCDay());
const todayStr = () => {
    const n = new Date();
    return fmt(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())));
};

/** All dates in [start, end] that are working days (ISO weekday numbers, Mon = 1). */
function workingDates(start, end, workingDays) {
    const set = new Set((workingDays || []).map(Number));
    const out = [];
    for (let d = parseDate(start); d <= parseDate(end); d = new Date(d.getTime() + 86400000)) {
        if (set.has(isoDow(d))) out.push(fmt(d));
    }
    return out;
}

async function getWorkingDays() {
    const v = await getSetting("timetable.working_days");
    return Array.isArray(v) && v.length ? v : [1, 2, 3, 4, 5, 6];
}

/** Leave days for a range: working days only; half day = 0.5. */
async function countDays(start, end, halfDay) {
    const dates = workingDates(start, end, await getWorkingDays());
    if (!dates.length) return 0;
    return halfDay ? 0.5 : dates.length;
}

/* ---------------- Applicant profile & approver routing ---------------- */
async function applicantProfile(userId, db = db0) {
    const st = (await db.query("SELECT id, department_id, section_id FROM students WHERE user_id = $1", [userId])).rows[0];
    if (st) return { kind: "student", studentId: st.id, departmentId: st.department_id, appliesTo: "student" };
    const fa = (await db.query("SELECT id, department_id FROM faculty WHERE user_id = $1", [userId])).rows[0];
    if (fa) {
        const hod = (await db.query("SELECT 1 FROM departments WHERE hod_user_id = $1 AND deleted_at IS NULL", [userId])).rowCount > 0;
        return { kind: "faculty", facultyId: fa.id, departmentId: fa.department_id, isHod: hod, appliesTo: "staff" };
    }
    const sm = (await db.query("SELECT id, department_id FROM staff_members WHERE user_id = $1", [userId])).rows[0];
    if (sm) return { kind: "staff", staffId: sm.id, departmentId: sm.department_id, appliesTo: "staff" };
    return null;
}

/** First approval stage: student → HOD; faculty → HOD (HODs go straight to the principal); staff → admin. */
const firstStage = (p) => (p.kind === "staff" ? "admin" : p.kind === "faculty" && p.isHod ? "principal" : "hod");

const PRINCIPAL_ROLES = ["principal", "super_admin"];
const ADMIN_ROLES = ["admin", "super_admin", "principal"];

function canActOn(req, lr) {
    if (lr.user_id === req.user.id) return false;
    const roles = req.user.roles;
    if (lr.current_stage === "hod") return req.scope.all || req.scope.departmentIds.includes(lr.department_id);
    if (lr.current_stage === "principal") return roles.some((r) => PRINCIPAL_ROLES.includes(r));
    if (lr.current_stage === "admin") return roles.some((r) => ADMIN_ROLES.includes(r));
    return false;
}

/** Users to notify when a request reaches a stage. */
async function stageApprovers(stage, departmentId) {
    if (stage === "hod") {
        const { rows } = await query("SELECT hod_user_id AS id FROM departments WHERE id = $1 AND hod_user_id IS NOT NULL", [departmentId]);
        return rows.map((r) => r.id);
    }
    const roles = stage === "principal" ? ["principal"] : ["admin"];
    const { rows } = await query(
        `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE r.key = ANY($1) AND u.is_active AND u.deleted_at IS NULL`,
        [roles]
    );
    return rows.map((r) => r.id);
}

const guardiansOf = async (studentId) =>
    (await query("SELECT user_id FROM student_guardians WHERE student_id = $1", [studentId])).rows.map((r) => r.user_id);

/* ---------------- Queries ---------------- */
const SELECT = `
    SELECT lr.id, lr.user_id, lr.applicant_kind, lr.student_id, lr.faculty_id, lr.staff_id, lr.department_id,
           lr.leave_type_id, lt.code AS leave_type_code, lt.name AS leave_type_name, lr.start_date, lr.end_date,
           lr.half_day, lr.half_day_session, lr.days, lr.reason, lr.document_name, (lr.document_path IS NOT NULL) AS has_document,
           lr.status, lr.current_stage, lr.decided_by, lr.decided_at, lr.decision_remarks, lr.created_at,
           u.full_name AS applicant_name, u.email AS applicant_email, d.code AS department_code, du.full_name AS decided_by_name,
           COALESCE(st.student_code, f.faculty_code, sm.employee_code) AS applicant_code,
           CASE WHEN sec.id IS NOT NULL THEN c.code || '-S' || sec.semester || '-' || sec.name END AS section_label
      FROM leave_requests lr
      JOIN leave_types lt ON lt.id = lr.leave_type_id
      JOIN users u ON u.id = lr.user_id
      LEFT JOIN departments d ON d.id = lr.department_id
      LEFT JOIN users du ON du.id = lr.decided_by
      LEFT JOIN students st ON st.id = lr.student_id
      LEFT JOIN sections sec ON sec.id = st.section_id
      LEFT JOIN courses c ON c.id = sec.course_id
      LEFT JOIN faculty f ON f.id = lr.faculty_id
      LEFT JOIN staff_members sm ON sm.id = lr.staff_id`;

/** Can the user view this request? (applicant, approver chain, HOD of dept, admin/principal, parent of the student) */
function canView(req, lr) {
    const s = req.scope;
    if (lr.user_id === req.user.id || s.all) return true;
    if (s.departmentIds.includes(lr.department_id)) return true;
    if (lr.student_id && s.childStudentIds.includes(lr.student_id)) return true;
    return canActOn(req, lr);
}

async function getRequest(req, id) {
    const lr = (await query(`${SELECT} WHERE lr.id = $1`, [id])).rows[0];
    if (!lr) throw notFound("Leave request");
    if (!canView(req, lr)) throw forbidden();
    const actions = (
        await query(
            `SELECT la.stage, la.action, la.remarks, la.created_at, u.full_name AS acted_by_name
               FROM leave_actions la LEFT JOIN users u ON u.id = la.acted_by WHERE la.request_id = $1 ORDER BY la.created_at, la.id`,
            [id]
        )
    ).rows;
    return { ...lr, actions, canAct: lr.status === "pending" && canActOn(req, lr) };
}

/** Requests visible to the user, with filters. `mine` limits to own requests. */
async function listRequests(req, { mine, status, kind, from, to, limit = 100, offset = 0 }) {
    const params = [];
    const where = [];
    const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace(/\?/g, `$${params.length}`));
    };
    if (mine) add("lr.user_id = ?", req.user.id);
    else if (!req.scope.all) {
        const parts = [];
        params.push(req.user.id);
        parts.push(`lr.user_id = $${params.length}`);
        if (req.scope.departmentIds.length) {
            params.push(req.scope.departmentIds);
            parts.push(`lr.department_id = ANY($${params.length})`);
        }
        if (req.scope.childStudentIds.length) {
            params.push(req.scope.childStudentIds);
            parts.push(`lr.student_id = ANY($${params.length})`);
        }
        where.push(`(${parts.join(" OR ")})`);
    }
    if (status) add("lr.status = ?", status);
    if (kind) add("lr.applicant_kind = ?", kind);
    if (from) add("lr.end_date >= ?", from);
    if (to) add("lr.start_date <= ?", to);
    const whereSql = where.length ? where.join(" AND ") : "TRUE";
    const total = (await query(`SELECT COUNT(*) AS n FROM leave_requests lr WHERE ${whereSql}`, params)).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `${SELECT} WHERE ${whereSql} ORDER BY lr.start_date DESC, lr.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

/** Pending requests the current user can act on now. */
async function pendingForMe(req) {
    const roles = req.user.roles;
    const params = [req.user.id];
    const parts = [];
    // Institution-wide approvers only pick up the HOD stage when the department has no HOD (so nothing gets stuck);
    // otherwise each approver sees just their own stage.
    if (req.scope.all) {
        parts.push(
            "(lr.current_stage = 'hod' AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.id = lr.department_id AND d.hod_user_id IS NOT NULL))"
        );
    }
    if (req.scope.departmentIds.length) {
        params.push(req.scope.departmentIds);
        parts.push(`(lr.current_stage = 'hod' AND lr.department_id = ANY($${params.length}))`);
    }
    if (roles.some((r) => PRINCIPAL_ROLES.includes(r))) parts.push("lr.current_stage = 'principal'");
    if (roles.some((r) => ADMIN_ROLES.includes(r))) parts.push("lr.current_stage = 'admin'");
    if (!parts.length) return [];
    const { rows } = await query(
        `${SELECT} WHERE lr.status = 'pending' AND lr.user_id <> $1 AND (${parts.join(" OR ")}) ORDER BY lr.start_date, lr.id`,
        params
    );
    return rows;
}

/** Balances for the current calendar year. Used = approved; pending is reserved against the quota. */
async function balances(userId, year = new Date().getFullYear()) {
    const p = await applicantProfile(userId);
    if (!p) return { kind: null, year, balances: [] };
    const { rows } = await query(
        `SELECT lt.id, lt.code, lt.name, lt.annual_quota, lt.is_paid,
                COALESCE(SUM(lr.days) FILTER (WHERE lr.status = 'approved'), 0) AS used,
                COALESCE(SUM(lr.days) FILTER (WHERE lr.status = 'pending'), 0) AS pending
           FROM leave_types lt
           LEFT JOIN leave_requests lr ON lr.leave_type_id = lt.id AND lr.user_id = $1
                AND EXTRACT(YEAR FROM lr.start_date) = $3
          WHERE lt.applies_to = $2 AND lt.is_active
          GROUP BY lt.id ORDER BY lt.sort_order, lt.id`,
        [userId, p.appliesTo, year]
    );
    return {
        kind: p.kind,
        year,
        balances: rows.map((r) => ({
            ...r,
            remaining: r.annual_quota == null ? null : Math.max(0, r.annual_quota - r.used - r.pending),
        })),
    };
}

/* ---------------- Apply / decide / cancel ---------------- */
async function apply(req, data, file) {
    const p = await applicantProfile(req.user.id);
    if (!p) throw badRequest("Your account has no student, faculty or staff profile to apply for leave");
    const type = (await query("SELECT * FROM leave_types WHERE id = $1 AND is_active", [data.leaveTypeId])).rows[0];
    if (!type) throw badRequest("Leave type not found");
    if (type.applies_to !== p.appliesTo) throw badRequest("This leave type is not available to you");
    if (type.requires_document && !file) throw badRequest("This leave type requires a supporting document");
    if (data.endDate < data.startDate) throw badRequest("End date must be on or after the start date");
    if (data.halfDay && data.startDate !== data.endDate) throw badRequest("A half-day leave must start and end on the same day");
    const earliest = fmt(new Date(parseDate(todayStr()).getTime() - BACKDATE_LIMIT_DAYS * 86400000));
    if (data.startDate < earliest) throw badRequest(`Leave cannot start more than ${BACKDATE_LIMIT_DAYS} days in the past`);
    const days = await countDays(data.startDate, data.endDate, data.halfDay);
    if (!days) throw badRequest("The selected dates contain no working days");

    const stage = firstStage(p);
    const created = await withTransaction(async (db) => {
        // Serialize this applicant's requests so overlap/balance checks are race-free.
        await db.query("SELECT pg_advisory_xact_lock(hashtext('leave.user'), $1::int)", [req.user.id]);
        const overlap = await db.query(
            `SELECT id FROM leave_requests
              WHERE user_id = $1 AND status IN ('pending', 'approved') AND start_date <= $3 AND end_date >= $2
                AND NOT (half_day AND $4 AND half_day_session IS DISTINCT FROM $5)
              LIMIT 1`,
            [req.user.id, data.startDate, data.endDate, !!data.halfDay, data.halfDay ? data.halfDaySession : null]
        );
        if (overlap.rowCount) throw conflict(`These dates overlap your existing leave request #${overlap.rows[0].id}`);
        if (type.annual_quota != null) {
            const year = Number(data.startDate.slice(0, 4));
            const used = (
                await db.query(
                    `SELECT COALESCE(SUM(days), 0) AS n FROM leave_requests
                      WHERE user_id = $1 AND leave_type_id = $2 AND status IN ('pending', 'approved') AND EXTRACT(YEAR FROM start_date) = $3`,
                    [req.user.id, type.id, year]
                )
            ).rows[0].n;
            if (used + days > type.annual_quota) {
                throw badRequest(`Insufficient ${type.name.toLowerCase()} balance: ${Math.max(0, type.annual_quota - used)} day(s) left, ${days} requested`);
            }
        }
        const { rows } = await db.query(
            `INSERT INTO leave_requests (user_id, applicant_kind, student_id, faculty_id, staff_id, department_id, leave_type_id,
                                         start_date, end_date, half_day, half_day_session, days, reason,
                                         document_path, document_name, document_mime, status, current_stage)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17) RETURNING *`,
            [req.user.id, p.kind, p.studentId || null, p.facultyId || null, p.staffId || null, p.departmentId || null, type.id,
             data.startDate, data.endDate, !!data.halfDay, data.halfDay ? data.halfDaySession : null, days, data.reason,
             file?.filename || null, file?.originalname || null, file?.mimetype || null, stage]
        );
        await db.query("INSERT INTO leave_actions (request_id, stage, action, remarks, acted_by) VALUES ($1, NULL, 'submitted', NULL, $2)", [rows[0].id, req.user.id]);
        await audit(req, { action: "leave.apply", entity: "leave_request", entityId: rows[0].id, after: rows[0] }, db);
        return rows[0];
    });

    const label = `${type.name}: ${data.startDate}${data.endDate !== data.startDate ? ` to ${data.endDate}` : ""}`;
    notifyUsers(await stageApprovers(stage, p.departmentId), {
        type: "leave",
        title: `Leave request from ${req.user.fullName}`,
        body: `${label} (${days} day${days === 1 ? "" : "s"})`,
        link: "/leave?tab=approvals",
    });
    if (p.kind === "student") {
        notifyUsers(await guardiansOf(p.studentId), {
            type: "leave",
            title: `${req.user.fullName} applied for leave`,
            body: `${label}. Reason: ${data.reason.slice(0, 120)}`,
            link: "/leave",
        });
    }
    return created;
}

/**
 * Mark the student's 'absent' records as 'excused' for sessions inside an approved leave.
 * Runs inside the approval transaction; every changed record is audited.
 */
async function excuseAttendanceForLeave(req, db, lr) {
    const { rows } = await db.query(
        `UPDATE attendance_records ar
            SET status = 'excused', corrected_by = $5, correction_reason = $6, corrected_at = NOW()
           FROM attendance_sessions s
          WHERE s.id = ar.session_id AND ar.student_id = $1 AND ar.status = 'absent'
            AND s.started_at::date BETWEEN $2 AND $3
            AND (NOT $4::boolean OR ((s.started_at::time < $7::time) = ($8 = 'morning')))
          RETURNING ar.id, ar.session_id`,
        [lr.student_id, lr.start_date, lr.end_date, lr.half_day, req.user.id, `Approved leave #${lr.id}`, AFTERNOON_FROM, lr.half_day_session]
    );
    for (const r of rows) {
        await audit(
            req,
            {
                action: "attendance.excuse_leave",
                entity: "attendance_record",
                entityId: r.id,
                before: { status: "absent" },
                after: { status: "excused", sessionId: r.session_id, leaveRequestId: lr.id },
            },
            db
        );
    }
    return rows.length;
}

async function decide(req, id, { action, remarks }) {
    const result = await withTransaction(async (db) => {
        const lr = (await db.query("SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!lr) throw notFound("Leave request");
        if (lr.status !== "pending") throw conflict(`This request is already ${lr.status}`);
        if (lr.user_id === req.user.id) throw forbidden("You cannot approve your own leave");
        if (!canActOn(req, lr)) throw forbidden("This request is not awaiting your approval");
        if (action === "reject" && !remarks) throw badRequest("Give a reason when rejecting");

        let next;
        let logged;
        if (action === "reject") {
            next = { status: "rejected", stage: null };
            logged = "rejected";
        } else if (lr.current_stage === "hod" && lr.applicant_kind === "faculty" && Number(lr.days) > PRINCIPAL_THRESHOLD_DAYS) {
            next = { status: "pending", stage: "principal" };
            logged = "forwarded";
        } else {
            next = { status: "approved", stage: null };
            logged = "approved";
        }
        const final = next.status !== "pending";
        const { rows } = await db.query(
            `UPDATE leave_requests SET status = $2, current_stage = $3,
                    decided_by = CASE WHEN $4 THEN $5::bigint ELSE decided_by END,
                    decided_at = CASE WHEN $4 THEN NOW() ELSE decided_at END,
                    decision_remarks = CASE WHEN $4 THEN $6 ELSE decision_remarks END,
                    updated_at = NOW()
              WHERE id = $1 RETURNING *`,
            [id, next.status, next.stage, final, req.user.id, remarks || null]
        );
        await db.query("INSERT INTO leave_actions (request_id, stage, action, remarks, acted_by) VALUES ($1,$2,$3,$4,$5)", [
            id, lr.current_stage, logged, remarks || null, req.user.id,
        ]);
        let excused = 0;
        if (next.status === "approved" && lr.applicant_kind === "student") excused = await excuseAttendanceForLeave(req, db, rows[0]);
        await audit(req, { action: `leave.${logged}`, entity: "leave_request", entityId: id, before: lr, after: { ...rows[0], excusedRecords: excused } }, db);
        return { request: rows[0], outcome: logged, excusedRecords: excused };
    });

    const r = result.request;
    if (result.outcome === "forwarded") {
        notifyUsers(await stageApprovers("principal", r.department_id), {
            type: "leave",
            title: "Leave request awaiting principal approval",
            body: `Request #${r.id}: ${r.start_date} to ${r.end_date} (${r.days} days)`,
            link: "/leave?tab=approvals",
        });
    } else {
        const audience = [r.user_id, ...(r.student_id ? await guardiansOf(r.student_id) : [])];
        notifyUsers(audience, {
            type: "leave",
            title: `Leave ${result.outcome}`,
            body: `Request #${r.id} (${r.start_date} to ${r.end_date})${remarks ? `: ${remarks}` : ""}`,
            link: "/leave",
        });
    }
    return result;
}

async function cancel(req, id) {
    return withTransaction(async (db) => {
        const lr = (await db.query("SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!lr) throw notFound("Leave request");
        if (lr.user_id !== req.user.id) throw forbidden("Only the applicant can cancel this request");
        if (!["pending", "approved"].includes(lr.status)) throw conflict(`This request is already ${lr.status}`);
        // A pending request can always be withdrawn; an approved leave only before it starts.
        if (lr.status === "approved" && lr.start_date <= todayStr()) throw badRequest("Approved leave can only be cancelled before it starts");
        const { rows } = await db.query(
            "UPDATE leave_requests SET status = 'cancelled', current_stage = NULL, updated_at = NOW() WHERE id = $1 RETURNING *",
            [id]
        );
        await db.query("INSERT INTO leave_actions (request_id, stage, action, acted_by) VALUES ($1, $2, 'cancelled', $3)", [id, lr.current_stage, req.user.id]);
        await audit(req, { action: "leave.cancel", entity: "leave_request", entityId: id, before: lr, after: rows[0] }, db);
        return rows[0];
    });
}

/* ---------------- Calendar & substitutes ---------------- */
async function calendar(req, { from, to, includePending }) {
    const params = [from, to];
    let scopeSql = "TRUE";
    if (!req.scope.all) {
        if (!req.scope.departmentIds.length) throw forbidden();
        params.push(req.scope.departmentIds);
        scopeSql = `lr.department_id = ANY($${params.length})`;
    }
    const { rows } = await query(
        `${SELECT} WHERE lr.start_date <= $2 AND lr.end_date >= $1 AND ${scopeSql}
           AND lr.status IN (${includePending ? "'approved', 'pending'" : "'approved'"})
         ORDER BY lr.start_date, u.full_name`,
        params
    );
    return rows;
}

/**
 * For a faculty leave: the faculty's timetable slots on each leave day, each with free faculty
 * from the same department (not teaching that period and not on leave that day). Read-only.
 */
async function substitutes(req, id) {
    const lr = (await query(`${SELECT} WHERE lr.id = $1`, [id])).rows[0];
    if (!lr) throw notFound("Leave request");
    if (!canView(req, lr)) throw forbidden();
    if (lr.applicant_kind !== "faculty") throw badRequest("Substitutes apply only to faculty leave");
    const dates = workingDates(lr.start_date, lr.end_date, await getWorkingDays());
    const out = [];
    for (const date of dates) {
        const dow = isoDow(parseDate(date));
        const { rows: slots } = await query(
            `SELECT ts.id, ts.period_id, p.period_no, p.label AS period_label, p.start_time, p.end_time,
                    sub.code AS subject_code, sub.name AS subject_name, cr.name AS classroom_name,
                    c.code || '-S' || sec.semester || '-' || sec.name AS section_label
               FROM timetable_slots ts
               JOIN periods p ON p.id = ts.period_id
               JOIN subjects sub ON sub.id = ts.subject_id
               JOIN sections sec ON sec.id = ts.section_id JOIN courses c ON c.id = sec.course_id
               LEFT JOIN classrooms cr ON cr.id = ts.classroom_id
              WHERE ts.faculty_id = $1 AND ts.day_of_week = $2
                AND (NOT $3::boolean OR ((p.start_time < $4::time) = ($5 = 'morning')))
              ORDER BY p.period_no`,
            [lr.faculty_id, dow, lr.half_day, AFTERNOON_FROM, lr.half_day_session]
        );
        for (const slot of slots) {
            const { rows: free } = await query(
                `SELECT f.id AS faculty_id, f.faculty_code, u.full_name, f.designation,
                        (SELECT COUNT(*) FROM timetable_slots t2 WHERE t2.faculty_id = f.id AND t2.day_of_week = $3) AS periods_that_day
                   FROM faculty f JOIN users u ON u.id = f.user_id
                  WHERE f.department_id = $1 AND f.id <> $2 AND f.status = 'active' AND u.is_active
                    AND NOT EXISTS (SELECT 1 FROM timetable_slots t WHERE t.faculty_id = f.id AND t.day_of_week = $3 AND t.period_id = $4)
                    AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.user_id = f.user_id AND l.status IN ('approved', 'pending')
                                       AND $5::date BETWEEN l.start_date AND l.end_date)
                  ORDER BY periods_that_day, u.full_name`,
                [lr.department_id, lr.faculty_id, dow, slot.period_id, date]
            );
            out.push({ date, dayOfWeek: dow, slot, candidates: free });
        }
    }
    return { request: { id: lr.id, applicant_name: lr.applicant_name, start_date: lr.start_date, end_date: lr.end_date }, items: out };
}

/**
 * Cross-module hook for attendance: should an 'absent' mark for this student at this session start be
 * recorded as 'excused' because of an approved leave? `db` is a pg client/pool (anything with .query).
 */
async function excuseApprovedLeave(db, studentId, sessionStartedAt) {
    const run = db && typeof db.query === "function" ? db : db0;
    const { rowCount } = await run.query(
        `SELECT 1 FROM leave_requests
          WHERE student_id = $1 AND status = 'approved'
            AND $2::timestamptz::date BETWEEN start_date AND end_date
            AND (NOT half_day OR (($2::timestamptz::time < $3::time) = (half_day_session = 'morning')))
          LIMIT 1`,
        [studentId, sessionStartedAt, AFTERNOON_FROM]
    );
    return rowCount > 0;
}

module.exports = {
    workingDates, countDays, applicantProfile, balances, apply, decide, cancel, getRequest, listRequests, pendingForMe,
    calendar, substitutes, excuseApprovedLeave, excuseAttendanceForLeave, canView, todayStr, PRINCIPAL_THRESHOLD_DAYS,
};
