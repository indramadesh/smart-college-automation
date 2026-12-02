const crypto = require("crypto");
const { query, withTransaction } = require("../../db");
const { badRequest, forbidden, notFound, conflict, AppError } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { getSetting } = require("../../core/settings");
const { notifyUsers, sectionAudience } = require("../../core/notify");
const { emitToRoom } = require("../../core/realtime");
const { clientIp } = require("../../core/http");
const { isModuleEnabled } = require("../../core/moduleRegistry");
const qr = require("./qr");
const face = require("./face");

const SESSION_SELECT = `
    SELECT ses.id, ses.allocation_id, ses.subject_id, ses.section_id, ses.faculty_id, ses.started_at, ses.expires_at,
           ses.closed_at, ses.status, ses.qr_rotate_seconds, ses.require_face, ses.topic,
           sub.code AS subject_code, sub.name AS subject_name,
           c.code || '-S' || sec.semester || '-' || sec.name AS section_label,
           u.full_name AS faculty_name,
           (SELECT COUNT(*) FROM students st WHERE st.section_id = ses.section_id AND st.status = 'active') AS enrolled,
           (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ses.id AND ar.status IN ('present','late')) AS present
      FROM attendance_sessions ses
      JOIN subjects sub ON sub.id = ses.subject_id
      JOIN sections sec ON sec.id = ses.section_id
      JOIN courses c ON c.id = sec.course_id
      JOIN faculty f ON f.id = ses.faculty_id
      JOIN users u ON u.id = f.user_id`;

/** Faculty may manage only their own sessions; admins (attendance.read_all + scope.all) may manage any. */
function assertSessionOwner(req, session) {
    if (req.scope.all && req.user.permissions.has("attendance.read_all")) return;
    if (req.scope.facultyId && session.faculty_id === req.scope.facultyId) return;
    throw forbidden("This attendance session belongs to another faculty member");
}

async function loadSession(id, db = { query }) {
    const { rows } = await db.query("SELECT * FROM attendance_sessions WHERE id = $1", [id]);
    if (!rows[0]) throw notFound("Attendance session");
    return rows[0];
}

/* ---------------- Faculty: sessions ---------------- */

async function createSession(req, { allocationId, durationMinutes, requireFace, topic }) {
    const { rows } = await query("SELECT * FROM subject_allocations WHERE id = $1", [allocationId]);
    const alloc = rows[0];
    if (!alloc) throw notFound("Subject allocation");
    if (!(req.scope.all || alloc.faculty_id === req.scope.facultyId)) throw forbidden("You are not assigned to this subject and section");

    const minutes = durationMinutes || (await getSetting("attendance.session_minutes"));
    const rotate = await getSetting("attendance.qr_rotate_seconds");
    const face = requireFace ?? (await getSetting("attendance.require_face"));

    // Close a stale (expired) session for this section first, so the one-active-per-section rule holds.
    const stale = await query(
        "SELECT id FROM attendance_sessions WHERE section_id = $1 AND status = 'active' AND expires_at <= NOW()",
        [alloc.section_id]
    );
    for (const s of stale.rows) await closeSession(null, s.id, { system: true });

    let session;
    try {
        const ins = await query(
            `INSERT INTO attendance_sessions (allocation_id, subject_id, section_id, faculty_id, started_by, expires_at,
                                              qr_secret, qr_rotate_seconds, require_face, topic)
             VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(mins => $6), $7, $8, $9, $10) RETURNING id`,
            [alloc.id, alloc.subject_id, alloc.section_id, alloc.faculty_id, req.user.id, minutes,
             crypto.randomBytes(32).toString("hex"), rotate, face, topic || null]
        );
        session = ins.rows[0];
    } catch (err) {
        if (err.code === "23505") throw conflict("This section already has an active attendance session");
        throw err;
    }
    await audit(req, { action: "attendance.session.start", entity: "attendance_session", entityId: session.id, after: { allocationId, minutes, face } });

    const full = await getSession(session.id);
    notifyUsers(await sectionAudience(alloc.section_id), {
        type: "attendance",
        title: `Attendance open: ${full.subject_code}`,
        body: `${full.subject_name} — scan the QR code in class.`,
        link: "/attendance/scan",
    });
    emitToRoom(`section:${alloc.section_id}`, "attendance:session", { id: session.id, status: "active" });
    return full;
}

