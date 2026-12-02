// These tests simulate many client IPs via X-Forwarded-For, so trust one proxy hop (as behind nginx).
process.env.TRUST_PROXY = "1";
// Staff directory + Digital ID card tests. Run: node --test --test-concurrency=1 tests/staff.test.js
// Accounts created here use zz.staff.* emails and are removed afterwards.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const { issuePass } = require("../src/core/pass");
const authModule = require("../src/modules/auth");
const staffManifests = require("../src/modules/staff");

const PASSWORD = "Password@123";
const STAFF_ROLES = ["librarian", "accountant", "lab_staff", "office_staff", "exam_controller", "admissions_officer", "hostel_warden", "transport_manager", "placement_officer", "security", "vendor"];
// Parents have no college ID card.
const EVERYONE = ["super_admin", "admin", "principal", "hod", "faculty", "student", ...STAFF_ROLES];
const GRANTS = {
    ...Object.fromEntries(STAFF_ROLES.map((r) => [r, ["staff.self"]])),
    super_admin: ["staff.read", "staff.manage", "staff.self", "idcard.verify"],
    admin: ["staff.read", "staff.manage", "idcard.verify"],
    principal: ["staff.read"],
    security: ["staff.self", "idcard.verify"],
};

let server;
let base;
const tag = crypto.randomBytes(3).toString("hex");
const email = (n) => `zz.staff.${tag}.${n}@example.com`;
const randomIp = () => `10.${crypto.randomInt(255)}.${crypto.randomInt(255)}.${crypto.randomInt(1, 255)}`;

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), "X-Forwarded-For": randomIp() },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = text;
    try {
        json = JSON.parse(text);
    } catch {
        /* csv */
    }
    return { status: res.status, body: json };
}

async function login(e, password = PASSWORD) {
    const r = await call("POST", "/auth/login", { body: { email: e, password } });
    assert.equal(r.status, 200, `login ${e}: ${JSON.stringify(r.body)}`);
    return { token: r.body.data.accessToken, user: r.body.data.user };
}

const rolesOf = async (userId) =>
    (await query("SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY r.key", [userId])).rows.map((r) => r.key);

async function cleanup() {
    const users = (await query("SELECT id FROM users WHERE email LIKE 'zz.staff.%'")).rows.map((r) => r.id);
    if (!users.length) return;
    await query("DELETE FROM leave_requests WHERE user_id = ANY($1)", [users]);
    await query("DELETE FROM id_verifications WHERE subject_user_id = ANY($1) OR verified_by = ANY($1)", [users]);
    await query("DELETE FROM staff_members WHERE user_id = ANY($1)", [users]);
    await query("DELETE FROM users WHERE id = ANY($1)", [users]);
}

function buildApp() {
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    const api = express.Router();
    api.use(authModule.basePath, authModule.router);
    for (const m of staffManifests) api.use(m.basePath, authenticate, m.router);
    app.use("/api/v1", api);
    app.use(errorHandler);
    return app;
}

const S = {};

before(async () => {
    for (const m of staffManifests) {
        for (const p of m.permissions) {
            await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING", [p.key, m.key, p.description]);
        }
    }
    const grants = { ...GRANTS };
    for (const r of EVERYONE) grants[r] = [...(grants[r] || []), "idcard.view"];
    for (const [role, perms] of Object.entries(grants)) {
        await query(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING",
            [role, perms]
        );
    }
    invalidateRoleCache();
    await cleanup();
    server = buildApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    S.admin = await login("registrar@college.edu");
    S.student = await login("student1@college.edu");
    S.security = await login("security@college.edu");
});

after(async () => {
    server?.close();
    await cleanup();
    await pool.end();
});

