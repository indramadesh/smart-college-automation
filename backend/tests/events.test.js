// Events & college credits: registration, waitlist, check-in, credits ledger, transcript, certificates.
// Run: node --test --test-concurrency=1 tests/events.test.js   (needs the seeded demo database)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { pool, query, withTransaction } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const { requireModule } = require("../src/middleware/authorize");
const errorHandler = require("../src/middleware/errorHandler");
const { syncManifests, invalidateModuleCache } = require("../src/core/moduleRegistry");
const { invalidateRoleCache } = require("../src/core/rbac");
const { ensureSystemRoles } = require("../src/core/defaultRoles");
const { issuePass } = require("../src/core/pass");
const svc = require("../src/modules/events/events.service");

const PASSWORD = "Password@123";
let server;
let base;
const createdEvents = [];
const createdLedger = [];

const GRANTS = {
    "events.read": ["student", "parent", "faculty", "hod", "admin", "principal"],
    "events.participate": ["student"],
    "events.manage": ["faculty", "hod", "admin"],
    "events.credits_manage": ["admin"],
    "events.reports": ["admin", "principal", "hod"],
    "documents.request": ["student", "parent"],
};

function buildApp(manifests) {
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    const api = express.Router();
    for (const m of manifests) {
        const chain = [];
        if (!m.public) chain.push(authenticate);
        if (!m.isCore && !m.public) chain.push(requireModule(m.key));
        api.use(m.basePath, ...chain, m.router);
    }
    app.use("/api/v1", api);
    app.use(errorHandler);
    return app;
}

async function call(method, path, { token, body } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        /* csv */
    }
    return { status: res.status, body: json, text, headers: res.headers };
}

const tokens = {};
async function login(email) {
    if (tokens[email]) return tokens[email];
    const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
    tokens[email] = r.body.data.accessToken;
    return tokens[email];
}

const student = async (n) =>
    (await query("SELECT st.id, st.user_id, st.student_code FROM students st JOIN users u ON u.id = st.user_id WHERE u.email = $1", [`student${n}@college.edu`])).rows[0];
const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