async function getSession(id) {
    const { rows } = await query(`${SESSION_SELECT} WHERE ses.id = $1`, [id]);
    if (!rows[0]) throw notFound("Attendance session");
    return rows[0];
}

async function listSessions(req, { status, sectionId, subjectId, limit, offset }) {
    const params = [];
    const where = [];
    if (!req.scope.all) {
        const parts = [];
        if (req.scope.facultyId) {
            params.push(req.scope.facultyId);
            parts.push(`ses.faculty_id = $${params.length}`);
        }
        if (req.scope.departmentIds.length) {
            params.push(req.scope.departmentIds);
            parts.push(`c.department_id = ANY($${params.length})`);
        }
        where.push(parts.length ? `(${parts.join(" OR ")})` : "FALSE");
    }
    const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace("?", `$${params.length}`));
    };
    if (status) add("ses.status = ?", status);
    if (sectionId) add("ses.section_id = ?", sectionId);
    if (subjectId) add("ses.subject_id = ?", subjectId);
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (
        await query(
            `SELECT COUNT(*) AS n FROM attendance_sessions ses JOIN sections sec ON sec.id = ses.section_id
               JOIN courses c ON c.id = sec.course_id ${whereSql}`,
            params
        )
    ).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `${SESSION_SELECT} ${whereSql} ORDER BY ses.started_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

/** Roster: every enrolled student with their record (if any) for this session. */
async function sessionRoster(req, id) {
    const session = await getSession(id);
    assertSessionOwner(req, session);
    const { rows } = await query(
        `SELECT st.id AS student_id, st.student_code, u.full_name,
                ar.id AS record_id, ar.status, ar.method, ar.marked_at, ar.face_distance, ar.correction_reason,
                (fe.student_id IS NOT NULL) AS face_registered
           FROM students st
           JOIN users u ON u.id = st.user_id
           LEFT JOIN attendance_records ar ON ar.student_id = st.id AND ar.session_id = $1
           LEFT JOIN face_embeddings fe ON fe.student_id = st.id
          WHERE st.section_id = $2 AND (st.status = 'active' OR ar.id IS NOT NULL)
          ORDER BY st.student_code`,
        [id, session.section_id]
    );
    const attempts = await query(
        `SELECT a.created_at, a.stage, a.reason, a.distance, st.student_code, u.full_name
           FROM attendance_attempts a JOIN students st ON st.id = a.student_id JOIN users u ON u.id = st.user_id
          WHERE a.session_id = $1 AND NOT a.success ORDER BY a.created_at DESC LIMIT 50`,
        [id]
    );
    return { session, roster: rows, failedAttempts: attempts.rows };
}

async function currentQr(req, id) {
    const session = await loadSession(id);
    assertSessionOwner(req, session);
    if (session.status !== "active" || new Date(session.expires_at) <= new Date()) {
        throw new AppError(410, "SESSION_CLOSED", "This attendance session has ended");
    }
    const { token, secondsLeft } = qr.makeToken(session);
    return { token, secondsLeft, rotateSeconds: session.qr_rotate_seconds, expiresAt: session.expires_at };
}

/**
 * Close a session: mark every enrolled student without a record as absent,
 * notify absentees and their guardians, and raise shortage alerts.
 */
async function closeSession(req, id, { system = false } = {}) {
    const result = await withTransaction(async (db) => {
        const { rows } = await db.query("SELECT * FROM attendance_sessions WHERE id = $1 FOR UPDATE", [id]);
        const session = rows[0];
        if (!session) throw notFound("Attendance session");
        if (!system) assertSessionOwner(req, session);
        if (session.status === "closed") return { session, absentees: [] };

        await db.query("UPDATE attendance_sessions SET status = 'closed', closed_at = NOW() WHERE id = $1", [id]);
        const absent = await db.query(
            `INSERT INTO attendance_records (session_id, student_id, status, method)
             SELECT $1, st.id, 'absent', 'auto_absent' FROM students st
              WHERE st.section_id = $2 AND st.status = 'active'
             ON CONFLICT (session_id, student_id) DO NOTHING
             RETURNING student_id`,
            [id, session.section_id]
        );
        let absentees = absent.rows.map((r) => r.student_id);

        // Students on approved leave are recorded as excused, not absent (leave module, if enabled).
        if (absentees.length && (await isModuleEnabled("leave"))) {
            const { excuseApprovedLeave } = require("../leave/leave.service");
            const excused = [];
            for (const sid of absentees) if (await excuseApprovedLeave(db, sid, session.started_at)) excused.push(sid);
            if (excused.length) {
                await db.query(
                    `UPDATE attendance_records SET status = 'excused', correction_reason = 'Approved leave', corrected_at = NOW()
                      WHERE session_id = $1 AND student_id = ANY($2)`,
                    [id, excused]
                );
                absentees = absentees.filter((s) => !excused.includes(s));
            }
        }
        if (req) await audit(req, { action: "attendance.session.close", entity: "attendance_session", entityId: id, after: { absent: absentees.length } }, db);
        return { session, absentees };
    });

    emitToRoom(`session:${id}`, "attendance:closed", { id });
    if (result.absentees.length) afterClose(result.session, result.absentees).catch((e) => console.error("afterClose:", e.message));
    return getSession(id);
}

async function afterClose(session, absentees) {
    const sub = (await query("SELECT code, name FROM subjects WHERE id = $1", [session.subject_id])).rows[0];
    const date = new Date(session.started_at).toLocaleDateString("en-IN");
    const recipients = await query(
        `SELECT st.user_id FROM students st WHERE st.id = ANY($1)
         UNION SELECT sg.user_id FROM student_guardians sg WHERE sg.student_id = ANY($1)`,
        [absentees]
    );
    await notifyUsers(recipients.rows.map((r) => r.user_id), {
        type: "attendance",
        title: `Absent: ${sub.code} on ${date}`,
        body: `Marked absent for ${sub.name}. Contact the faculty if this is incorrect.`,
        link: "/attendance",
    });

    // Shortage alerts (FR-ATT-11): students now below the threshold in this subject.
    const threshold = Number(await getSetting("attendance.threshold_percent"));
    const { rows } = await query(
        `SELECT st.id, st.user_id,
                ROUND(100.0 * COUNT(*) FILTER (WHERE ar.status IN ('present','late'))
                      / NULLIF(COUNT(*) FILTER (WHERE ar.status <> 'excused'), 0), 1) AS pct
           FROM students st
           JOIN attendance_records ar ON ar.student_id = st.id
           JOIN attendance_sessions ses ON ses.id = ar.session_id AND ses.subject_id = $2
          WHERE st.id = ANY($1)
          GROUP BY st.id HAVING COUNT(*) >= 3`,
        [absentees, session.subject_id]
    );
    for (const r of rows.filter((x) => x.pct !== null && x.pct < threshold)) {
        const guardians = await query("SELECT user_id FROM student_guardians WHERE student_id = $1", [r.id]);
        await notifyUsers([r.user_id, ...guardians.rows.map((g) => g.user_id)], {
            type: "attendance",
            title: `Attendance shortage in ${sub.code}`,
            body: `Attendance is ${r.pct}% — below the required ${threshold}%.`,
            link: "/attendance",
        });
    }
}

/** Auto-close sessions whose time has run out (called periodically). */
async function closeExpiredSessions() {
    const { rows } = await query("SELECT id FROM attendance_sessions WHERE status = 'active' AND expires_at <= NOW()");
    for (const r of rows) await closeSession(null, r.id, { system: true }).catch((e) => console.error("auto-close:", e.message));
    return rows.length;
}

/** Manual marking by the session's faculty (fallback when camera/face fails). */
async function manualMark(req, sessionId, { studentId, status, reason }) {
    const session = await loadSession(sessionId);
    assertSessionOwner(req, session);
    // After a session has closed, any change is a correction and needs a real reason (audited).
    if (session.status === "closed" && !(reason && reason.trim().length >= 3)) {
        throw badRequest("This session has ended. Give a reason for the correction.");
    }
    const st = await query("SELECT id FROM students WHERE id = $1 AND section_id = $2", [studentId, session.section_id]);
    if (!st.rows[0]) throw badRequest("Student is not in this section");
    const { rows } = await query(
        `INSERT INTO attendance_records (session_id, student_id, status, method, corrected_by, correction_reason, corrected_at)
         VALUES ($1, $2, $3, 'manual', $4, $5, NOW())
         ON CONFLICT (session_id, student_id) DO UPDATE
            SET status = EXCLUDED.status, corrected_by = EXCLUDED.corrected_by,
                correction_reason = EXCLUDED.correction_reason, corrected_at = NOW()
         RETURNING *`,
        [sessionId, studentId, status, req.user.id, reason || "Marked manually by faculty"]
    );
    await audit(req, { action: "attendance.manual_mark", entity: "attendance_record", entityId: rows[0].id, after: rows[0] });
    emitToRoom(`session:${sessionId}`, "attendance:marked", { studentId, status, method: "manual" });
    return rows[0];
}

const DISCARD_WINDOW_MINUTES = 30;

/**
 * Throw away a session started by mistake: removes the session and every record it produced
 * (no absences remain). Allowed while it is running, or within 30 minutes of closing. Audited.
 */
async function discardSession(req, sessionId, reason) {
    return withTransaction(async (db) => {
        const { rows } = await db.query("SELECT * FROM attendance_sessions WHERE id = $1 FOR UPDATE", [sessionId]);
        const session = rows[0];
        if (!session) throw notFound("Attendance session");
        assertSessionOwner(req, session);
        if (session.status === "closed") {
            const closedMinutesAgo = (Date.now() - new Date(session.closed_at).getTime()) / 60000;
            if (closedMinutesAgo > DISCARD_WINDOW_MINUTES) {
                throw badRequest(`Sessions can only be discarded within ${DISCARD_WINDOW_MINUTES} minutes of ending. Correct individual records instead.`);
            }
        }
        const counts = (await db.query(
            "SELECT COUNT(*) FILTER (WHERE status IN ('present','late')) AS present, COUNT(*) AS total FROM attendance_records WHERE session_id = $1",
            [sessionId]
        )).rows[0];
        await db.query("DELETE FROM attendance_sessions WHERE id = $1", [sessionId]); // records & attempts cascade
        await audit(req, { action: "attendance.session.discard", entity: "attendance_session", entityId: sessionId, before: { ...session, qr_secret: undefined, records: counts }, after: { reason } }, db);
        emitToRoom(`session:${sessionId}`, "attendance:closed", { id: sessionId, discarded: true });
        return { discarded: true, removedRecords: counts.total };
    });
}

/** FR-ATT-12: authorized correction with audit trail. */
async function correctRecord(req, recordId, { status, reason }) {
    return withTransaction(async (db) => {
        const { rows } = await db.query(
            `SELECT ar.*, ses.faculty_id, ses.section_id, c.department_id
               FROM attendance_records ar
               JOIN attendance_sessions ses ON ses.id = ar.session_id
               JOIN sections sec ON sec.id = ses.section_id JOIN courses c ON c.id = sec.course_id
              WHERE ar.id = $1 FOR UPDATE OF ar`,
            [recordId]
        );
        const before = rows[0];
        if (!before) throw notFound("Attendance record");
        const allowed =
            req.scope.all || before.faculty_id === req.scope.facultyId || req.scope.departmentIds.includes(before.department_id);
        if (!allowed) throw forbidden();
        const upd = await db.query(
            `UPDATE attendance_records SET status = $2, corrected_by = $3, correction_reason = $4, corrected_at = NOW()
              WHERE id = $1 RETURNING *`,
            [recordId, status, req.user.id, reason]
        );
        await audit(req, { action: "attendance.correct", entity: "attendance_record", entityId: recordId, before, after: upd.rows[0] }, db);
        return upd.rows[0];
    });
}

/* ---------------- Student: scan + face ---------------- */

async function logAttempt(req, { sessionId, studentId, stage, success, reason, distance }) {
    await query(
        `INSERT INTO attendance_attempts (session_id, student_id, stage, success, reason, distance, ip)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [sessionId || null, studentId, stage, success, reason || null, distance ?? null, clientIp(req)]
    );
}

