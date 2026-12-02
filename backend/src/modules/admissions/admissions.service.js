// Admissions: public applications, review workflow, merit list, enrollment into students.
const { query, withTransaction } = require("../../db");
const { badRequest, conflict, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const students = require("../students/students.service");

const STATUSES = ["submitted", "under_review", "shortlisted", "approved", "rejected", "waitlisted", "enrolled"];

/** Allowed manual transitions (enrolled is reached only through enroll()). */
const TRANSITIONS = {
    submitted: ["under_review", "rejected"],
    under_review: ["shortlisted", "waitlisted", "rejected"],
    shortlisted: ["approved", "waitlisted", "rejected"],
    waitlisted: ["shortlisted", "approved", "rejected"],
    approved: ["waitlisted", "rejected"],
    rejected: ["under_review"],
    enrolled: [],
};

const DOC_KEYS = ["photo", "marksheet", "dob_proof", "id_proof", "transfer_certificate"];

/** Courses currently accepting applications. */
async function openCourses() {
    const { rows } = await query(
        `SELECT c.id, c.name, c.code, d.name AS department_name, s.last_date, s.intake_capacity
           FROM admission_settings s JOIN courses c ON c.id = s.course_id JOIN departments d ON d.id = c.department_id
          WHERE s.is_open AND (s.last_date IS NULL OR s.last_date >= CURRENT_DATE)
          ORDER BY d.name, c.name`
    );
    return rows;
}

/** Next sequential application number, e.g. APP-2026-00042 (row-locked counter). */
async function nextApplicationNo(db) {
    const year = new Date().getFullYear();
    const { rows } = await db.query(
        `INSERT INTO admission_counters (year, last_seq) VALUES ($1, 1)
         ON CONFLICT (year) DO UPDATE SET last_seq = admission_counters.last_seq + 1
         RETURNING last_seq`,
        [year]
    );
    return `APP-${year}-${String(rows[0].last_seq).padStart(5, "0")}`;
}

async function submitApplication(req, d, files) {
    return withTransaction(async (db) => {
        const course = (
            await db.query(
                `SELECT c.id FROM admission_settings s JOIN courses c ON c.id = s.course_id
                  WHERE s.course_id = $1 AND s.is_open AND (s.last_date IS NULL OR s.last_date >= CURRENT_DATE)`,
                [d.courseId]
            )
        ).rows[0];
        if (!course) throw badRequest("Admissions are not open for the selected course");
        const dup = await db.query(
            `SELECT 1 FROM admission_applications WHERE LOWER(email) = LOWER($1) AND course_id = $2 AND status <> 'rejected'`,
            [d.email, d.courseId]
        );
        if (dup.rowCount) throw conflict("An application for this course with this email already exists. Check its status instead.");
        const applicationNo = await nextApplicationNo(db);
        const { rows } = await db.query(
            `INSERT INTO admission_applications (application_no, course_id, full_name, date_of_birth, gender, email, phone, address,
                    guardian_name, guardian_relation, guardian_phone, guardian_email, previous_school, previous_board, marks_percent,
                    photo_path, photo_name, photo_mime, marksheet_path, marksheet_name, marksheet_mime, declaration_accepted, submitted_ip)
             VALUES ($1,$2,$3,$4,$5,LOWER($6),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,TRUE,$22)
             RETURNING id, application_no, status, created_at`,
            [applicationNo, d.courseId, d.fullName, d.dateOfBirth, d.gender, d.email, d.phone, d.address, d.guardianName,
             d.guardianRelation || null, d.guardianPhone, d.guardianEmail || null, d.previousSchool, d.previousBoard, d.marksPercent,
             files.photo.filename, files.photo.originalname, files.photo.mimetype,
             files.marksheet.filename, files.marksheet.originalname, files.marksheet.mimetype, req.ip || null]
        );
        await db.query("INSERT INTO admission_status_history (application_id, from_status, to_status) VALUES ($1, NULL, 'submitted')", [rows[0].id]);
        await audit(req, { action: "admission.apply", entity: "admission_application", entityId: rows[0].id, after: { applicationNo, courseId: d.courseId } }, db);
        return rows[0];
    });
}

/** Public status check: only matches when the email agrees. Reveals status + remarks only. */
async function publicStatus(applicationNo, email) {
    const { rows } = await query(
        `SELECT a.application_no, a.status, a.remarks, a.created_at AS submitted_at, a.updated_at, c.name AS course_name
           FROM admission_applications a JOIN courses c ON c.id = a.course_id
          WHERE a.application_no = $1 AND LOWER(a.email) = LOWER($2)`,
        [applicationNo.toUpperCase(), email]
    );
    if (!rows[0]) throw notFound("Application with these details");
    return rows[0];
}

const LIST_SELECT = `
    SELECT a.id, a.application_no, a.course_id, c.code AS course_code, c.name AS course_name, c.department_id,
           a.full_name, a.email, a.phone, a.date_of_birth, a.gender, a.marks_percent, a.previous_board, a.status,
           a.remarks, a.docs_verified, a.student_id, a.created_at, a.updated_at
      FROM admission_applications a JOIN courses c ON c.id = a.course_id`;

async function list({ status, courseId, search, limit, offset }) {
    const params = [];
    const where = [];
    const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace(/\?/g, `$${params.length}`));
    };
    if (status) add("a.status = ?", status);
    if (courseId) add("a.course_id = ?", courseId);
    if (search) add("(a.full_name ILIKE ? OR a.email ILIKE ? OR a.application_no ILIKE ? OR a.phone ILIKE ?)", `%${search}%`);
    const whereSql = where.length ? where.join(" AND ") : "TRUE";
    const total = (await query(`SELECT COUNT(*) AS n FROM admission_applications a WHERE ${whereSql}`, params)).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `${LIST_SELECT} WHERE ${whereSql} ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

async function get(id) {
    const { rows } = await query(
        `SELECT a.*, c.code AS course_code, c.name AS course_name, c.department_id, d.name AS department_name,
                ru.full_name AS reviewed_by_name, st.student_code
           FROM admission_applications a JOIN courses c ON c.id = a.course_id JOIN departments d ON d.id = c.department_id
           LEFT JOIN users ru ON ru.id = a.reviewed_by LEFT JOIN students st ON st.id = a.student_id
          WHERE a.id = $1`,
        [id]
    );
    if (!rows[0]) throw notFound("Application");
    const a = rows[0];
    const history = (
        await query(
            `SELECT h.from_status, h.to_status, h.remarks, h.created_at, u.full_name AS changed_by_name
               FROM admission_status_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.application_id = $1 ORDER BY h.created_at, h.id`,
            [id]
        )
    ).rows;
    // Never expose stored file names/paths; documents are fetched via the authorized download endpoint.
    const { photo_path, marksheet_path, submitted_ip, ...safe } = a;
    return { ...safe, has_photo: !!photo_path, has_marksheet: !!marksheet_path, history, allowed_transitions: TRANSITIONS[a.status] };
}

async function changeStatus(req, id, { status, remarks }) {
    return withTransaction(async (db) => {
        const a = (await db.query("SELECT * FROM admission_applications WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!a) throw notFound("Application");
        if (!TRANSITIONS[a.status].includes(status)) throw badRequest(`Cannot move an application from ${a.status} to ${status}`);
        if (status === "rejected" && !remarks) throw badRequest("Give a reason when rejecting");
        const { rows } = await db.query(
            `UPDATE admission_applications SET status = $2, remarks = COALESCE($3, remarks), reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW()
              WHERE id = $1 RETURNING id, application_no, status, remarks`,
            [id, status, remarks || null, req.user.id]
        );
        await db.query(
            "INSERT INTO admission_status_history (application_id, from_status, to_status, remarks, changed_by) VALUES ($1,$2,$3,$4,$5)",
            [id, a.status, status, remarks || null, req.user.id]
        );
        await audit(req, { action: "admission.status", entity: "admission_application", entityId: id, before: { status: a.status }, after: { status, remarks } }, db);
        return rows[0];
    });
}

async function setVerification(req, id, checks) {
    return withTransaction(async (db) => {
        const a = (await db.query("SELECT id, docs_verified FROM admission_applications WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!a) throw notFound("Application");
        const next = { ...a.docs_verified };
        for (const k of DOC_KEYS) if (checks[k] !== undefined) next[k] = !!checks[k];
        const { rows } = await db.query(
            "UPDATE admission_applications SET docs_verified = $2, updated_at = NOW() WHERE id = $1 RETURNING id, docs_verified",
            [id, JSON.stringify(next)]
        );
        await audit(req, { action: "admission.verify_docs", entity: "admission_application", entityId: id, before: a.docs_verified, after: next }, db);
        return rows[0];
    });
}

/** Merit list per course: active applications ranked by marks (ties: earlier submission first). */
async function meritList(courseId) {
    const { rows } = await query(
        `SELECT RANK() OVER (ORDER BY a.marks_percent DESC) AS rank, a.id, a.application_no, a.full_name, a.email, a.phone,
                a.marks_percent, a.previous_board, a.previous_school, a.status, a.created_at
           FROM admission_applications a
          WHERE a.course_id = $1 AND a.status <> 'rejected'
          ORDER BY a.marks_percent DESC, a.created_at, a.id`,
        [courseId]
    );
    return rows;
}

/**
 * Enroll an approved application: creates the student account + record (students.service.create) in one
 * transaction, marks the application enrolled, then optionally links/creates the parent account.
 */
async function enroll(req, id, opts) {
    const result = await withTransaction(async (db) => {
        const a = (await db.query("SELECT * FROM admission_applications WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!a) throw notFound("Application");
        if (a.status === "enrolled" || a.student_id) throw conflict("This application is already enrolled");
        if (a.status !== "approved") throw badRequest("Only approved applications can be enrolled");
        const course = (await db.query("SELECT id, department_id FROM courses WHERE id = $1", [a.course_id])).rows[0];
        const setting = (await db.query("SELECT intake_capacity FROM admission_settings WHERE course_id = $1 FOR UPDATE", [a.course_id])).rows[0];
        if (setting?.intake_capacity) {
            const n = (
                await db.query(
                    `SELECT COUNT(*) AS n FROM admission_applications
                      WHERE course_id = $1 AND status = 'enrolled' AND EXTRACT(YEAR FROM enrolled_at) = EXTRACT(YEAR FROM NOW())`,
                    [a.course_id]
                )
            ).rows[0].n;
            if (n >= setting.intake_capacity) throw conflict(`Intake capacity (${setting.intake_capacity}) for this course is full`);
        }
        const { student, temporaryPassword } = await students.create(
            req,
            {
                email: opts.email || a.email,
                fullName: a.full_name,
                phone: a.phone,
                admissionNo: opts.admissionNo || a.application_no,
                dateOfBirth: a.date_of_birth,
                gender: a.gender,
                address: a.address,
                departmentId: course.department_id,
                courseId: a.course_id,
                sectionId: opts.sectionId || null,
                admissionDate: opts.admissionDate,
                guardianName: a.guardian_name,
                guardianPhone: a.guardian_phone,
                guardianEmail: a.guardian_email,
                guardianRelation: a.guardian_relation,
            },
            db
        );
        await db.query(
            `UPDATE admission_applications SET status = 'enrolled', student_id = $2, enrolled_by = $3, enrolled_at = NOW(), updated_at = NOW()
              WHERE id = $1`,
            [id, student.id, req.user.id]
        );
        await db.query(
            "INSERT INTO admission_status_history (application_id, from_status, to_status, remarks, changed_by) VALUES ($1,'approved','enrolled',$2,$3)",
            [id, `Student ${student.student_code}`, req.user.id]
        );
        await audit(req, { action: "admission.enroll", entity: "admission_application", entityId: id, after: { studentId: student.id, studentCode: student.student_code } }, db);
        return { application: a, student, temporaryPassword };
    });

    const a = result.application;
    const out = {
        studentId: result.student.id,
        studentCode: result.student.student_code,
        email: (opts.email || a.email).toLowerCase(),
        temporaryPassword: result.temporaryPassword,
        parent: null,
    };
    // addGuardian opens its own transaction, so it runs after the enrollment commits.
    if (opts.createParentAccount && a.guardian_email) {
        try {
            const g = await students.addGuardian(req, result.student.id, {
                email: a.guardian_email,
                fullName: a.guardian_name,
                phone: a.guardian_phone,
                relation: a.guardian_relation,
            });
            out.parent = { userId: g.userId, email: a.guardian_email.toLowerCase(), temporaryPassword: g.temporaryPassword, linkedExisting: !g.temporaryPassword };
        } catch (err) {
            out.parent = { error: `Student enrolled, but the parent account could not be created: ${err.message}` };
        }
    }
    return out;
}

async function settingsList() {
    const { rows } = await query(
        `SELECT c.id AS course_id, c.code, c.name, d.name AS department_name,
                COALESCE(s.is_open, FALSE) AS is_open, s.intake_capacity, s.last_date, s.notes, s.updated_at,
                (SELECT COUNT(*) FROM admission_applications a WHERE a.course_id = c.id) AS applications,
                (SELECT COUNT(*) FROM admission_applications a WHERE a.course_id = c.id AND a.status = 'enrolled') AS enrolled
           FROM courses c JOIN departments d ON d.id = c.department_id
           LEFT JOIN admission_settings s ON s.course_id = c.id
          ORDER BY d.name, c.name`
    );
    return rows;
}

async function saveSetting(req, courseId, { isOpen, intakeCapacity, lastDate, notes }) {
    const c = await query("SELECT 1 FROM courses WHERE id = $1", [courseId]);
    if (!c.rowCount) throw notFound("Course");
    const before = (await query("SELECT * FROM admission_settings WHERE course_id = $1", [courseId])).rows[0] || null;
    const { rows } = await query(
        `INSERT INTO admission_settings (course_id, is_open, intake_capacity, last_date, notes, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,NOW())
         ON CONFLICT (course_id) DO UPDATE SET is_open = EXCLUDED.is_open, intake_capacity = EXCLUDED.intake_capacity,
                last_date = EXCLUDED.last_date, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         RETURNING *`,
        [courseId, isOpen, intakeCapacity ?? null, lastDate || null, notes || null, req.user.id]
    );
    await audit(req, { action: "admission.settings", entity: "admission_settings", entityId: courseId, before, after: rows[0] });
    return rows[0];
}

async function stats() {
    const { rows } = await query("SELECT status, COUNT(*) AS n FROM admission_applications GROUP BY status");
    const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const r of rows) out[r.status] = r.n;
    out.total = rows.reduce((t, r) => t + r.n, 0);
    return out;
}

module.exports = {
    STATUSES, TRANSITIONS, DOC_KEYS, openCourses, submitApplication, publicStatus, list, get, changeStatus, setVerification,
    meritList, enroll, settingsList, saveSetting, stats, nextApplicationNo,
};