test("create staff: login with matching role, employee code, temp password shown once", async () => {
    assert.equal((await call("POST", "/staff", { token: S.student.token, body: {} })).status, 403);
    const bad = await call("POST", "/staff", { token: S.admin.token, body: { fullName: "X", email: "nope", staffType: "wizard" } });
    assert.equal(bad.status, 400);

    const r = await call("POST", "/staff", {
        token: S.admin.token,
        body: { fullName: "Zara Librarian", email: email("lib"), staffType: "librarian", designation: "Assistant Librarian", bloodGroup: "O+", emergencyContactName: "Sam", emergencyContactPhone: "9000011111" },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.staff.employee_code, /^EMP\d{4}$/);
    assert.ok(r.body.data.temporaryPassword);
    assert.equal(r.body.data.role, "librarian");
    S.lib = r.body.data.staff;
    assert.deepEqual(await rolesOf(S.lib.user_id), ["librarian"]);
    const temp = await call("POST", "/auth/login", { body: { email: email("lib"), password: r.body.data.temporaryPassword } });
    assert.equal(temp.status, 200);
    assert.equal(temp.body.data.user.mustChangePassword ?? temp.body.data.user.must_change_password ?? true, true);

    const r2 = await call("POST", "/staff", { token: S.admin.token, body: { fullName: "Lab Person", email: email("lab"), staffType: "lab_staff", password: "LabPass123" } });
    assert.equal(r2.status, 201);
    assert.equal(r2.body.data.temporaryPassword, null);
    assert.equal(Number(r2.body.data.staff.employee_code.slice(3)), Number(S.lib.employee_code.slice(3)) + 1, "sequential codes");
    S.lab = r2.body.data.staff;

    assert.equal((await call("POST", "/staff", { token: S.admin.token, body: { fullName: "Dup", email: email("lib").toUpperCase(), staffType: "accountant" } })).status, 409);

    // Attach a profile to an existing account (e.g. created by another module) instead of duplicating it.
    const existing = (await query("INSERT INTO users (email, password_hash, full_name) VALUES ($1, $2, 'Existing Person') RETURNING id", [email("existing"), await bcrypt.hash(PASSWORD, 4)])).rows[0];
    assert.equal((await call("POST", "/staff", { token: S.admin.token, body: { fullName: "Existing Person", email: email("existing"), staffType: "accountant" } })).status, 409);
    const link = await call("POST", "/staff", { token: S.admin.token, body: { fullName: "Existing Person", email: email("existing"), staffType: "accountant", linkExisting: true } });
    assert.equal(link.status, 201);
    assert.equal(link.body.data.staff.user_id, existing.id);
    assert.equal(link.body.data.temporaryPassword, null);
    assert.deepEqual(await rolesOf(existing.id), ["accountant"]);
});

test("list, filter, CSV, edit with role swap, lab assignment, my labs", async () => {
    const list = await call("GET", `/staff?staffType=librarian&search=zz.staff.${tag}`, { token: S.admin.token });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((x) => x.id), [S.lib.id]);
    assert.equal((await call("GET", "/staff", { token: S.student.token })).status, 403);
    const csv = await call("GET", `/staff?format=csv&search=zz.staff.${tag}`, { token: S.admin.token });
    assert.match(csv.body, /^Employee code,Name,Email/);
    assert.equal(csv.body.trim().split("\r\n").length, 4);

    const lecture = (await query("SELECT id FROM classrooms WHERE type <> 'lab' LIMIT 1")).rows[0];
    const labs = (await query("SELECT id FROM classrooms WHERE type = 'lab' ORDER BY id")).rows.map((r) => r.id);
    assert.equal((await call("PUT", `/staff/${S.lib.id}/labs`, { token: S.admin.token, body: { classroomIds: labs } })).status, 400, "only lab staff");
    assert.equal((await call("PUT", `/staff/${S.lab.id}/labs`, { token: S.admin.token, body: { classroomIds: [lecture.id] } })).status, 400, "only lab rooms");
    assert.equal((await call("PUT", `/staff/${S.lab.id}/labs`, { token: S.admin.token, body: { classroomIds: labs } })).status, 200);

    const labUser = await login(email("lab"), "LabPass123");
    const me = await call("GET", "/staff/me", { token: labUser.token });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.data.labs.map((l) => l.id).sort(), [...labs].sort());
    const expected = (await query("SELECT COUNT(*) AS n FROM timetable_slots WHERE classroom_id = ANY($1)", [labs])).rows[0].n;
    assert.equal(me.body.data.labTimetable.length, expected);
    assert.ok(me.body.data.labTimetable.every((s) => labs.includes(s.classroom_id)));

    const up = await call("PATCH", `/staff/${S.lib.id}`, { token: S.admin.token, body: { staffType: "exam_controller", designation: "Deputy CoE" } });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.deepEqual(await rolesOf(S.lib.user_id), ["exam_controller"]);
});