async function studentForUser(req) {
    if (!req.scope.studentId) throw forbidden("Only students can mark attendance");
    const { rows } = await query("SELECT id, user_id, section_id, status FROM students WHERE id = $1", [req.scope.studentId]);
    if (!rows[0] || rows[0].status !== "active") throw forbidden("Your student record is not active");
    return rows[0];
}

async function insertPresent(sessionId, studentId, method, distance) {
    const { rows } = await query(
        `INSERT INTO attendance_records (session_id, student_id, status, method, face_distance)
         VALUES ($1, $2, 'present', $3, $4)
         ON CONFLICT (session_id, student_id) DO NOTHING RETURNING *`,
        [sessionId, studentId, method, distance]
    );
    if (!rows[0]) throw conflict("Attendance already marked for this session");
    return rows[0];
}

async function scan(req, token) {
    const student = await studentForUser(req);
    const parsed = qr.parseToken(token);
    const fail = async (sessionId, reason, message, status = 400) => {
        await logAttempt(req, { sessionId, studentId: student.id, stage: "scan", success: false, reason });
        throw new AppError(status, "SCAN_REJECTED", message);
    };
    if (!parsed) await fail(null, "malformed_qr", "This is not a valid attendance QR code");

    const sesRow = await query("SELECT * FROM attendance_sessions WHERE id = $1", [parsed.sessionId]);
    const session = sesRow.rows[0];
    if (!session) await fail(null, "unknown_session", "Attendance session not found");
    if (session.status !== "active" || new Date(session.expires_at) <= new Date()) await fail(session.id, "session_closed", "This attendance session has ended");
    if (!qr.verifyToken(session, parsed)) await fail(session.id, "stale_or_invalid_qr", "QR code expired. Scan the code currently on screen.");
    if (session.section_id !== student.section_id) await fail(session.id, "wrong_section", "This session is not for your class", 403);

    const existing = await query("SELECT 1 FROM attendance_records WHERE session_id = $1 AND student_id = $2", [session.id, student.id]);
    if (existing.rowCount) await fail(session.id, "duplicate", "Attendance already marked for this session", 409);

    await logAttempt(req, { sessionId: session.id, studentId: student.id, stage: "scan", success: true });
    const info = await getSession(session.id);
    const sessionInfo = { id: info.id, subjectCode: info.subject_code, subjectName: info.subject_name, sectionLabel: info.section_label, facultyName: info.faculty_name };

    if (!session.require_face) {
        const record = await insertPresent(session.id, student.id, "qr", null);
        emitToRoom(`session:${session.id}`, "attendance:marked", { studentId: student.id, status: "present", method: "qr" });
        return { marked: true, faceRequired: false, session: sessionInfo, record };
    }
    const fe = await query("SELECT 1 FROM face_embeddings WHERE student_id = $1", [student.id]);
    if (!fe.rowCount) throw new AppError(412, "FACE_NOT_REGISTERED", "Register your face before marking attendance");

    const seconds = await getSetting("attendance.scan_ticket_seconds");
    return { marked: false, faceRequired: true, session: sessionInfo, scanTicket: qr.issueScanTicket(session.id, student.id, seconds), ticketSeconds: seconds };
}

