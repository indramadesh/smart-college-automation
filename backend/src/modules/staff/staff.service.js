// Non-teaching staff directory: profiles linked to login accounts with a role matching the staff type.
const { query, withTransaction } = require("../../db");
const { badRequest, conflict, forbidden, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { createUser } = require("../users/users.service");

const STAFF_TYPES = [
    "accountant", "librarian", "lab_staff", "office_staff", "exam_controller", "admissions_officer",
    "hostel_warden", "transport_manager", "placement_officer", "security", "vendor", "other",
];

/** Login role granted for each staff type ('other' gets the generic office staff role). */
const ROLE_FOR_TYPE = Object.fromEntries(STAFF_TYPES.map((t) => [t, t === "other" ? "office_staff" : t]));

const SELECT = `
    SELECT sm.id, sm.user_id, sm.employee_code, sm.staff_type, sm.department_id, sm.designation, sm.joining_date,
           sm.blood_group, sm.emergency_contact_name, sm.emergency_contact_phone, sm.status, sm.created_at,
           u.full_name, u.email, u.phone, u.is_active,
           d.name AS department_name, d.code AS department_code,
           COALESCE((SELECT json_agg(json_build_object('id', cr.id, 'name', cr.name, 'building', cr.building) ORDER BY cr.name)
                       FROM staff_lab_assignments la JOIN classrooms cr ON cr.id = la.classroom_id
                      WHERE la.staff_id = sm.id), '[]') AS labs
      FROM staff_members sm
      JOIN users u ON u.id = sm.user_id
      LEFT JOIN departments d ON d.id = sm.department_id`;

async function list({ search, staffType, status, departmentId, limit, offset }) {
    const params = [];
    const where = ["u.deleted_at IS NULL"];
    const add = (sql, v) => {
        params.push(v);
        where.push(sql.replace(/\?/g, `$${params.length}`));
    };
    if (search) add("(u.full_name ILIKE ? OR u.email ILIKE ? OR sm.employee_code ILIKE ? OR sm.designation ILIKE ?)", `%${search}%`);
    if (staffType) add("sm.staff_type = ?", staffType);
    if (status) add("sm.status = ?", status);
    if (departmentId) add("sm.department_id = ?", departmentId);
    const whereSql = where.join(" AND ");
    const total = (await query(`SELECT COUNT(*) AS n FROM staff_members sm JOIN users u ON u.id = sm.user_id WHERE ${whereSql}`, params)).rows[0].n;
    params.push(limit, offset);
    const { rows } = await query(
        `${SELECT} WHERE ${whereSql} ORDER BY sm.employee_code LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
    return { rows, total };
}

async function get(id) {
    const { rows } = await query(`${SELECT} WHERE sm.id = $1`, [id]);
    if (!rows[0]) throw notFound("Staff member");
    return rows[0];
}

async function getByUser(userId) {
    const { rows } = await query(`${SELECT} WHERE sm.user_id = $1`, [userId]);
    return rows[0] || null;
}

/** Next employee code (EMP0007). Must run inside a transaction. */
async function nextEmployeeCode(db) {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('staff.employee_code'))");
    const { rows } = await db.query(
        `SELECT COALESCE(MAX(SUBSTRING(employee_code FROM 4)::int), 0) AS n FROM staff_members WHERE employee_code ~ '^EMP[0-9]+$'`
    );
    return `EMP${String(rows[0].n + 1).padStart(4, "0")}`;
}

async function grantRole(db, userId, role) {
    await db.query(
        "INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING",
        [userId, role]
    );
}

/**
 * Create a staff member (and the login account). With linkExisting, an existing account with the same
 * email that has no staff profile yet is attached instead (and given the role).
 */
async function create(req, data, db) {
    const role = ROLE_FOR_TYPE[data.staffType];
    const exists = (await db.query("SELECT 1 FROM roles WHERE key = $1", [role])).rowCount;
    if (!exists) throw badRequest(`Role '${role}' does not exist yet`);
    if (data.departmentId) {
        const d = await db.query("SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL", [data.departmentId]);
        if (!d.rowCount) throw badRequest("Department not found");
    }
    let userId;
    let temporaryPassword = null;
    const existing = (await db.query("SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL", [data.email])).rows[0];
    if (existing) {
        if (!data.linkExisting) throw conflict("An account with this email already exists (use 'link existing account')");
        const has = await db.query("SELECT 1 FROM staff_members WHERE user_id = $1", [existing.id]);
        if (has.rowCount) throw conflict("This account already has a staff profile");
        await assertNotProtected(db, req, existing.id);
        userId = existing.id;
        await grantRole(db, userId, role);
    } else {
        const r = await createUser(db, req.user, {
            email: data.email,
            fullName: data.fullName,
            phone: data.phone,
            password: data.password,
            roles: [role],
        });
        userId = r.user.id;
        temporaryPassword = r.temporaryPassword;
    }
    const code = await nextEmployeeCode(db);
    const { rows } = await db.query(
        `INSERT INTO staff_members (user_id, employee_code, staff_type, department_id, designation, joining_date, blood_group,
                                    emergency_contact_name, emergency_contact_phone, status)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6, CURRENT_DATE),$7,$8,$9,'active') RETURNING *`,
        [userId, code, data.staffType, data.departmentId || null, data.designation || null, data.joiningDate || null,
         data.bloodGroup || null, data.emergencyContactName || null, data.emergencyContactPhone || null]
    );
    await audit(req, { action: "staff.create", entity: "staff", entityId: rows[0].id, after: { ...rows[0], role } }, db);
    return { staff: rows[0], temporaryPassword, role };
}

const UPDATABLE = {
    departmentId: "department_id",
    designation: "designation",
    joiningDate: "joining_date",
    bloodGroup: "blood_group",
    emergencyContactName: "emergency_contact_name",
    emergencyContactPhone: "emergency_contact_phone",
    status: "status",
    staffType: "staff_type",
};

/** Same rule as the users module: only a super admin may modify a super admin account. */
async function assertNotProtected(db, req, userId) {
    if (req.user.roles.includes("super_admin")) return;
    const { rowCount } = await db.query(
        "SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.key = 'super_admin'",
        [userId]
    );
    if (rowCount) throw forbidden("Only a super administrator can modify a super administrator account");
}

async function update(req, id, data) {
    return withTransaction(async (db) => {
        const before = (await db.query("SELECT * FROM staff_members WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!before) throw notFound("Staff member");
        await assertNotProtected(db, req, before.user_id);
        const sets = [];
        const vals = [id];
        for (const [k, col] of Object.entries(UPDATABLE)) {
            if (data[k] !== undefined) {
                vals.push(data[k] === "" ? null : data[k]);
                sets.push(`${col} = $${vals.length}`);
            }
        }
        if (sets.length) await db.query(`UPDATE staff_members SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1`, vals);
        if (data.fullName || data.phone !== undefined) {
            await db.query(
                "UPDATE users SET full_name = COALESCE($2, full_name), phone = COALESCE($3, phone), updated_at = NOW() WHERE id = $1",
                [before.user_id, data.fullName || null, data.phone || null]
            );
        }
        // Staff type change swaps the login role.
        if (data.staffType && data.staffType !== before.staff_type) {
            const oldRole = ROLE_FOR_TYPE[before.staff_type];
            const newRole = ROLE_FOR_TYPE[data.staffType];
            if (oldRole !== newRole) {
                await db.query("DELETE FROM user_roles WHERE user_id = $1 AND role_id = (SELECT id FROM roles WHERE key = $2)", [before.user_id, oldRole]);
                await grantRole(db, before.user_id, newRole);
            }
            if (data.staffType !== "lab_staff") await db.query("DELETE FROM staff_lab_assignments WHERE staff_id = $1", [id]);
        }
        // Keep the login in sync with the staff status (on_leave keeps the login active).
        if (data.status) await db.query("UPDATE users SET is_active = $2, updated_at = NOW() WHERE id = $1", [before.user_id, data.status !== "inactive"]);
        const after = (await db.query("SELECT * FROM staff_members WHERE id = $1", [id])).rows[0];
        await audit(req, { action: "staff.update", entity: "staff", entityId: id, before, after }, db);
        return after;
    });
}

async function setLabs(req, id, classroomIds) {
    return withTransaction(async (db) => {
        const s = (await db.query("SELECT * FROM staff_members WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!s) throw notFound("Staff member");
        if (s.staff_type !== "lab_staff") throw badRequest("Only lab staff can be assigned to labs");
        const ids = [...new Set(classroomIds)];
        if (ids.length) {
            const { rows } = await db.query("SELECT id FROM classrooms WHERE id = ANY($1) AND type = 'lab'", [ids]);
            if (rows.length !== ids.length) throw badRequest("Every classroom must exist and be a lab");
        }
        const before = (await db.query("SELECT classroom_id FROM staff_lab_assignments WHERE staff_id = $1", [id])).rows.map((r) => r.classroom_id);
        await db.query("DELETE FROM staff_lab_assignments WHERE staff_id = $1", [id]);
        if (ids.length) await db.query("INSERT INTO staff_lab_assignments (staff_id, classroom_id) SELECT $1, unnest($2::bigint[])", [id, ids]);
        await audit(req, { action: "staff.labs.update", entity: "staff", entityId: id, before: { labs: before }, after: { labs: ids } }, db);
        return { staffId: id, classroomIds: ids };
    });
}

/** Timetable slots held in the given lab classrooms (read-only view for lab staff). */
async function labTimetable(classroomIds) {
    if (!classroomIds.length) return [];
    const { rows } = await query(
        `SELECT ts.id, ts.day_of_week, ts.classroom_id, cr.name AS classroom_name, p.period_no, p.label AS period_label,
                p.start_time, p.end_time, sub.code AS subject_code, sub.name AS subject_name, u.full_name AS faculty_name,
                c.code || '-S' || sec.semester || '-' || sec.name AS section_label
           FROM timetable_slots ts
           JOIN classrooms cr ON cr.id = ts.classroom_id
           JOIN periods p ON p.id = ts.period_id
           JOIN subjects sub ON sub.id = ts.subject_id
           JOIN faculty f ON f.id = ts.faculty_id JOIN users u ON u.id = f.user_id
           JOIN sections sec ON sec.id = ts.section_id JOIN courses c ON c.id = sec.course_id
          WHERE ts.classroom_id = ANY($1)
          ORDER BY ts.day_of_week, p.period_no, cr.name`,
        [classroomIds]
    );
    return rows;
}

module.exports = { STAFF_TYPES, ROLE_FOR_TYPE, list, get, getByUser, create, update, setLabs, labTimetable, nextEmployeeCode };
