// Certificate rendering, serial numbers, verification codes and issuing.
// Also used by the events module to issue participation certificates.
const crypto = require("crypto");
const { query } = require("../../db");
const { getSetting } = require("../../core/settings");

// Crockford-like alphabet without ambiguous characters (0/O, 1/I/L).
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** Random, unguessable verification code (12 chars ≈ 59 bits). */
function generateVerificationCode(length = 12) {
    const bytes = crypto.randomBytes(length);
    let out = "";
    for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    return out;
}

/** "Aarav Sharma" -> "A**** S*****" */
const maskName = (name) =>
    String(name || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w[0] + "*".repeat(Math.max(1, w.length - 1)))
        .join(" ");

/** Replace {{key}} placeholders; unknown keys render as empty strings. */
const renderTemplate = (tpl, vars) => String(tpl || "").replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k) => (vars[k] == null ? "" : String(vars[k])));

const fmtLongDate = (d = new Date()) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "long", year: "numeric" });

async function institutionInfo(db) {
    const run = db ? db.query.bind(db) : query;
    const inst = (await run("SELECT name, code, address FROM institutions ORDER BY id LIMIT 1")).rows[0];
    const name = (await getSetting("institution.name")) || inst?.name || "Smart College";
    return { name, code: (inst?.code || "SC").toUpperCase().replace(/[^A-Z0-9]/g, ""), address: inst?.address || "" };
}

/** Placeholder values for a student (current profile). */
async function studentContext(studentId, db) {
    const run = db ? db.query.bind(db) : query;
    const s = (
        await run(
            `SELECT st.id, st.student_code, st.admission_no, st.date_of_birth, st.department_id, st.user_id,
                    u.full_name, c.name AS course_name, d.name AS department_name,
                    CASE WHEN sec.id IS NULL THEN '' ELSE c.code || '-S' || sec.semester || '-' || sec.name END AS section_label,
                    COALESCE(ay.name, (SELECT name FROM academic_years WHERE is_current LIMIT 1), '') AS academic_year
               FROM students st
               JOIN users u ON u.id = st.user_id
               JOIN courses c ON c.id = st.course_id
               JOIN departments d ON d.id = st.department_id
               LEFT JOIN sections sec ON sec.id = st.section_id
               LEFT JOIN academic_years ay ON ay.id = sec.academic_year_id
              WHERE st.id = $1`,
            [studentId]
        )
    ).rows[0];
    return s || null;
}

/** Next serial for a type in a year, using a row-locked counter (call inside a transaction). */
async function nextSerial(db, type, year, instCode) {
    const { rows } = await db.query(
        `INSERT INTO certificate_counters (type_id, year, last_seq) VALUES ($1, $2, 1)
         ON CONFLICT (type_id, year) DO UPDATE SET last_seq = certificate_counters.last_seq + 1
         RETURNING last_seq`,
        [type.id, year]
    );
    return `${instCode}/${type.code}/${year}/${String(rows[0].last_seq).padStart(4, "0")}`;
}

/**
 * Issue a certificate inside transaction `db`. Renders and snapshots the text.
 * @returns the certificate row
 */
async function issueCertificate(db, { typeId, studentId, requestId = null, eventId = null, issuedBy, vars = {}, titleOverride, bodyOverride }) {
    const type = (await db.query("SELECT * FROM certificate_types WHERE id = $1", [typeId])).rows[0];
    if (!type) throw new Error("Certificate type not found");
    const student = await studentContext(studentId, db);
    if (!student) throw new Error("Student not found");
    const inst = await institutionInfo(db);
    const now = new Date();
    const context = {
        full_name: student.full_name,
        student_code: student.student_code,
        admission_no: student.admission_no,
        course_name: student.course_name,
        department_name: student.department_name,
        section_label: student.section_label,
        academic_year: student.academic_year,
        date_of_birth: student.date_of_birth || "",
        institution_name: inst.name,
        date: fmtLongDate(now),
        ...vars,
    };
    const title = renderTemplate(titleOverride || type.title, context);
    const body = renderTemplate(bodyOverride || type.body_template, context);
    const serial = await nextSerial(db, type, now.getFullYear(), inst.code);
    // Retry on the (astronomically unlikely) verification code collision.
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateVerificationCode();
        const { rows } = await db.query(
            `INSERT INTO certificates (type_id, student_id, request_id, event_id, serial_no, verification_code, title, body,
                                       student_name, student_code, issued_by, issued_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (verification_code) DO NOTHING
             RETURNING *`,
            [type.id, studentId, requestId, eventId, serial, code, title, body, student.full_name, student.student_code, issuedBy, now]
        );
        if (rows[0]) return rows[0];
    }
    throw new Error("Could not generate a unique verification code");
}

module.exports = { generateVerificationCode, maskName, renderTemplate, studentContext, institutionInfo, nextSerial, issueCertificate, fmtLongDate };