const MAX_FACE_ATTEMPTS = 5;

async function verifyFace(req, { scanTicket, descriptor }) {
    const student = await studentForUser(req);
    const ticket = qr.verifyScanTicket(scanTicket);
    if (!ticket || ticket.stu !== student.id) throw new AppError(400, "TICKET_INVALID", "Scan expired. Please scan the QR code again.");

    const session = await loadSession(ticket.sid);
    if (session.status !== "active" || new Date(session.expires_at) <= new Date()) {
        throw new AppError(410, "SESSION_CLOSED", "This attendance session has ended");
    }
    const recent = await query(
        `SELECT COUNT(*) AS n FROM attendance_attempts
          WHERE session_id = $1 AND student_id = $2 AND stage = 'face' AND NOT success`,
        [session.id, student.id]
    );
    if (recent.rows[0].n >= MAX_FACE_ATTEMPTS) {
        throw new AppError(429, "TOO_MANY_ATTEMPTS", "Too many failed face checks. Ask your faculty to mark you manually.");
    }
    if (!face.isDescriptor(descriptor)) {
        await logAttempt(req, { sessionId: session.id, studentId: student.id, stage: "face", success: false, reason: "invalid_descriptor" });
        throw badRequest("Invalid face data");
    }
    const { rows } = await query("SELECT descriptor FROM face_embeddings WHERE student_id = $1", [student.id]);
    if (!rows[0]) throw new AppError(412, "FACE_NOT_REGISTERED", "Register your face before marking attendance");

    const dist = face.distance(rows[0].descriptor, descriptor);
    const threshold = Number(await getSetting("attendance.face_distance_threshold"));
    const rounded = Math.round(dist * 10000) / 10000;
    if (dist > threshold) {
        await logAttempt(req, { sessionId: session.id, studentId: student.id, stage: "face", success: false, reason: "face_mismatch", distance: rounded });
        const left = MAX_FACE_ATTEMPTS - recent.rows[0].n - 1;
        throw new AppError(403, "FACE_MISMATCH", `Face did not match. ${left > 0 ? `${left} attempt(s) left.` : "No attempts left."}`);
    }
    await logAttempt(req, { sessionId: session.id, studentId: student.id, stage: "face", success: true, distance: rounded });
    const record = await insertPresent(session.id, student.id, "qr_face", rounded);
    emitToRoom(`session:${session.id}`, "attendance:marked", { studentId: student.id, status: "present", method: "qr_face" });
    return { marked: true, record: { id: record.id, status: record.status, markedAt: record.marked_at } };
}

