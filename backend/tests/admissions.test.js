// These tests simulate many client IPs via X-Forwarded-For, so trust one proxy hop (as behind nginx).
process.env.TRUST_PROXY = "1";
// Admissions tests. Run: node --test --test-concurrency=1 tests/admissions.test.js
// Applications use zz.adm.* emails and are removed (with any enrolled student/parent accounts) afterwards.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const express = require("express");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const errorHandler = require("../src/middleware/errorHandler");
const { invalidateRoleCache } = require("../src/core/rbac");
const { invalidateModuleCache } = require("../src/core/moduleRegistry");
const { removeFile } = require("../src/middleware/upload");
const authModule = require("../src/modules/auth");
const admissionsManifests = require("../src/modules/admissions");

const PASSWORD = "Password@123";
const [mainManifest] = admissionsManifests;
const ALL = mainManifest.permissions.map((p) => p.key);
const GRANTS = {
    super_admin: ALL,
    admin: ALL,
    admissions_officer: ALL,
    principal: ["admissions.read"],
    office_staff: ["admissions.read"],
};

let server;
let base;
const randomIp = () => `10.${crypto.randomInt(255)}.${crypto.randomInt(255)}.${crypto.randomInt(1, 255)}`;
const tag = crypto.randomBytes(3).toString("hex");
const email = (n) => `zz.adm.${tag}.${n}@example.com`;

async function call(method, path, { token, body, form, ip } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            "X-Forwarded-For": ip || randomIp(),
        },
        body: form || (body ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json = text;
    try {
        json = JSON.parse(text);
    } catch {
        /* CSV / file */
    }
    return { status: res.status, body: json, headers: res.headers };
}

