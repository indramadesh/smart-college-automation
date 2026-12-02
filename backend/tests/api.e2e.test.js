// End-to-end API tests against the seeded demo database (run `npm run setup` first).
// Run: npm test
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");
const { pool, query } = require("../src/db");
const qr = require("../src/modules/attendance/qr");

let server;
let base;
const PASSWORD = "Password@123";

async function call(method, path, { token, body, cookie } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, body: json, headers: res.headers };
}

async function login(email) {
    const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
    return { token: r.body.data.accessToken, user: r.body.data.user, cookie: r.headers.get("set-cookie").split(";")[0] };
}

const randomDescriptor = (seed) => Array.from({ length: 128 }, (_, i) => Math.sin(seed * 1000 + i) * 0.2);
const jitter = (d, amt) => d.map((v, i) => v + Math.sin(i * 13.37) * amt);

before(async () => {
    server = createApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server.close();
    await pool.end();
});

test("auth: login, me, refresh rotation, bad password", async () => {
    const bad = await call("POST", "/auth/login", { body: { email: "admin@college.edu", password: "wrong" } });
    assert.equal(bad.status, 401);

    const { token, cookie, user } = await login("admin@college.edu");
    assert.ok(user.roles.includes("super_admin"));
    assert.ok(user.permissions.includes("system.modules"));

    const me = await call("GET", "/auth/me", { token });
    assert.equal(me.body.data.email, "admin@college.edu");

    const r1 = await call("POST", "/auth/refresh", { cookie });
    assert.equal(r1.status, 200);
    // A replay within the grace window (second tab) is tolerated...
    const r2 = await call("POST", "/auth/refresh", { cookie });
    assert.equal(r2.status, 200);
    // ...but re-using a rotated token later is treated as theft: rejected and all sessions revoked.
    const crypto = require("crypto");
    const raw = decodeURIComponent(cookie.split("=")[1]);
    await query("UPDATE refresh_tokens SET revoked_at = NOW() - INTERVAL '1 minute' WHERE token_hash = $1", [
        crypto.createHash("sha256").update(raw).digest("hex"),
    ]);
    const r3 = await call("POST", "/auth/refresh", { cookie });
    assert.equal(r3.status, 401);
    const newer = r2.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("POST", "/auth/refresh", { cookie: newer })).status, 401, "family revoked");

    const noAuth = await call("GET", "/students");
    assert.equal(noAuth.status, 401);
});

test("rbac: student cannot list students or manage users; faculty sees only own sections", async () => {
    const student = await login("student1@college.edu");
    assert.equal((await call("GET", "/students", { token: student.token })).status, 403);
    assert.equal((await call("POST", "/users", { token: student.token, body: {} })).status, 403);
    const me = await call("GET", "/students/me", { token: student.token });
    assert.equal(me.status, 200);
    // A student cannot read another student's record.
    const other = (await query("SELECT id FROM students WHERE id <> $1 LIMIT 1", [me.body.data.id])).rows[0];
    assert.equal((await call("GET", `/students/${other.id}`, { token: student.token })).status, 403);

    const kiran = await login("kiran@college.edu"); // teaches ECE only
    const list = await call("GET", "/students?pageSize=100", { token: kiran.token });
    assert.equal(list.status, 200);
    assert.ok(list.body.data.length > 0);
    assert.ok(list.body.data.every((s) => s.department_code === "ECE"));
});

