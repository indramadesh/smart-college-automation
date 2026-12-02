const { query, withTransaction } = require("../../db");
const { badRequest, notFound, forbidden, conflict } = require("../../core/errors");
const { studentScopeSql, canAccessStudent } = require("../../core/rbac");
const { audit } = require("../../core/audit");
const { createUser } = require("../users/users.service");

const SELECT = `
    SELECT s.id, s.user_id, s.student_code, s.admission_no, s.date_of_birth, s.gender, s.address,
           s.department_id, s.course_id, s.section_id, s.admission_date, s.status,
           s.guardian_name, s.guardian_phone, s.guardian_email, s.guardian_relation, s.created_at,
           u.full_name, u.email, u.phone, u.is_active,
           d.name AS department_name, d.code AS department_code,
           c.name AS course_name, c.code AS course_code,
           sec.semester, sec.name AS section_name,
           CASE WHEN sec.id IS NOT NULL THEN c.code || '-S' || sec.semester || '-' || sec.name END AS section_label,
           ay.name AS academic_year_name,
           (fe.student_id IS NOT NULL) AS face_registered
      FROM students s
      JOIN users u ON u.id = s.user_id
      JOIN departments d ON d.id = s.department_id
      JOIN courses c ON c.id = s.course_id
      LEFT JOIN sections sec ON sec.id = s.section_id
      LEFT JOIN academic_years ay ON ay.id = sec.academic_year_id
      LEFT JOIN face_embeddings fe ON fe.student_id = s.id`;