async function createEvent(token, overrides = {}) {
    const r = await call("POST", "/events", {
        token,
        body: {
            title: `Test event ${Date.now()}`,
            category: "technical",
            organizer: "CSE Coding Club",
            venue: "Seminar Hall",
            startAt: inHours(48),
            endAt: inHours(51),
            registrationDeadline: inHours(47),
            capacity: 2,
            participationCredits: 2,
            winnerCredits1: 5,
            winnerCredits2: 3,
            winnerCredits3: 1,
            publish: true,
            ...overrides,
        },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    createdEvents.push(r.body.data.id);
    return r.body.data;
}

let ev; // main event used across tests
let s1, s2, s3, s4, s5;

before(async () => {
    const auth = require("../src/modules/auth");
    const events = require("../src/modules/events");
    const docs = require("../src/modules/documents");
    await syncManifests([events, ...docs].filter((m) => !m.mountOnly), []);
    await ensureSystemRoles();
    await query("UPDATE modules SET enabled = TRUE WHERE key IN ('events', 'documents')");
    invalidateModuleCache();
    for (const [perm, roles] of Object.entries(GRANTS)) {
        await query(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = ANY($1) AND p.key = $2 ON CONFLICT DO NOTHING",
            [roles, perm]
        );
    }
    invalidateRoleCache();
    server = buildApp([auth, events, ...docs]).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    [s1, s2, s3, s4, s5] = await Promise.all([1, 2, 3, 4, 5].map(student));
});

after(async () => {
    server?.close();
    if (createdEvents.length || createdLedger.length) {
        await withTransaction(async (db) => {
            await db.query("SET LOCAL app.allow_ledger_delete = 'on'");
            await db.query("DELETE FROM credit_ledger WHERE reverses_id IN (SELECT id FROM credit_ledger WHERE event_id = ANY($1) OR id = ANY($2))", [createdEvents, createdLedger]);
            await db.query("DELETE FROM credit_ledger WHERE event_id = ANY($1) OR id = ANY($2)", [createdEvents, createdLedger]);
            await db.query("DELETE FROM certificates WHERE event_id = ANY($1)", [createdEvents]);
            await db.query("DELETE FROM events WHERE id = ANY($1)", [createdEvents]);
        });
    }
    await pool.end();
});

test("permissions: students cannot create or manage events", async () => {
    const t1 = await login("student1@college.edu");
    const r = await call("POST", "/events", { token: t1, body: { title: "x", category: "technical", organizer: "x", startAt: inHours(5), endAt: inHours(6) } });
    assert.equal(r.status, 403);
});

test("registration: duplicate blocked, capacity -> waitlist, auto-promotion on cancellation", async () => {
    const ravi = await login("ravi@college.edu");
    ev = await createEvent(ravi);
    assert.equal(ev.status, "published");
    assert.equal(ev.qr_secret, undefined, "secret never returned");
    const [t1, t2, t3] = await Promise.all(["student1", "student2", "student3"].map((n) => login(`${n}@college.edu`)));

    const r1 = await call("POST", `/events/${ev.id}/register`, { token: t1 });
    assert.equal(r1.status, 201);
    assert.equal(r1.body.data.status, "registered");
    assert.equal((await call("POST", `/events/${ev.id}/register`, { token: t1 })).status, 409, "duplicate");
    assert.equal((await call("POST", `/events/${ev.id}/register`, { token: t2 })).body.data.status, "registered");
    const r3 = await call("POST", `/events/${ev.id}/register`, { token: t3 });
    assert.equal(r3.body.data.status, "waitlisted");
    const d3 = await call("GET", `/events/${ev.id}`, { token: t3 });
    assert.equal(d3.body.data.my.status, "waitlisted");
    assert.equal(d3.body.data.my.waitlist_position, 1);

    const un = await call("DELETE", `/events/${ev.id}/register`, { token: t2 });
    assert.equal(un.status, 200);
    assert.equal(un.body.data.promoted, 1);
    const after3 = await call("GET", `/events/${ev.id}`, { token: t3 });
    assert.equal(after3.body.data.my.status, "registered", "waitlisted student promoted");
    const notif = await query("SELECT 1 FROM notifications WHERE user_id = $1 AND title LIKE 'You''re in:%' AND link = $2", [s3.user_id, `/events/${ev.id}`]);
    assert.equal(notif.rowCount, 1, "promotion notification");

    // Re-registering after cancelling: event is full again, so student2 is waitlisted.
    assert.equal((await call("POST", `/events/${ev.id}/register`, { token: t2 })).body.data.status, "waitlisted");

    const mine = await call("GET", "/events?view=mine", { token: t1 });
    assert.ok(mine.body.data.some((e) => e.id === ev.id && e.my_status === "registered"));
});

test("registration rules: deadline and audience", async () => {
    const ravi = await login("ravi@college.edu");
    const t1 = await login("student1@college.edu");
    const ece = (await query("SELECT id FROM departments WHERE code = 'ECE'")).rows[0].id;
    const admin = await login("registrar@college.edu");
    const eceEvent = await createEvent(admin, { audience: "department", audienceDepartmentId: ece, capacity: null });
    assert.equal((await call("POST", `/events/${eceEvent.id}/register`, { token: t1 })).status, 403, "CSE student blocked from ECE-only event");
    const late = await createEvent(ravi, { capacity: null });
    await query("UPDATE events SET registration_deadline = NOW() - INTERVAL '1 minute' WHERE id = $1", [late.id]);
    assert.equal((await call("POST", `/events/${late.id}/register`, { token: t1 })).status, 400, "deadline passed");
    // Concurrent registrations never exceed capacity (event row lock).
    const race = await createEvent(ravi, { capacity: 2 });
    const racers = await Promise.all([6, 7, 8, 9, 10].map((n) => login(`student${n}@college.edu`)));
    const results = await Promise.all(racers.map((t) => call("POST", `/events/${race.id}/register`, { token: t })));
    const statuses = results.map((r) => r.body.data.status);
    assert.equal(statuses.filter((s) => s === "registered").length, 2, statuses.join());
    assert.equal(statuses.filter((s) => s === "waitlisted").length, 3);

    const draft = await createEvent(ravi, { publish: false });
    assert.equal((await call("POST", `/events/${draft.id}/register`, { token: t1 })).status, 404, "drafts are invisible to students");
});

test("check-in: forged/expired passes rejected, registration required, self check-in via rotating QR", async () => {
    const ravi = await login("ravi@college.edu");
    const librarian = await login("library@college.edu"); // no event check-in rights
    const t1 = await login("student1@college.edu");
    const t3 = await login("student3@college.edu");
    const t5 = await login("student5@college.edu");

    const forged = issuePass(s1.user_id).token.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    const f = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { pass: forged } });
    assert.equal(f.status, 400);
    assert.equal(f.body.error.code, "PASS_INVALID");
    const expired = issuePass(s1.user_id, -10).token;
    assert.equal((await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { pass: expired } })).body.error.code, "PASS_INVALID");

    // Check-in is not open two days before the event…
    const early = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { pass: issuePass(s1.user_id).token } });
    assert.equal(early.status, 400);
    assert.equal(early.body.error.code, "CHECKIN_NOT_OPEN");
    // …so move the event to "starting now" for the rest of the flow.
    await query("UPDATE events SET start_at = NOW() - INTERVAL '10 minutes', end_at = NOW() + INTERVAL '2 hours', registration_deadline = NOW() - INTERVAL '10 minutes' WHERE id = $1", [ev.id]);

    // Staff without event check-in rights cannot check people in (entry-desk staff can: see scan.test.js).
    const pass = (await call("GET", "/events/my-pass", { token: t1 })).body.data;
    assert.match(pass.image, /^data:image\/png/);
    assert.equal((await call("POST", `/events/${ev.id}/checkin`, { token: librarian, body: { pass: pass.token } })).status, 403);

    const ok1 = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { pass: pass.token } });
    assert.equal(ok1.status, 200, JSON.stringify(ok1.body));
    assert.equal(ok1.body.data.alreadyCheckedIn, false);
    assert.equal(ok1.body.data.studentId, s1.id);
    const again = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { studentCode: s1.student_code } });
    assert.equal(again.body.data.alreadyCheckedIn, true);

    const notReg = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { studentCode: s4.student_code } });
    assert.equal(notReg.status, 400);
    assert.equal(notReg.body.error.code, "NOT_REGISTERED");
    const wait = await call("POST", `/events/${ev.id}/checkin`, { token: ravi, body: { studentCode: s2.student_code } });
    assert.equal(wait.body.error.code, "WAITLISTED");

    // Rotating QR self check-in
    assert.equal((await call("GET", `/events/${ev.id}/checkin-qr`, { token: t1 })).status, 403);
    const qr = await call("GET", `/events/${ev.id}/checkin-qr`, { token: ravi });
    assert.equal(qr.status, 200);
    assert.ok(qr.body.data.token.startsWith(`SCE1.${ev.id}.`));
    const bad = qr.body.data.token.slice(0, -2) + "xx";
    assert.equal((await call("POST", "/events/self-checkin", { token: t3, body: { qr: bad } })).status, 400);
    const secret = (await query("SELECT * FROM events WHERE id = $1", [ev.id])).rows[0];
    const old = svc.makeEventQr(secret, Date.now() - 120 * 1000).token;
    assert.equal((await call("POST", "/events/self-checkin", { token: t3, body: { qr: old } })).status, 400, "expired QR");
    const sc = await call("POST", "/events/self-checkin", { token: t3, body: { qr: qr.body.data.token } });
    assert.equal(sc.status, 200, JSON.stringify(sc.body));
    assert.equal(sc.body.data.studentId, s3.id);
    const sc5 = await call("POST", "/events/self-checkin", { token: t5, body: { qr: qr.body.data.token } });
    assert.equal(sc5.body.error.code, "NOT_REGISTERED", "attended only if registered");
});