/* ---------------- Face enrollment (biometric data) ---------------- */

async function faceStatus(req) {
    const student = await studentForUser(req);
    const { rows } = await query(
        `SELECT fe.consent_at, fe.samples, fe.updated_at, st.face_enrollment_locked
           FROM students st LEFT JOIN face_embeddings fe ON fe.student_id = st.id WHERE st.id = $1`,
        [student.id]
    );
    const r = rows[0];
    return {
        registered: !!r.consent_at,
        registeredAt: r.updated_at,
        consentAt: r.consent_at,
        samples: r.samples,
        canEnroll: !r.consent_at && !r.face_enrollment_locked,
        locked: r.face_enrollment_locked,
    };
}

async function registerFace(req, { descriptors, consent }) {
    const student = await studentForUser(req);
    if (consent !== true) throw badRequest("Biometric consent is required to register your face");
    if (!Array.isArray(descriptors) || descriptors.length < 3 || descriptors.length > 10 || !descriptors.every(face.isDescriptor)) {
        throw badRequest("Provide between 3 and 10 valid face samples");
    }
    // All samples must be the same person.
    if (face.maxPairwise(descriptors) > 0.55) throw badRequest("Face samples are inconsistent. Make sure only your face is visible and try again.");

    return withTransaction(async (db) => {
        const st = await db.query("SELECT face_enrollment_locked FROM students WHERE id = $1 FOR UPDATE", [student.id]);
        const existing = await db.query("SELECT 1 FROM face_embeddings WHERE student_id = $1", [student.id]);
        if (existing.rowCount) throw conflict("Face already registered. Ask an administrator to reset it.");
        if (st.rows[0].face_enrollment_locked) throw forbidden("Face re-registration needs administrator approval");

        await db.query(
            `INSERT INTO face_embeddings (student_id, descriptor, samples, consent_at) VALUES ($1, $2, $3, NOW())`,
            [student.id, JSON.stringify(face.mean(descriptors)), descriptors.length]
        );
        // Lock further self-enrollment: changes now require an admin reset.
        await db.query("UPDATE students SET face_enrollment_locked = TRUE WHERE id = $1", [student.id]);
        await audit(req, { action: "face.register", entity: "student", entityId: student.id, after: { samples: descriptors.length } }, db);
        return { registered: true };
    });
}