test("attendance: rotating QR + face verification end to end, with all rejection paths", async () => {
    const ravi = await login("ravi@college.edu");
    const allocs = await call("GET", "/academics/allocations", { token: ravi.token });
    const alloc = allocs.body.data.find((a) => a.section_label === "BTCSE-S3-A" && a.subject_code === "CS301");
    assert.ok(alloc, "ravi teaches CS301 to BTCSE-S3-A");

    // Clean up any active session from a previous run.
    await query("UPDATE attendance_sessions SET status = 'closed', closed_at = NOW() WHERE status = 'active'");

    const start = await call("POST", "/attendance/sessions", { token: ravi.token, body: { allocationId: alloc.id, durationMinutes: 10 } });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    const sessionId = start.body.data.id;

    // Another faculty cannot see this session's QR.
    const priya = await login("priya@college.edu");
    assert.equal((await call("GET", `/attendance/sessions/${sessionId}/qr`, { token: priya.token })).status, 403);

    const qrRes = await call("GET", `/attendance/sessions/${sessionId}/qr`, { token: ravi.token });
    assert.equal(qrRes.status, 200);
    const token = qrRes.body.data.token;
    assert.match(token, /^SCM1\./);
    assert.ok(qrRes.body.data.image.startsWith("data:image/png"));

    // Student in the section; reset their face so the test is repeatable.
    const s1 = await login("student2@college.edu");
    const sid = s1.user.student.id;
    await query("DELETE FROM face_embeddings WHERE student_id = $1", [sid]);
    await query("UPDATE students SET face_enrollment_locked = FALSE WHERE id = $1", [sid]);
    await query("DELETE FROM attendance_attempts WHERE student_id = $1", [sid]);

    // Scan before face registration -> 412
    assert.equal((await call("POST", "/attendance/scan", { token: s1.token, body: { qr: token } })).status, 412);

    // Face registration requires consent and consistent samples.
    const face = randomDescriptor(7);
    assert.equal((await call("POST", "/attendance/face", { token: s1.token, body: { consent: false, descriptors: [face, face, face] } })).status, 400);
    const inconsistent = await call("POST", "/attendance/face", { token: s1.token, body: { consent: true, descriptors: [face, randomDescriptor(99), face] } });
    assert.equal(inconsistent.status, 400);
    const reg = await call("POST", "/attendance/face", { token: s1.token, body: { consent: true, descriptors: [face, jitter(face, 0.01), jitter(face, -0.01)] } });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    // Re-registration is locked.
    assert.equal((await call("POST", "/attendance/face", { token: s1.token, body: { consent: true, descriptors: [face, face, face] } })).status, 409);
    // No API returns the stored descriptor.
    const status = await call("GET", "/attendance/face", { token: s1.token });
    assert.equal(status.body.data.registered, true);
    assert.ok(!JSON.stringify(status.body).includes("descriptor"));

    // Forged QR (wrong signature) and malformed QR are rejected.
    const parts = token.split(".");
    const forged = `${parts[0]}.${parts[1]}.${parts[2]}.AAAAAAAAAAAAAAAAAAAAAA`;
    assert.equal((await call("POST", "/attendance/scan", { token: s1.token, body: { qr: forged } })).status, 400);
    assert.equal((await call("POST", "/attendance/scan", { token: s1.token, body: { qr: '{"class_name":"CSE","time":0}' } })).status, 400);

    // A stale QR (two rotation windows old) is rejected.
    const sessionRow = (await query("SELECT * FROM attendance_sessions WHERE id = $1", [sessionId])).rows[0];
    const stale = qr.makeToken(sessionRow, Date.now() - sessionRow.qr_rotate_seconds * 2000).token;
    assert.equal((await call("POST", "/attendance/scan", { token: s1.token, body: { qr: stale } })).status, 400);

    // Student from another section is rejected.
    const sB = await login("student15@college.edu"); // BTCSE-S3-B
    assert.equal((await call("POST", "/attendance/scan", { token: sB.token, body: { qr: token } })).status, 403);

    // Valid scan -> scan ticket
    const scan = await call("POST", "/attendance/scan", { token: s1.token, body: { qr: token } });
    assert.equal(scan.status, 200, JSON.stringify(scan.body));
    assert.equal(scan.body.data.faceRequired, true);
    const ticket = scan.body.data.scanTicket;

    // Ticket cannot be used by another student.
    const s3 = await login("student3@college.edu");
    assert.equal((await call("POST", "/attendance/verify-face", { token: s3.token, body: { scanTicket: ticket, descriptor: face } })).status, 400);

    // Wrong face -> mismatch, logged
    const wrong = await call("POST", "/attendance/verify-face", { token: s1.token, body: { scanTicket: ticket, descriptor: randomDescriptor(42) } });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.error.code, "FACE_MISMATCH");

    // Right face -> marked
    const okFace = await call("POST", "/attendance/verify-face", { token: s1.token, body: { scanTicket: ticket, descriptor: jitter(face, 0.005) } });
    assert.equal(okFace.status, 200, JSON.stringify(okFace.body));
    assert.equal(okFace.body.data.marked, true);

    // Duplicate prevented (both at scan and verify)
    assert.equal((await call("POST", "/attendance/scan", { token: s1.token, body: { qr: token } })).status, 409);
    assert.equal((await call("POST", "/attendance/verify-face", { token: s1.token, body: { scanTicket: ticket, descriptor: face } })).status, 409);

    // Legacy bypass endpoints no longer exist.
    assert.equal((await call("POST", "/mark-attendance", { token: s1.token, body: { class_name: "CSE" } })).status, 404);

    // Roster shows the record + failed attempt; closing marks the rest absent.
    const roster = await call("GET", `/attendance/sessions/${sessionId}`, { token: ravi.token });
    const me = roster.body.data.roster.find((r) => r.student_id === sid);
    assert.equal(me.status, "present");
    assert.equal(me.method, "qr_face");
    assert.ok(roster.body.data.failedAttempts.length >= 1);

    const closed = await call("POST", `/attendance/sessions/${sessionId}/close`, { token: ravi.token });
    assert.equal(closed.body.data.status, "closed");
    const counts = (await query("SELECT status, COUNT(*) AS n FROM attendance_records WHERE session_id = $1 GROUP BY status", [sessionId])).rows;
    const absent = counts.find((c) => c.status === "absent");
    assert.ok(absent && absent.n >= 10, "rest of the section auto-marked absent");

    // Scan after close is rejected.
    assert.equal((await call("POST", "/attendance/scan", { token: s3.token, body: { qr: token } })).status, 400);

    // Correction is audited.
    const rec = (await query("SELECT id FROM attendance_records WHERE session_id = $1 AND status = 'absent' LIMIT 1", [sessionId])).rows[0];
    const corr = await call("PATCH", `/attendance/records/${rec.id}`, { token: ravi.token, body: { status: "excused", reason: "Medical certificate" } });
    assert.equal(corr.status, 200);
    const auditRow = (await query("SELECT 1 FROM audit_logs WHERE action = 'attendance.correct' AND entity_id = $1", [String(rec.id)])).rowCount;
    assert.equal(auditRow, 1);
});