test("completion: credits awarded exactly once, winners validated, ledger immutable", async () => {
    const ravi = await login("ravi@college.edu");
    const t1 = await login("student1@college.edu");
    assert.equal((await call("POST", `/events/${ev.id}/complete`, { token: t1, body: {} })).status, 403);
    const badWinner = await call("POST", `/events/${ev.id}/complete`, { token: ravi, body: { winners: [{ studentCode: s4.student_code, position: 1 }] } });
    assert.equal(badWinner.status, 400, "non-registered winner rejected");

    const c = await call("POST", `/events/${ev.id}/complete`, { token: ravi, body: { winners: [{ studentCode: s1.student_code, position: 1 }] } });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.data.studentsCredited, 2);
    assert.equal(c.body.data.creditEntries, 3);

    const again = await call("POST", `/events/${ev.id}/complete`, { token: ravi, body: {} });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.alreadyCompleted, true);
    assert.equal(again.body.data.creditEntries, 0, "no double award");
    const sums = (await query("SELECT student_id, SUM(credits) AS c FROM credit_ledger WHERE event_id = $1 GROUP BY student_id ORDER BY student_id", [ev.id])).rows;
    assert.deepEqual(sums.map((r) => [r.student_id, Number(r.c)]), [[s1.id, 7], [s3.id, 2]].sort((a, b) => a[0] - b[0]));
    // Waitlisted student2 got nothing and their entry is closed.
    assert.equal((await query("SELECT status FROM event_registrations WHERE event_id = $1 AND student_id = $2", [ev.id, s2.id])).rows[0].status, "cancelled");

    await assert.rejects(query("UPDATE credit_ledger SET credits = 100 WHERE event_id = $1", [ev.id]), /append-only/);
    await assert.rejects(query("DELETE FROM credit_ledger WHERE event_id = $1", [ev.id]), /append-only/);
    // Late registration changes are blocked after completion.
    assert.equal((await call("DELETE", `/events/${ev.id}/register`, { token: t1 })).status, 400);
});