/** Consent withdrawal / deletion by the student (DPDP). Re-enrollment then needs an admin. */
async function deleteOwnFace(req) {
    const student = await studentForUser(req);
    const { rowCount } = await query("DELETE FROM face_embeddings WHERE student_id = $1", [student.id]);
    if (!rowCount) throw notFound("Face registration");
    await audit(req, { action: "face.delete_by_student", entity: "student", entityId: student.id });
    return { deleted: true };
}

/** Admin: delete face data and allow the student to enroll again. */
async function adminResetFace(req, studentId) {
    return withTransaction(async (db) => {
        const st = await db.query("SELECT id FROM students WHERE id = $1", [studentId]);
        if (!st.rowCount) throw notFound("Student");
        const del = await db.query("DELETE FROM face_embeddings WHERE student_id = $1", [studentId]);
        await db.query("UPDATE students SET face_enrollment_locked = FALSE WHERE id = $1", [studentId]);
        await audit(req, { action: "face.reset_by_admin", entity: "student", entityId: studentId, after: { hadData: del.rowCount > 0 } }, db);
        return { reset: true };
    });
}

module.exports = {
    createSession, getSession, listSessions, sessionRoster, currentQr, closeSession, closeExpiredSessions,
    manualMark, discardSession, correctRecord, scan, verifyFace, faceStatus, registerFace, deleteOwnFace, adminResetFace, assertSessionOwner,
};
