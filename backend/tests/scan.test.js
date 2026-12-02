// Staff scanning: "Scan & check" ID lookup (details limited by role/scope) and entry-desk event check-in.
// Run: node --test --test-concurrency=1 tests/scan.test.js   (needs the seeded demo database)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");
const { pool, query } = require("../src/db");
const { issuePass } = require("../src/core/pass");
const { manifests, planned } = require("../src/modules");
const { syncManifests } = require("../src/core/moduleRegistry");
const { ensureSystemRoles } = require("../src/core/defaultRoles");

let server;
let base;
const tokens = {};
const cleanup = [];

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
async function login(email) {
    if (!tokens[email]) {
        const r = await call("POST", "/auth/login", { body: { email, password: "Password@123" } });
        assert.equal(r.status, 200, `login ${email}`);
        tokens[email] = r.body.data.accessToken;
    }
    return tokens[email];
}
const userId = async (email) => (await query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;

before(async () => {
    // Register the new permissions and grant role defaults (as server start-up does).
    const fresh = await syncManifests(manifests.filter((m) => !m.mountOnly), planned);
    await ensureSystemRoles(fresh);
    await require("../src/core/defaultRoles").applyDefaultPermissions();
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    for (const fn of cleanup) await fn().catch(() => {});
    server.close();
    await pool.end();
});

test("scan & check: everyone sees identity; extra details follow the scanner's own permissions and scope", async () => {
    const pass = issuePass(await userId("student1@college.edu")).token;

    // Security: identity only.
    const sec = await call("POST", "/idcard/lookup", { token: await login("security@college.edu"), body: { token: pass } });
    assert.equal(sec.status, 200, JSON.stringify(sec.body));
    assert.equal(sec.body.data.found, true);
    assert.equal(sec.body.data.holder.fullName.length > 0, true);
    assert.deepEqual(Object.keys(sec.body.data.sections), []);

    // The student's own teacher: contact, guardian and attendance.
    const ravi = await call("POST", "/idcard/lookup", { token: await login("ravi@college.edu"), body: { token: pass } });
    assert.ok(ravi.body.data.sections.student, "teacher sees student details");
    assert.ok(ravi.body.data.sections.attendance, "teacher sees attendance");
    assert.ok(!ravi.body.data.sections.fees, "teacher does not see fee dues");

    // A teacher from another department: identity only.
    const kiran = await call("POST", "/idcard/lookup", { token: await login("kiran@college.edu"), body: { token: pass } });
    assert.equal(kiran.body.data.found, true);
    assert.ok(!kiran.body.data.sections.student, "out-of-scope teacher sees no personal details");

    // Accountant: fee dues; librarian: library status.
    const acc = await call("POST", "/idcard/lookup", { token: await login("accounts@college.edu"), body: { token: pass } });
    assert.ok(acc.body.data.sections.fees, "accountant sees dues");
    const lib = await call("POST", "/idcard/lookup", { token: await login("library@college.edu"), body: { token: pass } });
    assert.ok(lib.body.data.sections.library, "librarian sees loans and fines");

    // Typing the ID works too; forged passes and unknown IDs are reported, not errors.
    const byCode = await call("POST", "/idcard/lookup", { token: await login("ravi@college.edu"), body: { code: "2025cse0001" } });
    assert.equal(byCode.body.data.holder.idCode.toUpperCase(), "2025CSE0001");
    const forged = await call("POST", "/idcard/lookup", { token: await login("security@college.edu"), body: { token: "SCMP1.1.9999999999.AAAAAAAAAAAAAAAAAAAAAA" } });
    assert.equal(forged.body.data.found, false);
    const unknown = await call("POST", "/idcard/lookup", { token: await login("security@college.edu"), body: { code: "NOPE123" } });
    assert.equal(unknown.body.data.found, false);

    // Students and parents cannot look people up.
    assert.equal((await call("POST", "/idcard/lookup", { token: await login("student2@college.edu"), body: { token: pass } })).status, 403);
    assert.equal((await call("POST", "/idcard/lookup", { token: await login("parent@college.edu"), body: { token: pass } })).status, 403);
});

test("event entry desk: staff can check registered students into any running event", async () => {
    // A published event with a registered student (from the events demo data).
    const reg = (await query(
        `SELECT r.id, r.event_id, st.user_id, r.attended_at FROM event_registrations r
           JOIN events e ON e.id = r.event_id AND e.status = 'published'
           JOIN students st ON st.id = r.student_id
          WHERE r.status = 'registered' ORDER BY r.id LIMIT 1`
    )).rows[0];
    assert.ok(reg, "demo data has a published event with a registration");
    cleanup.push(() => query("UPDATE event_registrations SET attended_at = $2, checkin_method = NULL, checked_in_by = NULL WHERE id = $1", [reg.id, reg.attended_at]));
    // Check-in only works while the event is running: move it to "now" for the test, restore afterwards.
    const times = (await query("SELECT start_at, end_at, registration_deadline FROM events WHERE id = $1", [reg.event_id])).rows[0];
    cleanup.push(() => query("UPDATE events SET start_at = $2, end_at = $3, registration_deadline = $4 WHERE id = $1", [reg.event_id, times.start_at, times.end_at, times.registration_deadline]));
    await query("UPDATE events SET start_at = NOW() - INTERVAL '10 minutes', end_at = NOW() + INTERVAL '2 hours', registration_deadline = LEAST(registration_deadline, NOW()) WHERE id = $1", [reg.event_id]);

    const security = await login("security@college.edu");
    const today = await call("GET", "/events/checkin/today", { token: security });
    assert.equal(today.status, 200);

    const pass = issuePass(reg.user_id).token;
    await query("UPDATE event_registrations SET attended_at = NULL WHERE id = $1", [reg.id]);
    const r1 = await call("POST", `/events/${reg.event_id}/checkin`, { token: security, body: { pass } });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.data.alreadyCheckedIn, false);
    const r2 = await call("POST", `/events/${reg.event_id}/checkin`, { token: security, body: { pass } });
    assert.equal(r2.body.data.alreadyCheckedIn, true);

    // Someone who isn't registered is refused.
    const notReg = (await query(
        `SELECT st.user_id FROM students st WHERE st.status = 'active'
           AND NOT EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = $1 AND r.student_id = st.id) LIMIT 1`,
        [reg.event_id]
    )).rows[0];
    const r3 = await call("POST", `/events/${reg.event_id}/checkin`, { token: security, body: { pass: issuePass(notReg.user_id).token } });
    assert.equal(r3.status, 400);

    // Students cannot check others in; the librarian (no entry-desk permission) cannot either.
    assert.equal((await call("POST", `/events/${reg.event_id}/checkin`, { token: await login("student2@college.edu"), body: { pass } })).status, 403);
    assert.equal((await call("POST", `/events/${reg.event_id}/checkin`, { token: await login("library@college.edu"), body: { pass } })).status, 403);
});