test("transcript, parent view, scoping, manual award and reversal", async () => {
    const t1 = await login("student1@college.edu");
    const t2 = await login("student2@college.edu");
    const tr = await call("GET", "/events/credits/transcript", { token: t1 });
    assert.equal(tr.status, 200);
    assert.equal(tr.body.data.student.id, s1.id);
    assert.equal(tr.body.data.required, 20);
    assert.ok(tr.body.data.entries.some((e) => e.event_id === ev.id && Number(e.credits) === 5));
    assert.ok(tr.body.data.byCategory.find((c) => c.category === "technical").credits >= 7);

    assert.equal((await call("GET", `/events/credits/transcript?studentId=${s1.id}`, { token: t2 })).status, 403, "student cannot see others");
    const parent = await login("parent@college.edu");
    const pt = await call("GET", "/events/credits/transcript", { token: parent });
    assert.equal(pt.body.data.student.id, s1.id);
    assert.equal(pt.body.data.total, tr.body.data.total);

    // Manual award + reversal (admin only)
    assert.equal((await call("POST", "/events/credits", { token: t1, body: { studentId: s1.id, credits: 1, category: "other", reason: "Self award" } })).status, 403);
    const admin = await login("registrar@college.edu");
    const m = await call("POST", "/events/credits", { token: admin, body: { studentCode: s2.student_code, credits: 1.5, category: "nss_ncc", reason: "NSS camp volunteer" } });
    assert.equal(m.status, 201, JSON.stringify(m.body));
    createdLedger.push(m.body.data.id);
    const rv = await call("POST", `/events/credits/${m.body.data.id}/revoke`, { token: admin, body: { reason: "Duplicate entry" } });
    assert.equal(rv.status, 201);
    assert.equal(Number(rv.body.data.credits), -1.5);
    assert.equal((await call("POST", `/events/credits/${m.body.data.id}/revoke`, { token: admin, body: { reason: "Duplicate entry" } })).status, 409);
    assert.equal((await call("POST", `/events/credits/${rv.body.data.id}/revoke`, { token: admin, body: { reason: "Undo reversal" } })).status, 400);
    const t2tr = await call("GET", "/events/credits/transcript", { token: t2 });
    const nss = t2tr.body.data.entries.filter((e) => e.id === m.body.data.id || e.reverses_id === m.body.data.id);
    assert.equal(nss.length, 2);
    assert.ok(nss.find((e) => e.id === m.body.data.id).reversed);
    const audited = await query("SELECT 1 FROM audit_logs WHERE action = 'events.credits.revoke' AND entity_id = $1", [String(m.body.data.id)]);
    assert.equal(audited.rowCount, 1);
});

