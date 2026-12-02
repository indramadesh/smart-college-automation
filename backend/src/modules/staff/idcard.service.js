// Digital ID card data for any user (student, faculty, staff, others) + pass verification log.
const { query } = require("../../db");
const { getSetting } = require("../../core/settings");
const { notFound } = require("../../core/errors");

const initials = (name) =>
    String(name || "")
        .split(/\s+/)
        .filter((w) => /^[A-Za-z]/.test(w))
        .slice(0, 2)
        .map((w) => w[0].toUpperCase())
        .join("") || "?";

/** Build the ID card for a user id. Returns null if the user does not exist. */
async function cardFor(userId) {
    const u = (
        await query(
            `SELECT u.id, u.full_name, u.email, u.phone, u.is_active, u.deleted_at,
                    COALESCE(array_agg(r.key ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles,
                    COALESCE(array_agg(r.name ORDER BY r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS role_names
               FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
              WHERE u.id = $1 GROUP BY u.id`,
            [userId]
        )
    ).rows[0];
    if (!u) return null;
    const currentYear = (await query("SELECT name, end_date FROM academic_years WHERE is_current")).rows[0];
    const card = {
        userId: u.id,
        institutionName: await getSetting("institution.name"),
        fullName: u.full_name,
        initials: initials(u.full_name),
        email: u.email,
        roles: u.roles,
        roleLabel: u.role_names.join(", "),
        kind: "user",
        idCode: `USR${String(u.id).padStart(5, "0")}`,
        department: null,
        section: null,
        designation: null,
        bloodGroup: null,
        emergencyContact: null,
        validUntil: currentYear?.end_date || null,
        academicYear: currentYear?.name || null,
        isActive: u.is_active && !u.deleted_at,
    };

    const st = (
        await query(
            `SELECT s.student_code, s.status, s.guardian_name, s.guardian_phone, d.name AS department_name,
                    c.code || '-S' || sec.semester || '-' || sec.name AS section_label, ay.end_date, ay.name AS ay_name
               FROM students s JOIN departments d ON d.id = s.department_id JOIN courses c ON c.id = s.course_id
               LEFT JOIN sections sec ON sec.id = s.section_id LEFT JOIN academic_years ay ON ay.id = sec.academic_year_id
              WHERE s.user_id = $1`,
            [userId]
        )
    ).rows[0];
    if (st) {
        Object.assign(card, {
            kind: "student",
            idCode: st.student_code,
            department: st.department_name,
            section: st.section_label,
            designation: "Student",
            emergencyContact: st.guardian_phone ? { name: st.guardian_name, phone: st.guardian_phone } : null,
            validUntil: st.end_date || card.validUntil,
            academicYear: st.ay_name || card.academicYear,
            isActive: card.isActive && st.status === "active",
        });
        return card;
    }
    const fa = (
        await query(
            `SELECT f.faculty_code, f.designation, f.status, d.name AS department_name
               FROM faculty f JOIN departments d ON d.id = f.department_id WHERE f.user_id = $1`,
            [userId]
        )
    ).rows[0];
    if (fa) {
        Object.assign(card, {
            kind: "faculty",
            idCode: fa.faculty_code,
            department: fa.department_name,
            designation: fa.designation || "Faculty",
            isActive: card.isActive && fa.status !== "inactive",
        });
        return card;
    }
    const sm = (
        await query(
            `SELECT sm.employee_code, sm.designation, sm.staff_type, sm.status, sm.blood_group,
                    sm.emergency_contact_name, sm.emergency_contact_phone, d.name AS department_name
               FROM staff_members sm LEFT JOIN departments d ON d.id = sm.department_id WHERE sm.user_id = $1`,
            [userId]
        )
    ).rows[0];
    if (sm) {
        Object.assign(card, {
            kind: "staff",
            idCode: sm.employee_code,
            department: sm.department_name,
            designation: sm.designation || sm.staff_type.replace(/_/g, " "),
            bloodGroup: sm.blood_group,
            emergencyContact: sm.emergency_contact_phone ? { name: sm.emergency_contact_name, phone: sm.emergency_contact_phone } : null,
            isActive: card.isActive && sm.status !== "inactive",
        });
    }
    return card;
}

/** Approved leave covering today for this user (any applicant kind). */
async function onLeaveToday(userId) {
    const { rows } = await query(
        `SELECT lr.id, lt.name AS leave_type, lr.start_date, lr.end_date, lr.half_day, lr.half_day_session
           FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
          WHERE lr.user_id = $1 AND lr.status = 'approved' AND CURRENT_DATE BETWEEN lr.start_date AND lr.end_date
          LIMIT 1`,
        [userId]
    );
    return rows[0] || null;
}

async function logVerification({ verifiedBy, subjectUserId, result, reason, location, ip }) {
    const { rows } = await query(
        `INSERT INTO id_verifications (verified_by, subject_user_id, result, reason, location, ip)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
        [verifiedBy, subjectUserId || null, result, reason || null, location || null, ip || null]
    );
    return rows[0];
}

async function requireCard(userId) {
    const c = await cardFor(userId);
    if (!c) throw notFound("User");
    return c;
}

module.exports = { cardFor, requireCard, onLeaveToday, logVerification, initials };
