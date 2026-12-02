// Built-in roles (PRD section 4) and their default permissions.
// Roles are created on startup if missing; afterwards permissions are configurable from the UI.
// super_admin is always re-synced to hold every permission.
const { query } = require("../db");
const { invalidateRoleCache } = require("./rbac");

// Principle: each role gets what its job needs, nothing more. Anything extra (e.g. wallet or timetable for a
// particular staff member) is granted by the super admin per role or per person (Users & Roles).

// Every employee: announcements, apply for leave, own staff profile, digital ID card, library membership.
const STAFF_BASE = ["communication.read", "leave.apply", "staff.self", "idcard.view", "library.use"];
// Teaching staff also see timetables and can use the campus wallet.
const TEACHING_BASE = ["communication.read", "leave.apply", "idcard.view", "library.use", "timetable.read", "wallet.use"];

const ROLES = {
    super_admin: { name: "Super Administrator", duty: "Full control of the platform, modules and permissions", perms: "*" },
    admin: {
        name: "College Administrator",
        duty: "Runs day-to-day administration: students, staff, academics, timetables and approvals",
        perms: ["idcard.lookup", "events.checkin", 
            "users.read", "users.manage", "students.read", "students.manage", "faculty.read", "faculty.manage",
            "academics.read", "academics.manage", "attendance.read_all", "attendance.correct", "attendance.face_admin",
            "timetable.read", "timetable.manage", "lms.read", "communication.read", "communication.announce",
            "analytics.view", "audit.read", "system.settings",
            "exam.read", "exam.analysis", "exam.manage", "library.use", "library.manage",
            "finance.read_all", "finance.concession", "wallet.manage",
            "events.read", "events.manage", "events.credits_manage", "events.reports",
            "documents.process", "documents.manage",
            "admissions.read", "admissions.manage", "admissions.enroll",
            "leave.apply", "leave.approve", "leave.read_all", "leave.manage",
            "staff.read", "staff.manage", "idcard.view", "idcard.verify",
        ],
    },
    principal: {
        name: "Principal",
        duty: "Oversees the institution: analytics, approvals and reports (read-mostly)",
        perms: ["idcard.lookup", 
            "users.read", "students.read", "faculty.read", "academics.read", "attendance.read_all", "timetable.read",
            "lms.read", "communication.read", "communication.announce", "analytics.view", "audit.read",
            "exam.read", "exam.analysis", "finance.read_all", "events.read", "events.reports",
            "documents.approve", "admissions.read", "leave.apply", "leave.approve", "leave.read_all",
            "staff.read", "idcard.view",
        ],
    },
    hod: {
        name: "Head of Department",
        duty: "Leads a department: its students, faculty, attendance, results and approvals",
        perms: ["idcard.lookup", "events.checkin", 
            ...TEACHING_BASE,
            "students.read", "faculty.read", "academics.read", "attendance.read_all", "attendance.correct",
            "lms.read", "communication.announce", "analytics.view",
            "exam.read", "exam.analysis", "exam.marks_entry", "events.read", "events.manage", "events.reports",
            "documents.approve", "leave.approve", "leave.read_all",
        ],
    },
    faculty: {
        name: "Faculty",
        duty: "Teaches: attendance, learning materials, assignments, marks entry",
        perms: ["idcard.lookup", "events.checkin", 
            ...TEACHING_BASE,
            "students.read", "faculty.read", "academics.read", "attendance.session_manage", "attendance.read_all",
            "attendance.correct", "lms.read", "lms.manage", "communication.announce",
            "exam.read", "exam.marks_entry", "exam.analysis", "events.read", "events.manage",
        ],
    },
    student: {
        name: "Student",
        duty: "Attends classes, learns, takes exams and uses campus services",
        perms: [
            "students.read_self", "attendance.mark", "attendance.face_register", "attendance.read_own", "lms.read", "lms.submit",
            "communication.read", "timetable.read", "exam.read", "library.use", "finance.read_own", "wallet.use",
            "events.read", "events.participate", "documents.request", "leave.apply", "idcard.view",
        ],
    },
    parent: {
        name: "Parent / Guardian",
        duty: "Follows their child's attendance, results, fees and wallet",
        perms: [
            "attendance.read_own", "lms.read", "communication.read", "timetable.read", "exam.read", "finance.read_own",
            "wallet.guardian", "events.read", "documents.request", "leave.read_children",
        ],
    },
    librarian: { name: "Librarian", duty: "Runs the library: catalog, desk issue/return, fines and gate", perms: ["idcard.lookup", ...STAFF_BASE, "library.manage"] },
    accountant: {
        name: "Accountant / Finance",
        duty: "Collects fees, verifies payments, issues receipts and handles wallet top-ups",
        perms: ["idcard.lookup", ...STAFF_BASE, "finance.read_all", "finance.manage", "finance.collect", "finance.concession", "wallet.topup", "students.read"],
    },
    exam_controller: {
        name: "Controller of Examinations",
        duty: "Schedules exams, issues hall tickets, locks marks and publishes results",
        perms: ["idcard.lookup", ...STAFF_BASE, "exam.read", "exam.analysis", "exam.manage", "students.read", "academics.read", "timetable.read"],
    },
    admissions_officer: {
        name: "Admissions Officer",
        duty: "Reviews applications and enrolls new students",
        perms: ["idcard.lookup", ...STAFF_BASE, "admissions.read", "admissions.manage", "admissions.enroll", "students.read", "students.manage", "academics.read"],
    },
    office_staff: {
        name: "Office Staff / Front Desk",
        duty: "Processes certificate requests and verifies student documents",
        perms: ["idcard.lookup", "events.checkin", ...STAFF_BASE, "documents.process", "admissions.read", "students.read"],
    },
    lab_staff: { name: "Lab Assistant / Lab Staff", duty: "Maintains assigned labs and supports lab sessions", perms: ["idcard.lookup", "events.checkin", ...STAFF_BASE] },
    placement_officer: { name: "Placement Officer", duty: "Placements and training (module planned)", perms: [...STAFF_BASE, "students.read"] },
    hostel_warden: { name: "Hostel Warden", duty: "Hostel administration (module planned)", perms: [...STAFF_BASE] },
    transport_manager: { name: "Transport Manager", duty: "Transport administration (module planned)", perms: [...STAFF_BASE] },
    vendor: { name: "Campus Vendor (Canteen / Store)", duty: "Sells at a campus outlet through wallet point of sale", perms: ["communication.read", "wallet.pos", "staff.self", "idcard.view"] },
    security: { name: "Security Staff", duty: "Verifies ID cards at the gate", perms: ["idcard.lookup", "events.checkin", "communication.read", "idcard.verify", "leave.apply", "staff.self", "idcard.view"] },
};