async function login(e) {
    const r = await call("POST", "/auth/login", { body: { email: e, password: PASSWORD } });
    assert.equal(r.status, 200, `login ${e}: ${JSON.stringify(r.body)}`);
    return { token: r.body.data.accessToken, user: r.body.data.user };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
const PDF = Buffer.from("%PDF-1.4\n% test marksheet\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");

function appForm(overrides = {}, files = {}) {
    const fields = {
        courseId: String(S.courseId),
        fullName: "Test Applicant",
        dateOfBirth: "2008-04-12",
        gender: "female",
        email: email("a"),
        phone: "9876543210",
        address: "12, Test Street, Hyderabad",
        guardianName: "Test Guardian",
        guardianRelation: "Mother",
        guardianPhone: "9876500000",
        guardianEmail: email("parent"),
        previousSchool: "Test Junior College",
        previousBoard: "CBSE",
        marksPercent: "87.5",
        declaration: "true",
        website: "",
        ...overrides,
    };
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
    const photo = files.photo === undefined ? { data: PNG, name: "photo.png", type: "image/png" } : files.photo;
    const marksheet = files.marksheet === undefined ? { data: PDF, name: "marks.pdf", type: "application/pdf" } : files.marksheet;
    if (photo) form.append("photo", new Blob([photo.data], { type: photo.type }), photo.name);
    if (marksheet) form.append("marksheet", new Blob([marksheet.data], { type: marksheet.type }), marksheet.name);
    return form;
}

async function cleanup() {
    const apps = (await query("SELECT id, student_id, photo_path, marksheet_path FROM admission_applications WHERE email LIKE 'zz.adm.%'")).rows;
    for (const a of apps) [a.photo_path, a.marksheet_path].forEach((f) => f && removeFile(f));
    const studentIds = apps.map((a) => a.student_id).filter(Boolean);
    await query("DELETE FROM admission_applications WHERE email LIKE 'zz.adm.%'");
    if (studentIds.length) {
        const users = (await query("SELECT user_id FROM students WHERE id = ANY($1)", [studentIds])).rows.map((r) => r.user_id);
        const parents = (await query("SELECT user_id FROM student_guardians WHERE student_id = ANY($1)", [studentIds])).rows.map((r) => r.user_id);
        await query("DELETE FROM student_guardians WHERE student_id = ANY($1)", [studentIds]);
        await query("DELETE FROM students WHERE id = ANY($1)", [studentIds]);
        await query("DELETE FROM users WHERE id = ANY($1)", [[...users, ...parents]]);
    }
    await query("DELETE FROM users WHERE email LIKE 'zz.adm.%'");
}

function buildApp() {
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    const api = express.Router();
    api.use(authModule.basePath, authModule.router);
    for (const m of admissionsManifests) api.use(m.basePath, ...(m.public ? [] : [authenticate]), m.router);
    app.use("/api/v1", api);
    app.use(errorHandler);
    return app;
}

const S = {};

before(async () => {
    for (const p of mainManifest.permissions) {
        await query("INSERT INTO permissions (key, module_key, description) VALUES ($1, 'admissions', $2) ON CONFLICT (key) DO NOTHING", [p.key, p.description]);
    }
    for (const [role, perms] of Object.entries(GRANTS)) {
        await query(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = $1 AND p.key = ANY($2) ON CONFLICT DO NOTHING",
            [role, perms]
        );
    }
    // The public router refuses requests while the module is disabled; register it as installed + enabled.
    await query(
        `INSERT INTO modules (key, name, description, is_installed, enabled, sort_order) VALUES ('admissions', 'Admissions', $1, TRUE, TRUE, 45)
         ON CONFLICT (key) DO UPDATE SET is_installed = TRUE, enabled = TRUE`,
        [mainManifest.description]
    );
    invalidateModuleCache();
    invalidateRoleCache();
    await cleanup();
    const courses = (await query("SELECT id, code FROM courses WHERE code IN ('BTCSE', 'BTECE')")).rows;
    S.courseId = courses.find((c) => c.code === "BTCSE").id;
    S.eceId = courses.find((c) => c.code === "BTECE").id;
    S.sectionA = (await query("SELECT s.id FROM sections s WHERE s.course_id = $1 AND s.semester = 3 AND s.name = 'A'", [S.courseId])).rows[0].id;
    S.eceSection = (await query("SELECT s.id FROM sections s WHERE s.course_id = $1 LIMIT 1", [S.eceId])).rows[0].id;
    S.savedSettings = (await query("SELECT * FROM admission_settings WHERE course_id = ANY($1)", [[S.courseId, S.eceId]])).rows;

    server = buildApp().listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await cleanup();
    // Restore intake settings as they were.
    await query("DELETE FROM admission_settings WHERE course_id = ANY($1)", [[S.courseId, S.eceId]]);
    for (const s of S.savedSettings || []) {
        await query(
            "INSERT INTO admission_settings (course_id, is_open, intake_capacity, last_date, notes, updated_by) VALUES ($1,$2,$3,$4,$5,$6)",
            [s.course_id, s.is_open, s.intake_capacity, s.last_date, s.notes, s.updated_by]
        );
    }
    await pool.end();
});

test("settings: admin opens BTCSE, closes BTECE; only open courses are public", async () => {
    S.admin = await login("admin@college.edu");
    S.student = await login("student1@college.edu");
    assert.equal((await call("PUT", `/admissions/settings/${S.courseId}`, { token: S.student.token, body: { isOpen: true } })).status, 403);
    const open = await call("PUT", `/admissions/settings/${S.courseId}`, { token: S.admin.token, body: { isOpen: true, intakeCapacity: 120, lastDate: "2099-12-31" } });
    assert.equal(open.status, 200, JSON.stringify(open.body));
    const closed = await call("PUT", `/admissions/settings/${S.eceId}`, { token: S.admin.token, body: { isOpen: false, intakeCapacity: null } });
    assert.equal(closed.status, 200);
    const list = await call("GET", "/public/admissions/courses");
    assert.equal(list.status, 200);
    assert.ok(list.body.data.some((c) => c.id === S.courseId));
    assert.ok(!list.body.data.some((c) => c.id === S.eceId), "closed course not listed");
});

test("public apply: validation, file checks, declaration, closed course, honeypot", async () => {
    const ip = randomIp();
    const bad = await call("POST", "/public/admissions/apply", { form: appForm({ fullName: "", email: "not-an-email", marksPercent: "140" }), ip });
    assert.equal(bad.status, 400);
    const fields = bad.body.error.details.map((d) => d.field);
    assert.ok(fields.includes("fullName") && fields.includes("email") && fields.includes("marksPercent"), JSON.stringify(fields));

    assert.equal((await call("POST", "/public/admissions/apply", { form: appForm({ declaration: undefined }) })).status, 400, "declaration required");
    assert.equal((await call("POST", "/public/admissions/apply", { form: appForm({}, { marksheet: null }) })).status, 400, "marksheet required");
    const txt = await call("POST", "/public/admissions/apply", { form: appForm({}, { photo: { data: Buffer.from("hello"), name: "photo.txt", type: "text/plain" } }) });
    assert.equal(txt.status, 400, "type allow-list");
    const fake = await call("POST", "/public/admissions/apply", { form: appForm({}, { photo: { data: Buffer.from("not really a png file"), name: "p.png", type: "image/png" } }) });
    assert.equal(fake.status, 400, "magic bytes check");
    assert.match(fake.body.error.message, /does not match/);
    const big = await call("POST", "/public/admissions/apply", { form: appForm({}, { photo: { data: Buffer.concat([PNG, Buffer.alloc(2.5 * 1024 * 1024)]), name: "p.png", type: "image/png" } }) });
    assert.equal(big.status, 400, "size limit");
    assert.equal((await call("POST", "/public/admissions/apply", { form: appForm({ courseId: String(S.eceId) }) })).status, 400, "closed course");

    const hp = await call("POST", "/public/admissions/apply", { form: appForm({ website: "http://spam.example", email: email("bot") }) });
    assert.equal(hp.status, 201);
    assert.equal(hp.body.data.applicationNo, null);
    assert.equal((await query("SELECT 1 FROM admission_applications WHERE email = $1", [email("bot")])).rowCount, 0, "honeypot stores nothing");
});

test("public apply: sequential application numbers, duplicate rejected, status needs matching email", async () => {
    const a = await call("POST", "/public/admissions/apply", { form: appForm({ email: email("a"), fullName: "Asha Verma", marksPercent: "87.5" }) });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.match(a.body.data.applicationNo, /^APP-\d{4}-\d{5}$/);
    const b = await call("POST", "/public/admissions/apply", { form: appForm({ email: email("b"), fullName: "Bala Krishna", marksPercent: "93.25", guardianEmail: "" }) });
    assert.equal(b.status, 201);
    const seq = (no) => Number(no.split("-")[2]);
    assert.equal(seq(b.body.data.applicationNo), seq(a.body.data.applicationNo) + 1);
    const c = await call("POST", "/public/admissions/apply", { form: appForm({ email: email("c"), fullName: "Chitra Rao", marksPercent: "71" }) });
    assert.equal(c.status, 201);
    S.appA = a.body.data.applicationNo;
    S.appB = b.body.data.applicationNo;
    S.appC = c.body.data.applicationNo;

    const dup = await call("POST", "/public/admissions/apply", { form: appForm({ email: email("a").toUpperCase() }) });
    assert.equal(dup.status, 409);

    const wrong = await call("POST", "/public/admissions/status", { body: { applicationNo: S.appA, email: email("b") } });
    assert.equal(wrong.status, 404);
    const right = await call("POST", "/public/admissions/status", { body: { applicationNo: S.appA.toLowerCase(), email: email("a") } });
    assert.equal(right.status, 200);
    assert.equal(right.body.data.status, "submitted");
    assert.deepEqual(Object.keys(right.body.data).sort(), ["applicationNo", "courseName", "remarks", "status", "submittedAt", "updatedAt"]);
    assert.equal(right.body.data.email, undefined);
});

test("public endpoints are rate-limited per IP", async () => {
    const ip = randomIp();
    let last;
    for (let i = 0; i < 9; i++) last = await call("POST", "/public/admissions/apply", { form: appForm({ fullName: "" }), ip });
    assert.equal(last.status, 429);
    assert.equal(last.body.error.code, "RATE_LIMITED");
    const ip2 = randomIp();
    for (let i = 0; i < 21; i++) last = await call("POST", "/public/admissions/status", { body: { applicationNo: "APP-2026-99999", email: "x@example.com" }, ip: ip2 });
    assert.equal(last.status, 429);
});

test("workflow: permissions, transitions, documents, verification, merit list", async () => {
    S.officer = await login("admissions@college.edu");
    assert.equal((await call("GET", "/admissions/applications", { token: S.student.token })).status, 403);
    const list = await call("GET", `/admissions/applications?search=zz.adm.${tag}&pageSize=50`, { token: S.officer.token });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 3);
    const byNo = Object.fromEntries(list.body.data.map((a) => [a.application_no, a]));
    S.idA = byNo[S.appA].id;
    S.idB = byNo[S.appB].id;
    S.idC = byNo[S.appC].id;

    const detail = await call("GET", `/admissions/applications/${S.idA}`, { token: S.officer.token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.has_photo, true);
    assert.equal(detail.body.data.photo_path, undefined, "stored path not exposed");
    assert.deepEqual(detail.body.data.allowed_transitions, ["under_review", "rejected"]);

    const photo = await call("GET", `/admissions/applications/${S.idA}/documents/photo`, { token: S.officer.token });
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get("content-type"), "image/png");
    assert.equal((await call("GET", `/admissions/applications/${S.idA}/documents/marksheet`, { token: S.student.token })).status, 403);

    const skip = await call("PATCH", `/admissions/applications/${S.idA}/status`, { token: S.officer.token, body: { status: "approved" } });
    assert.equal(skip.status, 400, "cannot jump from submitted to approved");
    for (const status of ["under_review", "shortlisted", "approved"]) {
        const r = await call("PATCH", `/admissions/applications/${S.idA}/status`, { token: S.officer.token, body: { status, remarks: `to ${status}` } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    assert.equal((await call("PATCH", `/admissions/applications/${S.idC}/status`, { token: S.officer.token, body: { status: "rejected" } })).status, 400, "reject needs remarks");
    assert.equal((await call("PATCH", `/admissions/applications/${S.idC}/status`, { token: S.officer.token, body: { status: "rejected", remarks: "Incomplete documents" } })).status, 200);
    const pub = await call("POST", "/public/admissions/status", { body: { applicationNo: S.appC, email: email("c") } });
    assert.equal(pub.body.data.status, "rejected");
    assert.equal(pub.body.data.remarks, "Incomplete documents");

    const v = await call("PATCH", `/admissions/applications/${S.idA}/verification`, { token: S.officer.token, body: { photo: true, marksheet: true } });
    assert.equal(v.status, 200);
    assert.deepEqual(v.body.data.docs_verified, { photo: true, marksheet: true });

    const merit = await call("GET", `/admissions/merit?courseId=${S.courseId}`, { token: S.officer.token });
    assert.equal(merit.status, 200);
    const marks = merit.body.data.map((m) => m.marks_percent);
    assert.deepEqual(marks, [...marks].sort((x, y) => y - x), "sorted by marks desc");
    const mine = merit.body.data.filter((m) => [S.appA, S.appB, S.appC].includes(m.application_no));
    assert.deepEqual(mine.map((m) => m.application_no), [S.appB, S.appA], "rejected excluded, higher marks first");
    const csv = await call("GET", `/admissions/merit?courseId=${S.courseId}&format=csv`, { token: S.officer.token });
    assert.equal(csv.status, 200);
    assert.match(csv.body, /^Rank,Application No,Name,Marks %/);
});

test("enroll: only approved, creates exactly one student (+ parent), re-enroll rejected", async () => {
    const notApproved = await call("POST", `/admissions/applications/${S.idB}/enroll`, { token: S.officer.token, body: { sectionId: S.sectionA } });
    assert.equal(notApproved.status, 400);
    const wrongSection = await call("POST", `/admissions/applications/${S.idA}/enroll`, { token: S.officer.token, body: { sectionId: S.eceSection } });
    assert.equal(wrongSection.status, 400, "section must belong to the course");
    assert.equal((await call("POST", `/admissions/applications/${S.idA}/enroll`, { token: S.student.token, body: {} })).status, 403);

    const r = await call("POST", `/admissions/applications/${S.idA}/enroll`, { token: S.officer.token, body: { sectionId: S.sectionA, createParentAccount: true } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(r.body.data.temporaryPassword, "temporary password returned once");
    assert.match(r.body.data.studentCode, /^\d{4}CSE\d{4}$/);
    assert.equal(r.body.data.email, email("a"));
    assert.ok(r.body.data.parent?.temporaryPassword, JSON.stringify(r.body.data.parent));

    const students = (await query("SELECT s.id, s.section_id, s.admission_no FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = $1", [email("a")])).rows;
    assert.equal(students.length, 1);
    assert.equal(students[0].section_id, S.sectionA);
    assert.equal(students[0].admission_no, S.appA);
    const app = (await query("SELECT status, student_id FROM admission_applications WHERE id = $1", [S.idA])).rows[0];
    assert.equal(app.status, "enrolled");
    assert.equal(app.student_id, students[0].id);
    assert.equal((await query("SELECT 1 FROM student_guardians WHERE student_id = $1", [students[0].id])).rowCount, 1);

    const again = await call("POST", `/admissions/applications/${S.idA}/enroll`, { token: S.officer.token, body: { sectionId: S.sectionA } });
    assert.equal(again.status, 409);
    assert.equal((await query("SELECT COUNT(*) AS n FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = $1", [email("a")])).rows[0].n, 1);
    const audits = await query("SELECT 1 FROM audit_logs WHERE action = 'admission.enroll' AND entity_id = $1", [String(S.idA)]);
    assert.equal(audits.rowCount, 1);

    // New student can sign in with the one-time password.
    const li = await call("POST", "/auth/login", { body: { email: email("a"), password: r.body.data.temporaryPassword } });
    assert.equal(li.status, 200);
});
