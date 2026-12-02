// Role/permission resolution and data scoping.
const { query } = require("../db");

// role_key -> Set(permission keys), cached; invalidated when roles change.
let rolePermCache = null;

async function loadRolePermissions() {
    if (rolePermCache) return rolePermCache;
    const { rows } = await query(
        `SELECT r.key AS role, p.key AS perm
           FROM roles r
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id`
    );
    const map = new Map();
    for (const { role, perm } of rows) {
        if (!map.has(role)) map.set(role, new Set());
        if (perm) map.get(role).add(perm);
    }
    rolePermCache = map;
    return map;
}

const invalidateRoleCache = () => {
    rolePermCache = null;
};

async function permissionsForRoles(roles) {
    const map = await loadRolePermissions();
    const perms = new Set();
    for (const r of roles) for (const p of map.get(r) || []) perms.add(p);
    return perms;
}

/**
 * Resolve what slice of academic data a user may see.
 * Returned scope: { all, departmentIds, facultyId, sectionIds, studentId, childStudentIds }
 */
const INSTITUTION_WIDE_STUDENT_ROLES = ["office_staff", "exam_controller", "admissions_officer", "accountant", "placement_officer"];

async function resolveScope(user) {
    const roles = user.roles;
    const scope = { all: false, allStudents: false, departmentIds: [], facultyId: null, sectionIds: [], studentId: null, childStudentIds: [] };
    // Central offices work across the whole institution's student records (read only via their permissions),
    // without the other powers that come with scope.all.
    if (roles.some((r) => INSTITUTION_WIDE_STUDENT_ROLES.includes(r))) scope.allStudents = true;

    if (roles.some((r) => ["super_admin", "admin", "principal"].includes(r))) {
        scope.all = true;
        return scope;
    }
    if (roles.includes("hod")) {
        const { rows } = await query(
            `SELECT id FROM departments WHERE hod_user_id = $1 AND deleted_at IS NULL
             UNION SELECT department_id FROM faculty WHERE user_id = $1`,
            [user.id]
        );
        scope.departmentIds = rows.map((r) => r.id);
    }
    if (roles.includes("faculty") || roles.includes("hod")) {
        const { rows } = await query(
            `SELECT f.id, COALESCE(array_agg(DISTINCT sa.section_id) FILTER (WHERE sa.section_id IS NOT NULL), '{}') AS sections
               FROM faculty f LEFT JOIN subject_allocations sa ON sa.faculty_id = f.id
              WHERE f.user_id = $1 GROUP BY f.id`,
            [user.id]
        );
        if (rows[0]) {
            scope.facultyId = rows[0].id;
            scope.sectionIds = rows[0].sections.map(Number);
        }
    }
    if (roles.includes("student")) {
        const { rows } = await query("SELECT id FROM students WHERE user_id = $1", [user.id]);
        scope.studentId = rows[0]?.id || null;
    }
    if (roles.includes("parent")) {
        const { rows } = await query("SELECT student_id FROM student_guardians WHERE user_id = $1", [user.id]);
        scope.childStudentIds = rows.map((r) => r.student_id);
    }
    return scope;
}

/**
 * Builds a SQL condition limiting rows to students visible in `scope`.
 * `alias` is the students table alias. Pushes values into `params` and returns the condition string.
 */
function studentScopeSql(scope, alias, params) {
    if (scope.all || scope.allStudents) return "TRUE";
    const parts = [];
    if (scope.departmentIds.length) {
        params.push(scope.departmentIds);
        parts.push(`${alias}.department_id = ANY($${params.length})`);
    }
    if (scope.sectionIds.length) {
        params.push(scope.sectionIds);
        parts.push(`${alias}.section_id = ANY($${params.length})`);
    }
    const self = [scope.studentId, ...scope.childStudentIds].filter(Boolean);
    if (self.length) {
        params.push(self);
        parts.push(`${alias}.id = ANY($${params.length})`);
    }
    return parts.length ? `(${parts.join(" OR ")})` : "FALSE";
}

/** Can the user see this student? */
async function canAccessStudent(scope, studentId) {
    if (scope.all || scope.allStudents) return true;
    if (scope.studentId === studentId || scope.childStudentIds.includes(studentId)) return true;
    const { rows } = await query("SELECT department_id, section_id FROM students WHERE id = $1", [studentId]);
    if (!rows[0]) return false;
    return scope.departmentIds.includes(rows[0].department_id) || scope.sectionIds.includes(rows[0].section_id);
}

module.exports = { permissionsForRoles, invalidateRoleCache, resolveScope, studentScopeSql, canAccessStudent };