/**
 * @param {string[]} newPermissions permission keys created in this startup (from syncManifests).
 * Defaults are applied when a role is first created, and for permissions that are new to the system,
 * so admin customizations of existing permissions are never overwritten.
 */
async function ensureSystemRoles(newPermissions = []) {
    for (const [key, def] of Object.entries(ROLES)) {
        if (def.perms === "*") {
            await query("INSERT INTO roles (key, name, is_system) VALUES ($1, $2, TRUE) ON CONFLICT (key) DO NOTHING", [key, def.name]);
            continue;
        }
        const { rows } = await query(
            `INSERT INTO roles (key, name, is_system) VALUES ($1, $2, TRUE)
             ON CONFLICT (key) DO UPDATE SET name = roles.name
             RETURNING id, (xmax = 0) AS created`,
            [key, def.name]
        );
        const grant = rows[0].created ? def.perms : def.perms.filter((p) => newPermissions.includes(p));
        if (grant.length) {
            await query(
                "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = ANY($2) ON CONFLICT DO NOTHING",
                [rows[0].id, grant]
            );
        }
    }
    await query(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.key = 'super_admin'
         ON CONFLICT DO NOTHING`
    );
    invalidateRoleCache();
}

/** Additively grant every role its default permissions (never removes anything). */
async function applyDefaultPermissions() {
    await ensureSystemRoles();
    let granted = 0;
    for (const [key, def] of Object.entries(ROLES)) {
        if (def.perms === "*") continue;
        const { rowCount } = await query(
            `INSERT INTO role_permissions (role_id, permission_id)
             SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = ANY($2) WHERE r.key = $1
             ON CONFLICT DO NOTHING`,
            [key, def.perms]
        );
        granted += rowCount;
    }
    invalidateRoleCache();
    return granted;
}

/** Replace a built-in role's permissions with its defaults exactly (removes extras). Runs in the caller's transaction. */
async function resetRoleToDefaults(db, roleKey) {
    const def = ROLES[roleKey];
    if (!def) throw new Error(`No built-in defaults for role "${roleKey}"`);
    const role = (await db.query("SELECT id FROM roles WHERE key = $1", [roleKey])).rows[0];
    if (!role) throw new Error(`Role "${roleKey}" does not exist`);
    await db.query("DELETE FROM role_permissions WHERE role_id = $1", [role.id]);
    const sql = def.perms === "*"
        ? "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions"
        : "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = ANY($2)";
    await db.query(sql, def.perms === "*" ? [role.id] : [role.id, def.perms]);
    await db.query("UPDATE roles SET customized_at = NULL WHERE id = $1", [role.id]);
    invalidateRoleCache();
}

module.exports = { ROLES, ensureSystemRoles, applyDefaultPermissions, resetRoleToDefaults };

if (require.main === module) {
    const { pool } = require("../db");
    const migrate = require("../db/migrate");
    const { manifests, planned } = require("../modules");
    const { syncManifests } = require("./moduleRegistry");
    (async () => {
        await migrate({ silent: true });
        await syncManifests(manifests.filter((m) => !m.mountOnly), planned);
        if (process.argv.includes("--reset")) {
            // Reset EVERY built-in role to its defaults (removes customisations). Use with care.
            const { withTransaction } = require("../db");
            await ensureSystemRoles();
            await withTransaction(async (db) => {
                for (const key of Object.keys(ROLES)) await resetRoleToDefaults(db, key);
            });
            console.log(`Reset ${Object.keys(ROLES).length} built-in roles to their default permissions.`);
        } else {
            console.log(`Granted ${await applyDefaultPermissions()} default role permission(s).`);
        }
        await pool.end();
    })().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
