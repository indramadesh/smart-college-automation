// Documents & certificates: workflow, permissions, scoping, serials, public verification, uploads.
// Run: node --test --test-concurrency=1 tests/documents.test.js   (needs the seeded demo database)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { pool, query } = require("../src/db");
const { authenticate } = require("../src/middleware/authenticate");
const { requireModule } = require("../src/middleware/authorize");
const errorHandler = require("../src/middleware/errorHandler");
const { syncManifests, invalidateModuleCache } = require("../src/core/moduleRegistry");
const { invalidateRoleCache } = require("../src/core/rbac");
const { hashPassword } = require("../src/modules/auth/auth.service");
const { ensureSystemRoles } = require("../src/core/defaultRoles");

const PASSWORD = "Password@123";
let server;
let base;
const created = { requests: [], certificates: [], docs: [] };

const GRANTS = {
    "documents.request": ["student", "parent"],
    "documents.approve": ["hod"],
    "documents.process": ["office_staff", "admin"],
    "documents.manage": ["admin"],
};

async function ensureUser(email, fullName, role) {
    let uid = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL", [email])).rows[0]?.id;
    if (!uid) {
        const { rows } = await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1, $2, $3, TRUE) RETURNING id", [email, await hashPassword(PASSWORD), fullName]);
        uid = rows[0].id;
    }
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING", [uid, role]);
    return uid;
}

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

