// Demo data for Fee & Finance: fee heads, BTCSE/BTECE semester-3 structures, invoices for every demo student,
// a mix of paid / partial / overdue / pending-verification, one scholarship, and the accountant account.
const bcrypt = require("bcryptjs");
const F = require("./finance.service");

const STRUCTURE_NAME = "Semester 3 Fees";
const HEADS = [
    ["TUITION", "Tuition fee", "tuition"],
    ["EXAM", "Examination fee", "exam"],
    ["LIBRARY", "Library fee", "library"],
    ["LAB", "Laboratory fee", "lab"],
    ["TRANSPORT", "Transport fee", "transport"],
    ["HOSTEL", "Hostel fee", "hostel"],
    ["MISC", "Miscellaneous / development fee", "misc"],
];

const shift = (days) => new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400000).toISOString().slice(0, 10);

async function ensureUser(query, email, fullName, role) {
    let u = (await query("SELECT id FROM users WHERE LOWER(email) = LOWER($1)", [email])).rows[0];
    if (!u) {
        u = (await query("INSERT INTO users (email, password_hash, full_name, email_verified) VALUES ($1, $2, $3, TRUE) RETURNING id", [email, await bcrypt.hash("Password@123", 10), fullName])).rows[0];
    }
    await query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2 ON CONFLICT DO NOTHING", [u.id, role]);
    return u.id;
}

async function seedDemo({ query, withTransaction, adminId, log }) {
    const accountantId = await ensureUser(query, "accounts@college.edu", "Lakshmi Narayan (Accounts)", "accountant");
    if ((await query("SELECT 1 FROM fee_structures WHERE name = $1", [STRUCTURE_NAME])).rowCount) {
        log("already present");
        return;
    }
    const year = (await query("SELECT id, name FROM academic_years WHERE is_current ORDER BY id LIMIT 1")).rows[0];
    const courses = (await query("SELECT id, code FROM courses WHERE code IN ('BTCSE','BTECE')")).rows;
    if (!year || !courses.length) {
        log("no academic data; skipped");
        return;
    }
    for (const [code, name, category] of HEADS) {
        await query("INSERT INTO fee_heads (code, name, category) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING", [code, name, category]);
    }
    const head = Object.fromEntries((await query("SELECT code, id FROM fee_heads")).rows.map((r) => [r.code, r.id]));
    const req = { user: { id: accountantId || adminId } };

    await withTransaction(async (db) => {
        for (const c of courses) {
            const items = [
                [head.TUITION, 5500000],
                [head.EXAM, 250000],
                [head.LIBRARY, 150000],
                [head.LAB, c.code === "BTECE" ? 450000 : 400000],
                [head.MISC, 100000],
            ];
            const st = (
                await db.query(
                    `INSERT INTO fee_structures (name, course_id, academic_year_id, semester, late_fee_per_day_paise, late_fee_cap_paise, created_by)
                     VALUES ($1, $2, $3, 3, 5000, 100000, $4) RETURNING id`,
                    [STRUCTURE_NAME, c.id, year.id, req.user.id]
                )
            ).rows[0];
            for (const [h, amt] of items) await db.query("INSERT INTO fee_structure_items (structure_id, fee_head_id, amount_paise) VALUES ($1,$2,$3)", [st.id, h, amt]);
            // CSE fees fell due a few days ago (so some are overdue); ECE is due in three weeks.
            const r = await F.generateInvoices(db, req, {
                structureId: st.id,
                issueDate: shift(-35),
                dueDate: c.code === "BTCSE" ? shift(-3) : shift(21),
                title: `${c.code} Semester 3 fees ${year.name}`,
            });
            log(`${c.code}: ${r.createdCount} invoices`);
        }
    });

    // Payments: map student email -> plan.
    const inv = async (email) =>
        (await query(
            `SELECT i.id, i.gross_paise FROM student_fee_invoices i JOIN students s ON s.id = i.student_id JOIN users u ON u.id = s.user_id
              WHERE LOWER(u.email) = $1 AND i.status <> 'cancelled' ORDER BY i.id LIMIT 1`,
            [email]
        )).rows[0];
    const plan = [
        ["student1@college.edu", "full", "upi", "UPI-DEMO-480001"],
        ["student2@college.edu", 3000000, "cash", null],
        ["student3@college.edu", 2000000, "bank_transfer", "NEFT-DEMO-77810"],
        ["student4@college.edu", "full", "cash", null],
        ["student6@college.edu", 1000000, "cheque", "CHQ-004512"],
        ["student21@college.edu", "full", "bank_transfer", "NEFT-DEMO-77822"],
        ["student22@college.edu", "full", "upi", "UPI-DEMO-480022"],
        ["student23@college.edu", 3200000, "upi", "UPI-DEMO-480023"],
    ];
    let count = 0;
    for (const [email, amount, mode, reference] of plan) {
        const i = await inv(email);
        if (!i) continue;
        await withTransaction((db) =>
            F.recordPayment(db, req, i.id, { amountPaise: amount === "full" ? Number(i.gross_paise) : amount, mode, reference: reference || undefined, paidOn: shift(-10), note: "Demo payment" })
        );
        count++;
    }
    // A scholarship for student5 and a pending UPI reference from student7 awaiting verification.
    const s5 = await inv("student5@college.edu");
    if (s5) {
        await withTransaction((db) => F.addConcession(db, req, s5.id, { kind: "scholarship", basis: "percent", percent: 25, reason: "Merit scholarship (top 5% in semester 2)" }));
    }
    const s7 = await inv("student7@college.edu");
    const s7user = (await query("SELECT id FROM users WHERE email = 'student7@college.edu'")).rows[0];
    if (s7 && s7user) {
        await withTransaction((db) => F.submitPayment(db, { user: { id: s7user.id } }, s7.id, { amountPaise: 2500000, mode: "upi", reference: "UPI-DEMO-480007", paidOn: shift(-1), note: "Paid via PhonePe" }));
    }
    log(`${count} payments recorded, 1 scholarship, 1 pending verification`);
}

module.exports = { seedDemo };
