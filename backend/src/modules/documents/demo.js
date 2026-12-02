// Demo data: office staff account, certificate requests in different workflow states, one issued certificate.
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const env = require("../../config/env");
const svc = require("./documents.service");

const PASSWORD = "Password@123";

async function ensureOfficeUser(query) {
    let role = (await query("SELECT id FROM roles WHERE key = 'office_staff'")).rows[0];
    if (!role) {
        // Built-in roles are created at server start; make sure they exist when seeding standalone.
        await require("../../core/defaultRoles").ensureSystemRoles();
        role = (await query("SELECT id FROM roles WHERE key = 'office_staff'")).rows[0];
    }
    let uid = (await query("SELECT id FROM users WHERE LOWER(email) = 'office@college.edu' AND deleted_at IS NULL")).rows[0]?.id;
    if (!uid) {
        const hash = await bcrypt.hash(PASSWORD, 12);
        uid = (
            await query(
                "INSERT INTO users (email, password_hash, full_name, phone, email_verified) VALUES ('office@college.edu', $1, 'Meena Iyer (Office)', '9000000099', TRUE) RETURNING id",
                [hash]
            )
        ).rows[0].id;
    }
    if (role) await query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [uid, role.id]);
    return uid;
}

async function seedDemo({ query, withTransaction, adminId, log }) {
    const officeId = await ensureOfficeUser(query);
    if ((await query("SELECT 1 FROM certificate_requests LIMIT 1")).rowCount) {
        log("certificate requests already present, skipping");
        return;
    }
    const student = async (n) => (await query("SELECT st.id, st.user_id, st.department_id FROM students st JOIN users u ON u.id = st.user_id WHERE u.email = $1", [`student${n}@college.edu`])).rows[0];
    const type = async (key) => (await query("SELECT id FROM certificate_types WHERE key = $1", [key])).rows[0].id;
    const hodCse = (await query("SELECT id FROM users WHERE email = 'hod.cse@college.edu'")).rows[0]?.id || adminId;
    const parent = (await query("SELECT id FROM users WHERE email = 'parent@college.edu'")).rows[0]?.id;

    // [student no, type, purpose, final status, path of [status, actor, remarks]]
    const plan = [
        [1, "bonafide", "opening a savings bank account", "issued", [["office_review", null], ["approved", officeId, "Records verified"], ["issued", officeId, null]]],
        [1, "study_conduct", "passport application", "office_review", [["hod_review", null], ["office_review", hodCse, "Approved"]], parent],
        [4, "transfer", "admission to another university", "hod_review", [["hod_review", null]]],
        [5, "noc", "attending a 2-week summer internship at Infosys, Mysuru", "office_review", [["office_review", null]]],
        [6, "character", "scholarship application", "rejected", [["office_review", null], ["rejected", officeId, "Please collect the scholarship form from the office first"]]],
        [21, "internship", "a 6-week internship at BEL, Bengaluru (June–July)", "approved", [["hod_review", null], ["office_review", adminId, "OK"], ["approved", officeId, "Ready to print"]]],
        [13, "fee_structure", "education loan application at SBI", "office_review", [["office_review", null]]],
    ];

    await withTransaction(async (db) => {
        for (const [n, key, purpose, finalStatus, steps, requestedByOverride] of plan) {
            const st = await student(n);
            if (!st) continue;
            const requestedBy = requestedByOverride || st.user_id;
            const typeId = await type(key);
            const { rows } = await db.query(
                `INSERT INTO certificate_requests (student_id, type_id, purpose, status, requested_by, created_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5, NOW() - INTERVAL '6 days', NOW() - INTERVAL '1 day') RETURNING id`,
                [st.id, typeId, purpose, finalStatus, requestedBy]
            );
            const reqId = rows[0].id;
            await db.query(
                "INSERT INTO certificate_request_history (request_id, from_status, to_status, action, remarks, actor_id, created_at) VALUES ($1, NULL, 'submitted', 'submit', $2, $3, NOW() - INTERVAL '6 days')",
                [reqId, purpose, requestedBy]
            );
            let prev = "submitted";
            let day = 5;
            for (const [to, actor, remarks] of steps) {
                const action = prev === "submitted" ? "route" : to === "rejected" ? "reject" : to === "issued" ? "issue" : "approve";
                await db.query(
                    `INSERT INTO certificate_request_history (request_id, from_status, to_status, action, remarks, actor_id, created_at)
                     VALUES ($1,$2,$3,$4,$5,$6, NOW() - make_interval(days => $7))`,
                    [reqId, prev, to, action, remarks || null, actor, day--]
                );
                prev = to;
            }
            if (finalStatus === "issued") {
                const cert = await svc.issueCertificate(db, { typeId, studentId: st.id, requestId: reqId, issuedBy: officeId, vars: { purpose } });
                log(`issued ${cert.serial_no} (verify code ${cert.verification_code})`);
            }
        }

        // A couple of uploaded student documents (tiny placeholder PDFs) for the verification queue.
        fs.mkdirSync(env.uploadDir, { recursive: true });
        const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
        for (const [n, docType, title, status] of [
            [1, "marksheet", "Class XII marksheet", "verified"],
            [1, "id_proof", "Aadhaar card", "pending"],
            [2, "marksheet", "Class XII marksheet", "pending"],
        ]) {
            const st = await student(n);
            if (!st) continue;
            const stored = `${Date.now()}-demo-${n}-${docType}.pdf`;
            fs.writeFileSync(path.join(env.uploadDir, stored), pdf);
            await db.query(
                `INSERT INTO student_documents (student_id, doc_type, title, file_path, file_name, mime_type, size_bytes, status, uploaded_by, verified_by, verified_at)
                 VALUES ($1,$2,$3,$4,$5,'application/pdf',$6,$7,$8,$9,$10)`,
                [st.id, docType, title, stored, `${docType}.pdf`, pdf.length, status, st.user_id, status === "verified" ? officeId : null, status === "verified" ? new Date() : null]
            );
        }
    });
    log(`${plan.length} certificate requests, 3 student documents, office user office@college.edu`);
}

module.exports = { seedDemo };