async function list(scope, { search, departmentId, courseId, sectionId, status, limit, offset }) {
    const params = [];
    const where = [studentScopeSql(scope, "s", params)];
    // `?` in the clause is replaced by this value's placeholder (may appear several times).
    const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace(/\?/g, `$${params.length}`));
    };
    if (search) add("(u.full_name ILIKE ? OR s.student_code ILIKE ? OR s.admission_no ILIKE ? OR u.email ILIKE ?)", `%${search}%`);
    if (departmentId) add("s.department_id = ?", departmentId);
    if (courseId) add("s.course_id = ?", courseId);
    if (sectionId) add("s.section_id = ?", sectionId);
    if (status) add("s.status = ?", status);
    const whereSql = where.join(" AND ");
    const total = (await query(`SELECT COUNT(*) AS n FROM students s JOIN users u ON u.id = s.user_id WHERE ${whereSql}`, params)).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `${SELECT} WHERE ${whereSql} ORDER BY s.student_code LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

async function get(scope, id) {
    if (!(await canAccessStudent(scope, id))) throw forbidden();
    const { rows } = await query(`${SELECT} WHERE s.id = $1`, [id]);
    if (!rows[0]) throw notFound("Student");
    const guardians = await query(
        `SELECT u.id AS user_id, u.full_name, u.email, u.phone, sg.relation
           FROM student_guardians sg JOIN users u ON u.id = sg.user_id WHERE sg.student_id = $1`,
        [id]
    );
    return { ...rows[0], guardians: guardians.rows };
}

/** Generate a unique student ID such as 2026CSE0042 (FR-STU-02). Must run inside a transaction. */
async function nextStudentCode(db, departmentId) {
    const { rows } = await db.query("SELECT code FROM departments WHERE id = $1", [departmentId]);
    if (!rows[0]) throw badRequest("Department not found");
    const prefix = `${new Date().getFullYear()}${rows[0].code}`;
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`student_code:${prefix}`]);
    const { rows: last } = await db.query(
        `SELECT student_code FROM students WHERE student_code LIKE $1 ORDER BY student_code DESC LIMIT 1`,
        [`${prefix}%`]
    );
    const seq = last[0] ? parseInt(last[0].student_code.slice(prefix.length), 10) + 1 : 1;
    return `${prefix}${String(seq).padStart(4, "0")}`;
}

/** Ensure the section (if any) matches the course, and the course matches the department. */
async function checkAllocation(db, { departmentId, courseId, sectionId }) {
    const { rows } = await db.query("SELECT department_id FROM courses WHERE id = $1", [courseId]);
    if (!rows[0]) throw badRequest("Course not found");
    if (rows[0].department_id !== departmentId) throw badRequest("Course does not belong to the selected department");
    if (sectionId) {
        const sec = await db.query("SELECT course_id FROM sections WHERE id = $1", [sectionId]);
        if (!sec.rows[0] || sec.rows[0].course_id !== courseId) throw badRequest("Section does not belong to the selected course");
    }
}

async function create(req, data, db) {
    await checkAllocation(db, data);
    const { user, temporaryPassword } = await createUser(db, req.user, {
        email: data.email,
        fullName: data.fullName,
        phone: data.phone,
        password: data.password,
        roles: ["student"],
    });
    const code = data.studentCode || (await nextStudentCode(db, data.departmentId));
    const { rows } = await db.query(
        `INSERT INTO students (user_id, student_code, admission_no, date_of_birth, gender, address, department_id, course_id,
                               section_id, admission_date, status, guardian_name, guardian_phone, guardian_email, guardian_relation)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10, CURRENT_DATE),$11,$12,$13,$14,$15) RETURNING *`,
        [
            user.id,
            code,
            data.admissionNo,
            data.dateOfBirth || null,
            data.gender || null,
            data.address || null,
            data.departmentId,
            data.courseId,
            data.sectionId || null,
            data.admissionDate || null,
            data.status || "active",
            data.guardianName || null,
            data.guardianPhone || null,
            data.guardianEmail || null,
            data.guardianRelation || null,
        ]
    );
    await audit(req, { action: "student.create", entity: "student", entityId: rows[0].id, after: rows[0] }, db);
    return { student: rows[0], temporaryPassword };
}

const UPDATABLE = {
    admissionNo: "admission_no",
    dateOfBirth: "date_of_birth",
    gender: "gender",
    address: "address",
    departmentId: "department_id",
    courseId: "course_id",
    sectionId: "section_id",
    admissionDate: "admission_date",
    status: "status",
    guardianName: "guardian_name",
    guardianPhone: "guardian_phone",
    guardianEmail: "guardian_email",
    guardianRelation: "guardian_relation",
};

async function update(req, id, data) {
    return withTransaction(async (db) => {
        const before = (await db.query("SELECT * FROM students WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!before) throw notFound("Student");
        const merged = {
            departmentId: data.departmentId ?? before.department_id,
            courseId: data.courseId ?? before.course_id,
            sectionId: data.sectionId !== undefined ? data.sectionId : before.section_id,
        };
        await checkAllocation(db, merged);

        const sets = [];
        const vals = [id];
        for (const [k, col] of Object.entries(UPDATABLE)) {
            if (data[k] !== undefined) {
                vals.push(data[k] === "" ? null : data[k]);
                sets.push(`${col} = $${vals.length}`);
            }
        }
        if (sets.length) await db.query(`UPDATE students SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1`, vals);
        if (data.fullName || data.phone !== undefined || data.email) {
            await db.query(
                `UPDATE users SET full_name = COALESCE($2, full_name), phone = COALESCE($3, phone),
                        email = COALESCE(LOWER($4), email), updated_at = NOW() WHERE id = $1`,
                [before.user_id, data.fullName || null, data.phone || null, data.email || null]
            );
        }
        // Keep the login account in sync with the student status.
        if (data.status) {
            await db.query("UPDATE users SET is_active = $2 WHERE id = $1", [before.user_id, data.status === "active"]);
        }
        const after = (await db.query("SELECT * FROM students WHERE id = $1", [id])).rows[0];
        await audit(req, { action: "student.update", entity: "student", entityId: id, before, after }, db);
        return after;
    });
}

/** Link (or create) a parent account for a student. */
async function addGuardian(req, studentId, { email, fullName, phone, relation }) {
    return withTransaction(async (db) => {
        const s = await db.query("SELECT id FROM students WHERE id = $1", [studentId]);
        if (!s.rows[0]) throw notFound("Student");
        let temporaryPassword = null;
        let userId;
        const existing = await db.query(
            `SELECT u.id, COALESCE(array_agg(r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
               FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
              WHERE LOWER(u.email) = LOWER($1) AND u.deleted_at IS NULL GROUP BY u.id`,
            [email]
        );
        if (existing.rows[0]) {
            // Only an existing PARENT account may be linked to another child. Turning any other account
            // (a student, staff member, …) into a parent would silently give it access to this student's records.
            const roles = existing.rows[0].roles;
            if (!(roles.length === 1 && roles[0] === "parent")) {
                throw conflict("This email belongs to an existing non-parent account. Use the guardian's own email address.");
            }
            userId = existing.rows[0].id;
        } else {
            const r = await createUser(db, req.user, { email, fullName, phone, roles: ["parent"] });
            userId = r.user.id;
            temporaryPassword = r.temporaryPassword;
        }
        await db.query(
            `INSERT INTO student_guardians (student_id, user_id, relation) VALUES ($1, $2, $3)
             ON CONFLICT (student_id, user_id) DO UPDATE SET relation = EXCLUDED.relation`,
            [studentId, userId, relation || null]
        );
        await audit(req, { action: "student.guardian.link", entity: "student", entityId: studentId, after: { userId, relation } }, db);
        return { userId, temporaryPassword };
    });
}

module.exports = { list, get, create, update, addGuardian, nextStudentCode };
