// Role defaults, per-user access overrides, custom roles and the role-based "Your work" panel.
// Run: node --test --test-concurrency=1 tests/roles.test.js   (needs the seeded demo database)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");
const { pool, query } = require("../src/db");
const { ROLES } = require("../src/core/defaultRoles");

let server;
let base;
const tokens = {};

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

async function login(email) {
    if (tokens[email]) return tokens[email];
    const r = await call("POST", "/auth/login", { body: { email, password: "Password@123" } });
    assert.equal(r.status, 200, `login ${email}`);
    tokens[email] = r.body.data.accessToken;
    return tokens[email];
}
const userId = async (email) => (await query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;
const me = async (email) => (await call("GET", "/auth/me", { token: await login(email) })).body.data;

before(async () => {
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    // Never leave test overrides or test roles behind.
    await query("DELETE FROM user_permission_overrides WHERE user_id IN (SELECT id FROM users WHERE email IN ('lab@college.edu', 'ravi@college.edu'))");
    await query("DELETE FROM roles WHERE key LIKE 'zz_test_%'");
    server.close();
    await pool.end();
});

test("defaults: non-teaching staff do not get timetable or wallet; teachers and students do", async () => {
    for (const email of ["library@college.edu", "accounts@college.edu", "lab@college.edu", "office@college.edu", "canteen@college.edu", "security@college.edu"]) {
        const u = await me(email);
        assert.ok(!u.permissions.includes("timetable.read"), `${email} should not see timetables`);
        assert.ok(!u.permissions.includes("wallet.use"), `${email} should not hold a wallet by default`);
    }
    for (const email of ["ravi@college.edu", "student1@college.edu"]) {
        const u = await me(email);
        assert.ok(u.permissions.includes("timetable.read") && u.permissions.includes("wallet.use"), email);
    }
    assert.ok(!(await me("parent@college.edu")).permissions.includes("idcard.view"), "parents have no college ID card");
    // Each role's own duty is present.
    assert.ok((await me("library@college.edu")).permissions.includes("library.manage"));
    assert.ok((await me("accounts@college.edu")).permissions.includes("finance.collect"));
    assert.ok((await me("canteen@college.edu")).permissions.includes("wallet.pos"));
    assert.ok((await me("security@college.edu")).permissions.includes("idcard.verify"));
    assert.ok((await me("library@college.edu")).duties[0].includes("library"));
});

test("per-user access: super admin gives one lab assistant the wallet and takes timetable from one teacher", async () => {
    const admin = await login("admin@college.edu");
    const labId = await userId("lab@college.edu");
    const raviId = await userId("ravi@college.edu");
    const lab = await login("lab@college.edu");
    const ravi = await login("ravi@college.edu");

    assert.equal((await call("GET", "/wallet/me", { token: lab })).status, 403);
    let r = await call("PUT", `/users/${labId}/access`, { token: admin, body: { grants: ["wallet.use"], denies: [] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.effective.includes("wallet.use"));
    assert.equal((await call("GET", "/wallet/me", { token: lab })).status, 200, "takes effect immediately");

    assert.equal((await call("GET", "/timetable/me", { token: ravi })).status, 200);
    r = await call("PUT", `/users/${raviId}/access`, { token: admin, body: { grants: [], denies: ["timetable.read"] } });
    assert.equal(r.status, 200);
    assert.equal((await call("GET", "/timetable/me", { token: ravi })).status, 403);

    // The user list flags personal changes.
    const list = await call("GET", "/users?search=lab@college.edu", { token: admin });
    assert.equal(list.body.data.find((x) => x.email === "lab@college.edu").extra_grants, 1);

    // Clearing restores the role's access.
    await call("PUT", `/users/${labId}/access`, { token: admin, body: { grants: [], denies: [] } });
    await call("PUT", `/users/${raviId}/access`, { token: admin, body: { grants: [], denies: [] } });
    assert.equal((await call("GET", "/wallet/me", { token: lab })).status, 403);
    assert.equal((await call("GET", "/timetable/me", { token: ravi })).status, 200);
});

test("per-user access: guarded — only roles.manage, no self-grants, no edits to super admin, no unknown keys", async () => {
    const admin = await login("admin@college.edu");
    const registrar = await login("registrar@college.edu"); // college admin: no roles.manage
    const labId = await userId("lab@college.edu");
    assert.equal((await call("PUT", `/users/${labId}/access`, { token: registrar, body: { grants: ["wallet.use"], denies: [] } })).status, 403);
    assert.equal((await call("PUT", `/users/${await userId("admin@college.edu")}/access`, { token: admin, body: { grants: [], denies: ["users.manage"] } })).status, 400);
    assert.equal((await call("PUT", `/users/${labId}/access`, { token: admin, body: { grants: ["no.such.permission"], denies: [] } })).status, 400);
    assert.equal((await call("PUT", `/users/${labId}/access`, { token: admin, body: { grants: ["wallet.use"], denies: ["wallet.use"] } })).status, 400);
    // The registrar can view (users.manage) but not change.
    assert.equal((await call("GET", `/users/${labId}/access`, { token: registrar })).status, 200);
});

test("roles: customise, see 'customised', reset to defaults", async () => {
    const admin = await login("admin@college.edu");
    // Start from the defaults (other test files may have granted extra permissions in their setup).
    let librarian = (await call("GET", "/roles", { token: admin })).body.data.find((r) => r.key === "librarian");
    await call("POST", `/roles/${librarian.id}/reset`, { token: admin });
    librarian = (await call("GET", "/roles", { token: admin })).body.data.find((r) => r.key === "librarian");
    assert.equal(librarian.matches_defaults, true);
    assert.ok(librarian.duty);

    const r = await call("PUT", `/roles/${librarian.id}/permissions`, { token: admin, body: { permissions: [...librarian.permissions, "timetable.read"] } });
    assert.equal(r.status, 200);
    let after = (await call("GET", "/roles", { token: admin })).body.data.find((x) => x.key === "librarian");
    assert.equal(after.matches_defaults, false);
    assert.ok((await me("library@college.edu")).permissions.includes("timetable.read"));

    assert.equal((await call("POST", `/roles/${librarian.id}/reset`, { token: admin })).status, 200);
    after = (await call("GET", "/roles", { token: admin })).body.data.find((x) => x.key === "librarian");
    assert.equal(after.matches_defaults, true);
    assert.deepEqual([...after.permissions].sort(), [...new Set(ROLES.librarian.perms)].sort());
    assert.ok(!(await me("library@college.edu")).permissions.includes("timetable.read"));
});

test("custom roles: create by cloning, cannot delete built-in or in-use roles", async () => {
    const admin = await login("admin@college.edu");
    const c = await call("POST", "/roles", { token: admin, body: { key: "zz_test_canteen_manager", name: "Canteen Manager", cloneFrom: "vendor" } });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const role = (await call("GET", "/roles", { token: admin })).body.data.find((r) => r.key === "zz_test_canteen_manager");
    assert.ok(role.permissions.includes("wallet.pos"), "permissions were cloned");
    assert.equal(role.has_defaults, false);
    const libRole = (await call("GET", "/roles", { token: admin })).body.data.find((r) => r.key === "librarian");
    assert.equal((await call("DELETE", `/roles/${libRole.id}`, { token: admin })).status, 400);
    assert.equal((await call("POST", "/roles", { token: admin, body: { key: "zz_test_x", name: "X", cloneFrom: "super_admin" } })).status, 400);
    assert.equal((await call("DELETE", `/roles/${role.id}`, { token: admin })).status, 200);
});

test("dashboard 'Your work' follows each person's duties", async () => {
    const work = async (email) => (await call("GET", "/dashboard", { token: await login(email) })).body.data.work.map((w) => w.key);
    assert.ok((await work("accounts@college.edu")).includes("fin-pending"));
    assert.ok((await work("library@college.edu")).includes("lib-overdue"));
    assert.ok((await work("canteen@college.edu")).includes("pos-today"));
    assert.ok((await work("security@college.edu")).includes("id-verify"));
    assert.ok((await work("office@college.edu")).includes("doc-requests"));
    assert.ok((await work("exams@college.edu")).includes("exam-week"));
    const student = await work("student1@college.edu");
    assert.ok(!student.some((k) => k.startsWith("fin-") || k.startsWith("lib-")), "students see no staff tasks");
});