test("leaderboard shows only name, section and credits", async () => {
    const t2 = await login("student2@college.edu");
    const lb = await call("GET", "/events/leaderboard", { token: t2 });
    assert.equal(lb.status, 200);
    assert.ok(lb.body.data.length >= 1);
    for (const row of lb.body.data) assert.deepEqual(Object.keys(row).sort(), ["credits", "full_name", "is_me", "rank", "section_label"]);
    const ece = (await query("SELECT id FROM departments WHERE code = 'ECE'")).rows[0].id;
    const lbE = await call("GET", `/events/leaderboard?departmentId=${ece}`, { token: t2 });
    assert.ok(lbE.body.data.every((r) => r.section_label.startsWith("BTECE")));
});

test("participation certificate: attendees only, idempotent, publicly verifiable", async () => {
    const t1 = await login("student1@college.edu");
    const t2 = await login("student2@college.edu");
    assert.equal((await call("POST", `/events/${ev.id}/certificate`, { token: t2 })).status, 403);
    const c = await call("POST", `/events/${ev.id}/certificate`, { token: t1 });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.match(c.body.data.serial_no, /\/PAR\//);
    const c2 = await call("POST", `/events/${ev.id}/certificate`, { token: t1 });
    assert.equal(c2.body.data.id, c.body.data.id);
    const cert = (await query("SELECT verification_code, body FROM certificates WHERE id = $1", [c.body.data.id])).rows[0];
    assert.match(cert.body, /1st place/);
    const v = await call("GET", `/verify/certificate/${cert.verification_code}`);
    assert.equal(v.status, 200);
    assert.equal(v.body.data.type, "Event Participation Certificate");
    assert.equal(v.body.data.valid, true);
});

test("reports and reminders", async () => {
    const t1 = await login("student1@college.edu");
    assert.equal((await call("GET", "/events/reports/participation", { token: t1 })).status, 403);
    const admin = await login("registrar@college.edu");
    const rep = await call("GET", "/events/reports/participation", { token: admin });
    assert.equal(rep.status, 200);
    const row = rep.body.data.events.find((e) => e.id === ev.id);
    assert.equal(row.attended, 2);
    assert.equal(Number(row.credits_awarded), 9);
    const csv = await call("GET", "/events/reports/participation?format=csv", { token: admin });
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(csv.text, /^Event,Category/);
    const dep = await call("GET", "/events/reports/credits-by-department?format=csv", { token: admin });
    assert.match(dep.text, /CSE/);

    const ravi = await login("ravi@college.edu");
    // Listing views and lookups
    const browse = await call("GET", "/events?status=past", { token: t1 });
    assert.equal(browse.status, 200);
    assert.ok(browse.body.data.some((e) => e.id === ev.id));
    assert.ok(browse.body.data.every((e) => e.status !== "draft"));
    const manage = await call("GET", "/events?view=manage", { token: ravi });
    assert.ok(manage.body.data.some((e) => e.id === ev.id && e.can_manage));
    assert.equal((await call("GET", "/events?view=manage", { token: t1 })).status, 403);
    assert.equal((await call("GET", "/events/meta", { token: ravi })).status, 200);
    assert.equal((await call("GET", "/events/meta", { token: t1 })).status, 403);
    assert.ok((await call("GET", "/events/departments", { token: t1 })).body.data.length >= 2);
    const kids = await call("GET", "/events/my-students", { token: await login("parent@college.edu") });
    assert.deepEqual(kids.body.data.map((k) => k.id), [s1.id]);

    const upcoming = await createEvent(ravi, { capacity: null });
    await call("POST", `/events/${upcoming.id}/register`, { token: t1 });
    const rem = await call("POST", `/events/${upcoming.id}/remind`, { token: ravi, body: {} });
    assert.equal(rem.status, 200);
    assert.equal(rem.body.data.recipients, 1);
    const cancel = await call("POST", `/events/${upcoming.id}/cancel`, { token: ravi, body: { reason: "Venue unavailable" } });
    assert.equal(cancel.body.data.status, "cancelled");
    assert.equal((await call("POST", `/events/${upcoming.id}/complete`, { token: ravi, body: {} })).status, 400);
});