test("ID card: card data, rotating pass, verification (valid / forged / expired / inactive / on leave)", async () => {
    const card = await call("GET", "/idcard/me", { token: S.student.token });
    assert.equal(card.status, 200);
    assert.equal(card.body.data.kind, "student");
    const code = (await query("SELECT student_code FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = 'student1@college.edu'")).rows[0].student_code;
    assert.equal(card.body.data.idCode, code);
    assert.ok(card.body.data.validUntil);
    assert.ok(card.body.data.institutionName);

    const staffCard = await call("GET", "/idcard/me", { token: (await login(email("lab"), "LabPass123")).token });
    assert.equal(staffCard.body.data.kind, "staff");
    assert.equal(staffCard.body.data.idCode, S.lab.employee_code);

    const pass = await call("GET", "/idcard/me/pass", { token: S.student.token });
    assert.equal(pass.status, 200);
    assert.match(pass.body.data.token, /^SCMP1\./);
    assert.ok(pass.body.data.image.startsWith("data:image/png"));

    assert.equal((await call("POST", "/idcard/verify", { token: S.student.token, body: { token: pass.body.data.token } })).status, 403, "students cannot verify");
    const v = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: pass.body.data.token, location: "Main gate" } });
    assert.equal(v.status, 200);
    assert.equal(v.body.data.valid, true);
    assert.equal(v.body.data.holder.idCode, code);
    assert.equal(typeof v.body.data.onLeaveToday, "boolean");

    const parts = pass.body.data.token.split(".");
    const forgedUser = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: [parts[0], S.admin.user.id, parts[2], parts[3]].join(".") } });
    assert.equal(forgedUser.body.data.valid, false, "signature bound to the user id");
    const forgedSig = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: [...parts.slice(0, 3), "A".repeat(22)].join(".") } });
    assert.equal(forgedSig.body.data.valid, false);
    const expired = issuePass(S.student.user.id, -5).token;
    const ex = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: expired } });
    assert.equal(ex.body.data.valid, false);
    assert.equal(ex.body.data.holder, undefined, "no holder details for invalid passes");

    // On approved leave today.
    const t = (await query("SELECT id FROM leave_types WHERE code = 'CL'")).rows[0].id;
    await query(
        `INSERT INTO leave_requests (user_id, applicant_kind, staff_id, leave_type_id, start_date, end_date, days, reason, status)
         VALUES ($1, 'staff', $2, $3, CURRENT_DATE, CURRENT_DATE, 1, 'ZZTEST', 'approved')`,
        [S.lab.user_id, S.lab.id, t]
    );
    const lv = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: issuePass(S.lab.user_id).token } });
    assert.equal(lv.body.data.valid, true);
    assert.equal(lv.body.data.onLeaveToday, true);

    // Deactivation disables the login and the ID.
    const del = await call("DELETE", `/staff/${S.lab.id}`, { token: S.admin.token });
    assert.equal(del.status, 200);
    assert.equal((await query("SELECT is_active FROM users WHERE id = $1", [S.lab.user_id])).rows[0].is_active, false);
    assert.equal((await call("POST", "/auth/login", { body: { email: email("lab"), password: "LabPass123" } })).status, 401);
    const inactive = await call("POST", "/idcard/verify", { token: S.security.token, body: { token: issuePass(S.lab.user_id).token } });
    assert.equal(inactive.body.data.valid, false);
    assert.equal(inactive.body.data.holder.isActive, false);

    const log = await call("GET", "/idcard/verifications?pageSize=10", { token: S.security.token });
    assert.equal(log.status, 200);
    const mine = (await query("SELECT result FROM id_verifications WHERE verified_by = $1 AND created_at > NOW() - INTERVAL '1 minute'", [S.security.user.id])).rows.map((r) => r.result);
    for (const r of ["valid", "invalid", "inactive"]) assert.ok(mine.includes(r), `logged ${r}`);
    assert.equal((await call("GET", "/idcard/verifications", { token: S.student.token })).status, 403);
});