async function call(method, path, { token, body, form } = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form || (body ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        /* non-JSON (file download) */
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

const typeId = async (key) => (await query("SELECT id FROM certificate_types WHERE key = $1", [key])).rows[0].id;
const studentId = async (n) => (await query("SELECT st.id FROM students st JOIN users u ON u.id = st.user_id WHERE u.email = $1", [`student${n}@college.edu`])).rows[0].id;

/** Cancel any in-progress request (e.g. from demo data) so the test can create a fresh one. */
async function clearActive(sid, key) {
    await query(
        "UPDATE certificate_requests SET status = 'cancelled' WHERE student_id = $1 AND type_id = (SELECT id FROM certificate_types WHERE key = $2) AND status IN ('submitted','hod_review','office_review','approved')",
        [sid, key]
    );
}

async function newRequest(token, key, purpose, extra = {}) {
    const r = await call("POST", "/documents/requests", { token, body: { typeId: await typeId(key), purpose, ...extra } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    created.requests.push(r.body.data.id);
    return r.body.data;
}

async function act(token, reqId, action, extra = {}) {
    return call("POST", `/documents/requests/${reqId}/action`, { token, body: { action, ...extra } });
}

before(async () => {
    const docs = require("../src/modules/documents");
    const auth = require("../src/modules/auth");
    await syncManifests(docs.filter((m) => !m.mountOnly), []);
    await ensureSystemRoles(); // creates built-in roles such as office_staff if the server has not yet
    await query("UPDATE modules SET enabled = TRUE WHERE key = 'documents'");
    invalidateModuleCache();
    for (const [perm, roles] of Object.entries(GRANTS)) {
        await query(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = ANY($1) AND p.key = $2 ON CONFLICT DO NOTHING",
            [roles, perm]
        );
    }
    invalidateRoleCache();
    await ensureUser("office@college.edu", "Meena Iyer (Office)", "office_staff");
    server = buildApp([auth, ...docs]).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    for (const n of [1, 2, 3]) await clearActive(await studentId(n), "bonafide");
    await clearActive(await studentId(2), "study_conduct");
    await clearActive(await studentId(1), "character");
});

after(async () => {
    server?.close();
    if (created.certificates.length || created.requests.length) {
        await query("DELETE FROM certificates WHERE id = ANY($1) OR request_id = ANY($2)", [created.certificates, created.requests]);
        await query("DELETE FROM certificate_requests WHERE id = ANY($1)", [created.requests]);
    }
    if (created.docs.length) {
        const files = (await query("SELECT file_path FROM student_documents WHERE id = ANY($1)", [created.docs])).rows;
        const { removeFile } = require("../src/middleware/upload");
        files.forEach((f) => removeFile(f.file_path));
        await query("DELETE FROM student_documents WHERE id = ANY($1)", [created.docs]);
    }
    await pool.end();
});

test("types: students see requestable types only", async () => {
    const t = await login("student1@college.edu");
    const r = await call("GET", "/documents/types", { token: t });
    assert.equal(r.status, 200);
    const keys = r.body.data.map((x) => x.key);
    for (const k of ["bonafide", "study_conduct", "transfer", "noc", "character", "course_completion", "fee_structure", "internship", "custom"]) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes("participation"));
    const s = await call("POST", "/documents/types", { token: t, body: { key: "x_test", code: "XT", name: "X", title: "X", bodyTemplate: "x" } });
    assert.equal(s.status, 403);
});

test("workflow without HOD: request, duplicate blocked, student cannot approve, office approves and issues", async () => {
    const s1 = await login("student1@college.edu");
    const office = await login("office@college.edu");
    const req1 = await newRequest(s1, "bonafide", "bank account opening");
    assert.equal(req1.status, "office_review");

    const dup = await call("POST", "/documents/requests", { token: s1, body: { typeId: await typeId("bonafide"), purpose: "again" } });
    assert.equal(dup.status, 409);

    assert.equal((await act(s1, req1.id, "approve")).status, 403, "student cannot approve");
    assert.equal((await act(s1, req1.id, "issue")).status, 403, "student cannot issue");
    assert.equal((await act(office, req1.id, "issue")).status, 400, "must approve before issuing");
    assert.equal((await act(office, req1.id, "reject")).status, 400, "rejection needs remarks");

    const a = await act(office, req1.id, "approve", { remarks: "Verified" });
    assert.equal(a.status, 200);
    assert.equal(a.body.data.status, "approved");
    const i = await act(office, req1.id, "issue");
    assert.equal(i.status, 200, JSON.stringify(i.body));
    assert.equal(i.body.data.status, "issued");
    const cert = i.body.data.certificate;
    created.certificates.push(cert.id);
    assert.match(cert.serial_no, /^[A-Z0-9]+\/BON\/\d{4}\/\d{4}$/);
    assert.match(cert.verification_code, /^[A-Z0-9]{12}$/);

    const detail = await call("GET", `/documents/requests/${req1.id}`, { token: s1 });
    assert.equal(detail.body.data.status, "issued");
    assert.deepEqual(detail.body.data.history.map((h) => h.to_status), ["submitted", "office_review", "approved", "issued"]);
    assert.equal((await act(office, req1.id, "issue")).status, 400, "cannot issue twice");

    const c = await call("GET", `/documents/certificates/${cert.id}`, { token: s1 });
    assert.equal(c.status, 200);
    assert.match(c.body.data.body, /bank account opening/);
    assert.match(c.body.data.qr, /^data:image\/png;base64,/);
    assert.ok(c.body.data.verify_url.endsWith(`/verify/${cert.verification_code}`));
});

test("serials are unique and sequential per type", async () => {
    const office = await login("office@college.edu");
    const serials = [];
    for (const n of [2, 3]) {
        const t = await login(`student${n}@college.edu`);
        const r = await newRequest(t, "bonafide", "scholarship application");
        await act(office, r.id, "approve");
        const i = await act(office, r.id, "issue");
        assert.equal(i.status, 200);
        created.certificates.push(i.body.data.certificate.id);
        serials.push(i.body.data.certificate.serial_no);
    }
    const seq = serials.map((s) => Number(s.split("/").pop()));
    assert.equal(seq[1], seq[0] + 1, `sequential: ${serials.join(", ")}`);
    assert.notEqual(serials[0], serials[1]);
});

test("HOD step: only the student's own HOD may approve; office cannot skip it", async () => {
    const s2 = await login("student2@college.edu");
    const office = await login("office@college.edu");
    const r = await newRequest(s2, "study_conduct", "passport verification");
    assert.equal(r.status, "hod_review");
    assert.equal((await act(office, r.id, "approve")).status, 403, "office cannot do HOD step");
    const hodEce = await login("hod.ece@college.edu");
    const other = await act(hodEce, r.id, "approve");
    assert.ok([403, 404].includes(other.status), "other department HOD blocked");
    const hod = await login("hod.cse@college.edu");
    const q = await call("GET", "/documents/requests?status=pending", { token: hod });
    assert.ok(q.body.data.some((x) => x.id === r.id), "HOD sees it in pending queue");
    const a = await act(hod, r.id, "approve", { remarks: "OK" });
    assert.equal(a.status, 200);
    assert.equal(a.body.data.status, "office_review");
    assert.equal((await act(hod, r.id, "approve")).status, 403, "HOD cannot do office step");
    assert.equal((await act(office, r.id, "approve")).status, 200);
    const i = await act(office, r.id, "issue");
    assert.equal(i.status, 200);
    created.certificates.push(i.body.data.certificate.id);
    assert.match(i.body.data.certificate.serial_no, /\/SCC\//);
});

test("scoping: students see only own requests; parent sees child's and can request for them", async () => {
    const s1 = await login("student1@college.edu");
    const s2 = await login("student2@college.edu");
    const sid1 = await studentId(1);
    const sid2 = await studentId(2);
    const list = await call("GET", "/documents/requests", { token: s2 });
    assert.equal(list.status, 200);
    assert.ok(list.body.data.length > 0);
    assert.ok(list.body.data.every((x) => x.student_id === sid2), "only own");

    const mine = (await call("GET", "/documents/requests", { token: s1 })).body.data;
    const foreign = mine[0];
    assert.equal((await call("GET", `/documents/requests/${foreign.id}`, { token: s2 })).status, 404);
    const certs = await call("GET", "/documents/certificates", { token: s2 });
    assert.ok(certs.body.data.every((c) => c.student_id !== sid1));

    const parent = await login("parent@college.edu");
    const pr = await newRequest(parent, "character", "visa application");
    assert.equal(pr.student_id, sid1);
    const pl = await call("GET", "/documents/requests", { token: parent });
    assert.ok(pl.body.data.every((x) => x.student_id === sid1));
    // Child can cancel; office can no longer act.
    const c = await act(s1, pr.id, "cancel");
    assert.equal(c.status, 200);
    assert.equal((await act(await login("office@college.edu"), pr.id, "approve")).status, 400);
});

test("public verification: masked data only; revocation; print log; snapshot", async () => {
    const certId = created.certificates[0];
    const code = (await query("SELECT verification_code, student_id FROM certificates WHERE id = $1", [certId])).rows[0];
    const v = await call("GET", `/verify/certificate/${code.verification_code}`);
    assert.equal(v.status, 200);
    assert.deepEqual(Object.keys(v.body.data).sort(), ["issueDate", "serialNo", "status", "studentName", "type", "valid"]);
    assert.equal(v.body.data.valid, true);
    const realName = (await query("SELECT u.full_name FROM students st JOIN users u ON u.id = st.user_id WHERE st.id = $1", [code.student_id])).rows[0].full_name;
    assert.notEqual(v.body.data.studentName, realName);
    assert.match(v.body.data.studentName, /^[A-Za-z]\*+( [A-Za-z.]\*+)*$/);
    assert.equal((await call("GET", "/verify/certificate/ZZZZZZZZZZZZ")).status, 404);
    assert.equal((await call("GET", "/verify/certificate/bad!code")).status, 400);

    // Snapshot: renaming the student does not change the issued certificate.
    const s1 = await login("student1@college.edu");
    const uid = (await query("SELECT user_id FROM students WHERE id = $1", [code.student_id])).rows[0].user_id;
    await query("UPDATE users SET full_name = 'Renamed Person' WHERE id = $1", [uid]);
    try {
        const c = await call("GET", `/documents/certificates/${certId}`, { token: s1 });
        assert.equal(c.body.data.student_name, realName);
        assert.ok(c.body.data.body.includes(realName));
    } finally {
        await query("UPDATE users SET full_name = $2 WHERE id = $1", [uid, realName]);
    }

    // Print log
    assert.equal((await call("POST", `/documents/certificates/${certId}/print`, { token: s1, body: {} })).status, 200);
    assert.equal((await call("GET", `/documents/certificates/${certId}/prints`, { token: s1 })).status, 403);
    const office = await login("office@college.edu");
    const prints = await call("GET", `/documents/certificates/${certId}/prints`, { token: office });
    assert.ok(prints.body.data.length >= 1);

    // Revocation: admin only, once, reflected publicly.
    assert.equal((await call("POST", `/documents/certificates/${certId}/revoke`, { token: office, body: { reason: "Issued in error" } })).status, 403);
    const admin = await login("registrar@college.edu");
    const rv = await call("POST", `/documents/certificates/${certId}/revoke`, { token: admin, body: { reason: "Issued in error" } });
    assert.equal(rv.status, 200);
    assert.equal((await call("POST", `/documents/certificates/${certId}/revoke`, { token: admin, body: { reason: "Issued in error" } })).status, 409);
    const v2 = await call("GET", `/verify/certificate/${code.verification_code.toLowerCase()}`);
    assert.equal(v2.body.data.valid, false);
    assert.equal(v2.body.data.status, "revoked");
    const auditRow = await query("SELECT 1 FROM audit_logs WHERE action = 'documents.certificate.revoke' AND entity_id = $1", [String(certId)]);
    assert.equal(auditRow.rowCount, 1);
});

test("student documents: upload own, scoped download, office verifies", async () => {
    const s1 = await login("student1@college.edu");
    const form = new FormData();
    form.append("docType", "marksheet");
    form.append("title", "SSC marksheet");
    form.append("file", new Blob([Buffer.from("%PDF-1.4\n%test\n")], { type: "application/pdf" }), "ssc.pdf");
    const up = await call("POST", "/documents/student-docs", { token: s1, form });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    created.docs.push(up.body.data.id);
    const docId = up.body.data.id;

    const bad = new FormData();
    bad.append("docType", "marksheet");
    bad.append("title", "x");
    bad.append("file", new Blob(["a,b"], { type: "text/csv" }), "x.csv");
    const badUp = await call("POST", "/documents/student-docs", { token: s1, form: bad });
    assert.equal(badUp.status, 400);

    const dl = await call("GET", `/documents/student-docs/${docId}/download`, { token: s1 });
    assert.equal(dl.status, 200);
    assert.ok(dl.text.startsWith("%PDF"));
    const s2 = await login("student2@college.edu");
    assert.equal((await call("GET", `/documents/student-docs/${docId}/download`, { token: s2 })).status, 404);
    assert.equal((await call("PATCH", `/documents/student-docs/${docId}/verify`, { token: s1, body: { status: "verified" } })).status, 403);

    const office = await login("office@college.edu");
    const v = await call("PATCH", `/documents/student-docs/${docId}/verify`, { token: office, body: { status: "verified", remarks: "Original seen" } });
    assert.equal(v.status, 200);
    assert.equal(v.body.data.status, "verified");
    assert.equal((await call("DELETE", `/documents/student-docs/${docId}`, { token: s1 })).status, 403, "verified docs are locked for students");
});