test("attendance reports: student summary, parent view, section report", async () => {
    const s = await login("student1@college.edu");
    const sum = await call("GET", "/attendance/me/summary", { token: s.token });
    assert.equal(sum.status, 200);
    assert.ok(sum.body.data.subjects.length >= 4);

    const parent = await login("parent@college.edu");
    const psum = await call("GET", "/attendance/me/summary", { token: parent.token });
    assert.equal(psum.status, 200);
    assert.equal(psum.body.data.studentId, s.user.student.id);

    const hod = await login("hod.cse@college.edu");
    const sec = (await query("SELECT id FROM sections ORDER BY id LIMIT 1")).rows[0];
    const rep = await call("GET", `/attendance/reports/section?sectionId=${sec.id}`, { token: hod.token });
    assert.equal(rep.status, 200);
    assert.ok(rep.body.data.students.length > 0);
    const short = await call("GET", "/attendance/reports/shortage", { token: hod.token });
    assert.equal(short.status, 200);
});

test("timetable: conflicts are rejected, students see published timetable", async () => {
    const admin = await login("registrar@college.edu");
    // Pick an existing slot of faculty X and try to book X in another section at the same time.
    const slot = (await query(
        `SELECT ts.*, sa2.section_id AS other_section, sa2.subject_id AS other_subject
           FROM timetable_slots ts
           JOIN subject_allocations sa2 ON sa2.faculty_id = ts.faculty_id AND sa2.section_id <> ts.section_id
          WHERE NOT EXISTS (SELECT 1 FROM timetable_slots t3 WHERE t3.section_id = sa2.section_id AND t3.day_of_week = ts.day_of_week AND t3.period_id = ts.period_id)
          LIMIT 1`
    )).rows[0];
    if (slot) {
        const r = await call("PUT", "/timetable/slots", {
            token: admin.token,
            body: { sectionId: slot.other_section, dayOfWeek: slot.day_of_week, periodId: slot.period_id, subjectId: slot.other_subject },
        });
        assert.equal(r.status, 409, JSON.stringify(r.body));
    }
    const student = await login("student1@college.edu");
    const tt = await call("GET", "/timetable/me", { token: student.token });
    assert.equal(tt.status, 200);
    assert.ok(tt.body.data.slots.length > 0);
    const v = await call("POST", "/timetable/validate", { token: admin.token, body: {} });
    assert.equal(v.status, 200);
});

test("modules: disabling a module blocks its API without affecting others", async () => {
    const admin = await login("admin@college.edu");
    const student = await login("student1@college.edu");
    assert.equal((await call("PATCH", "/system/modules/lms", { token: admin.token, body: { enabled: false } })).status, 200);
    try {
        await new Promise((r) => setTimeout(r, 50));
        const { invalidateModuleCache } = require("../src/core/moduleRegistry");
        invalidateModuleCache();
        assert.equal((await call("GET", "/lms/subjects", { token: student.token })).status, 404);
        assert.equal((await call("GET", "/attendance/me/summary", { token: student.token })).status, 200);
        assert.equal((await call("PATCH", "/system/modules/students", { token: admin.token, body: { enabled: false } })).status, 400);
    } finally {
        await call("PATCH", "/system/modules/lms", { token: admin.token, body: { enabled: true } });
    }
});
