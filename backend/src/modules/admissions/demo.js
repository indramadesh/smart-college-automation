// Demo admissions: open intake for the two B.Tech courses and a few applications in various states.
const { nextApplicationNo } = require("./admissions.service");

const APPS = [
    ["Aarav Sharma", "2008-03-14", "male", 94.2, "CBSE", "BTCSE", "approved", "Strong academics; documents verified."],
    ["Diya Patel", "2008-07-22", "female", 91.5, "State Board", "BTCSE", "shortlisted", null],
    ["Rohan Gupta", "2007-11-02", "male", 88.0, "ICSE", "BTCSE", "under_review", null],
    ["Sneha Reddy", "2008-01-30", "female", 79.4, "State Board", "BTCSE", "submitted", null],
    ["Vikram Joshi", "2007-09-18", "male", 62.5, "CBSE", "BTCSE", "rejected", "Below the minimum eligibility of 65%."],
    ["Ananya Iyer", "2008-05-09", "female", 86.7, "CBSE", "BTECE", "waitlisted", "Waitlisted: intake currently full."],
    ["Karthik Nair", "2008-02-25", "male", 90.1, "State Board", "BTECE", "approved", null],
];

async function seedDemo({ query, withTransaction, adminId, log }) {
    const courses = Object.fromEntries((await query("SELECT id, code FROM courses")).rows.map((c) => [c.code, c.id]));
    for (const code of ["BTCSE", "BTECE"]) {
        if (!courses[code]) continue;
        await query(
            `INSERT INTO admission_settings (course_id, is_open, intake_capacity, last_date, notes, updated_by)
             VALUES ($1, TRUE, 60, CURRENT_DATE + 60, 'Admissions 2027 batch', $2) ON CONFLICT (course_id) DO NOTHING`,
            [courses[code], adminId || null]
        );
    }
    if ((await query("SELECT 1 FROM admission_applications LIMIT 1")).rowCount) {
        log("applications already present");
        return;
    }
    const officer = (await query("SELECT id FROM users WHERE email = 'admissions@college.edu'")).rows[0]?.id || adminId || null;
    await withTransaction(async (db) => {
        for (const [i, [name, dob, gender, marks, board, course, status, remarks]] of APPS.entries()) {
            if (!courses[course]) continue;
            const no = await nextApplicationNo(db);
            const slug = name.toLowerCase().replace(/[^a-z]+/g, ".");
            const { rows } = await db.query(
                `INSERT INTO admission_applications (application_no, course_id, full_name, date_of_birth, gender, email, phone, address,
                        guardian_name, guardian_relation, guardian_phone, guardian_email, previous_school, previous_board, marks_percent,
                        declaration_accepted, status, remarks, docs_verified, reviewed_by, reviewed_at, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Father',$10,$11,$12,$13,$14,TRUE,$15,$16,$17,$18,
                         CASE WHEN $15 <> 'submitted' THEN NOW() END, NOW() - ($19 || ' days')::interval) RETURNING id`,
                [no, courses[course], name, dob, gender, `${slug}@example.com`, `98765432${String(i).padStart(2, "0")}`,
                 `${10 + i}, MG Road, Hyderabad`, `Mr. ${name.split(" ")[1]}`, `98490000${String(i).padStart(2, "0")}`,
                 `parent.${slug}@example.com`, `${["Delhi Public School", "Narayana Junior College", "Sri Chaitanya College"][i % 3]}`,
                 board, marks, status, remarks,
                 JSON.stringify(status === "approved" ? { photo: true, marksheet: true, dob_proof: true, id_proof: true } : {}),
                 status === "submitted" ? null : officer, 10 - i]
            );
            await db.query("INSERT INTO admission_status_history (application_id, from_status, to_status, changed_by) VALUES ($1, NULL, 'submitted', NULL)", [rows[0].id]);
            if (status !== "submitted") {
                await db.query(
                    "INSERT INTO admission_status_history (application_id, from_status, to_status, remarks, changed_by) VALUES ($1, 'submitted', $2, $3, $4)",
                    [rows[0].id, status, remarks, officer]
                );
            }
        }
    });
    log(`${APPS.length} applications; intake open for BTCSE and BTECE`);
}

module.exports = { seedDemo };
