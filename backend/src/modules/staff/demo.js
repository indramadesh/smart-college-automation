// Demo staff members. Idempotent: users are reused when they already exist (other modules may create
// some of them); a staff profile is attached only if missing.
const bcrypt = require("bcryptjs");

const DEMO_PASSWORD = "Password@123";

const STAFF = [
    { email: "accounts@college.edu", name: "Meera Nair", type: "accountant", designation: "Accounts Officer", blood: "B+" },
    { email: "library@college.edu", name: "Arjun Menon", type: "librarian", designation: "Librarian", blood: "O+" },
    { email: "lab@college.edu", name: "Sunil Verma", type: "lab_staff", designation: "Lab Assistant", dept: "CSE", blood: "A+", labs: ["LAB-1", "LAB-2"] },
    { email: "office@college.edu", name: "Meena Iyer (Office)", type: "office_staff", designation: "Front Office Executive", blood: "AB+" },
    { email: "exams@college.edu", name: "Dr. Lakshmi Rao", type: "exam_controller", designation: "Controller of Examinations", blood: "O-" },
    { email: "security@college.edu", name: "Ramesh Singh", type: "security", designation: "Security Supervisor", blood: "B-" },
    { email: "admissions@college.edu", name: "Kavya Reddy", type: "admissions_officer", designation: "Admissions Officer", blood: "A-" },
];

async function seedDemo({ query, withTransaction, log }) {
    let created = 0;
    for (const [i, s] of STAFF.entries()) {
        await withTransaction(async (db) => {
            let uid = (await db.query("SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL", [s.email])).rows[0]?.id;
            if (!uid) {
                uid = (
                    await db.query(
                        "INSERT INTO users (email, password_hash, full_name, phone, email_verified) VALUES ($1, $2, $3, $4, TRUE) RETURNING id",
                        [s.email, await bcrypt.hash(DEMO_PASSWORD, 10), s.name, `90000001${String(i).padStart(2, "0")}`]
                    )
                ).rows[0].id;
            }
            await db.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING", [uid, s.type]);
            if ((await db.query("SELECT 1 FROM staff_members WHERE user_id = $1", [uid])).rowCount) return;
            await db.query("SELECT pg_advisory_xact_lock(hashtext('staff.employee_code'))");
            const n = (await db.query("SELECT COALESCE(MAX(SUBSTRING(employee_code FROM 4)::int), 0) AS n FROM staff_members WHERE employee_code ~ '^EMP[0-9]+$'")).rows[0].n;
            const deptId = s.dept ? (await db.query("SELECT id FROM departments WHERE code = $1", [s.dept])).rows[0]?.id || null : null;
            const staff = (
                await db.query(
                    `INSERT INTO staff_members (user_id, employee_code, staff_type, department_id, designation, joining_date, blood_group,
                                                emergency_contact_name, emergency_contact_phone)
                     VALUES ($1, $2, $3, $4, $5, DATE '2022-06-01' + ($6 * 37), $7, 'Family contact', $8) RETURNING id`,
                    [uid, `EMP${String(Number(n) + 1).padStart(4, "0")}`, s.type, deptId, s.designation, i, s.blood, `98480000${String(i).padStart(2, "0")}`]
                )
            ).rows[0];
            if (s.labs) {
                await db.query(
                    "INSERT INTO staff_lab_assignments (staff_id, classroom_id) SELECT $1, id FROM classrooms WHERE name = ANY($2) AND type = 'lab' ON CONFLICT DO NOTHING",
                    [staff.id, s.labs]
                );
            }
            created++;
        });
    }
    const total = (await query("SELECT COUNT(*) AS n FROM staff_members")).rows[0].n;
    log(`${created} staff profile(s) created (${total} total); logins ${STAFF.map((s) => s.email).join(", ")}`);
}

module.exports = { seedDemo };
