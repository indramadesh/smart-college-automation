// "Your work": the pending tasks and today's numbers for each person's actual duties.
// Every item is gated by a permission AND its module being enabled, so it follows role + per-user overrides.
const { query } = require("../../db");
const { enabledModules } = require("../../core/moduleRegistry");

const TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date";
const IS_TODAY = (col) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date = ${TODAY}`;
const rupees = (p) => `₹${(Number(p || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const one = async (sql, params = []) => (await query(sql, params)).rows[0];

/**
 * Each task: { when(perm check), module, build(req) -> item | item[] | null }
 * item: { key, title, value, hint?, link, icon, tone?: 'warning'|'danger'|'success' }
 */
const TASKS = [
    // ---------- Finance ----------
    {
        module: "finance",
        perms: ["finance.collect"],
        build: async () => {
            const p = await one("SELECT COUNT(*) AS n FROM fee_payments WHERE status = 'pending'");
            const t = await one(`SELECT COALESCE(SUM(amount_paise), 0) AS s, COUNT(*) AS n FROM fee_payments WHERE status = 'verified' AND ${IS_TODAY("verified_at")}`);
            return [
                { key: "fin-pending", title: "Payments to verify", value: p.n, hint: "UPI / bank references submitted by students", link: "/fees", icon: "receipt", tone: p.n ? "warning" : "success" },
                { key: "fin-today", title: "Collected today", value: rupees(t.s), hint: `${t.n} payment(s)`, link: "/fees", icon: "rupee" },
            ];
        },
    },
    {
        module: "finance",
        perms: ["finance.manage", "finance.read_all"],
        build: async () => {
            const o = await one(
                `SELECT COUNT(*) AS n, COALESCE(SUM(gross_paise - concession_paise + late_fee_paise - paid_paise), 0) AS due
                   FROM student_fee_invoices WHERE status IN ('unpaid','partial') AND due_date < ${TODAY}`
            );
            return { key: "fin-overdue", title: "Overdue invoices", value: o.n, hint: `${rupees(o.due)} outstanding`, link: "/fees", icon: "alert", tone: o.n ? "danger" : "success" };
        },
    },
    // ---------- Wallet ----------
    {
        module: "wallet",
        perms: ["wallet.topup"],
        build: async () => {
            const t = await one(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS s FROM wallet_transactions WHERE type = 'topup' AND ${IS_TODAY("created_at")}`);
            return { key: "wal-topups", title: "Wallet top-ups today", value: t.n, hint: rupees(t.s), link: "/wallet/admin", icon: "wallet" };
        },
    },
    {
        module: "wallet",
        perms: ["wallet.pos"],
        build: async (req) => {
            const s = await one(
                `SELECT COUNT(*) AS n, COALESCE(SUM(-t.amount_paise), 0) AS s
                   FROM wallet_transactions t JOIN merchant_operators mo ON mo.merchant_id = t.merchant_id AND mo.user_id = $1
                  WHERE t.type = 'purchase' AND ${IS_TODAY("t.created_at")}`,
                [req.user.id]
            );
            return { key: "pos-today", title: "Sales today", value: rupees(s.s), hint: `${s.n} sale(s)`, link: "/wallet/pos", icon: "store", tone: "success" };
        },
    },
    // ---------- Library ----------
    {
        module: "library",
        perms: ["library.manage"],
        build: async () => {
            const o = await one(`SELECT COUNT(*) AS n FROM library_loans WHERE returned_at IS NULL AND due_date < ${TODAY}`);
            const i = await one(`SELECT COUNT(*) AS n FROM library_loans WHERE ${IS_TODAY("issued_at")}`);
            const r = await one("SELECT COUNT(*) AS n FROM library_reservations WHERE status = 'ready'");
            return [
                { key: "lib-desk", title: "Issued today", value: i.n, hint: "Open the desk to issue or return", link: "/library/desk", icon: "book" },
                { key: "lib-overdue", title: "Overdue books", value: o.n, link: "/library/manage", icon: "clock", tone: o.n ? "danger" : "success" },
                { key: "lib-holds", title: "Holds ready to collect", value: r.n, link: "/library/manage", icon: "inbox" },
            ];
        },
    },
    // ---------- Examinations ----------
    {
        module: "examinations",
        perms: ["exam.manage"],
        build: async () => {
            const u = await one(`SELECT COUNT(*) AS n FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE e.status = 'scheduled' AND p.exam_date BETWEEN ${TODAY} AND ${TODAY} + 7`);
            const d = await one("SELECT COUNT(*) AS n FROM exams WHERE status = 'draft'");
            const r = await one(`SELECT COUNT(*) AS n FROM exams e WHERE e.status = 'scheduled' AND NOT EXISTS (SELECT 1 FROM exam_papers p WHERE p.exam_id = e.id AND p.exam_date >= ${TODAY})`);
            return [
                { key: "exam-week", title: "Papers this week", value: u.n, link: "/examinations", icon: "exam" },
                { key: "exam-draft", title: "Draft exams to schedule", value: d.n, link: "/examinations", icon: "edit", tone: d.n ? "warning" : "" },
                { key: "exam-results", title: "Exams awaiting results", value: r.n, hint: "All papers written", link: "/examinations", icon: "award", tone: r.n ? "warning" : "" },
            ];
        },
    },
    {
        module: "examinations",
        perms: ["exam.marks_entry"],
        build: async (req) => {
            if (!req.scope.facultyId) return null;
            const m = await one(
                `SELECT COUNT(*) AS n FROM exam_papers p
                   JOIN exams e ON e.id = p.exam_id AND e.status = 'scheduled'
                   JOIN exam_sections es ON es.exam_id = e.id
                   JOIN subject_allocations sa ON sa.subject_id = p.subject_id AND sa.section_id = es.section_id AND sa.faculty_id = $1
                  WHERE p.exam_date <= ${TODAY}
                    AND NOT EXISTS (SELECT 1 FROM exam_mark_submissions s WHERE s.paper_id = p.id AND s.section_id = es.section_id)`,
                [req.scope.facultyId]
            );
            return { key: "exam-marks", title: "Marks to enter", value: m.n, hint: "Papers written, marks not submitted", link: "/examinations", icon: "exam", tone: m.n ? "warning" : "success" };
        },
    },
    // ---------- Certificates ----------
    {
        module: "documents",
        perms: ["documents.process"],
        build: async () => {
            const r = await one("SELECT COUNT(*) AS n FROM certificate_requests WHERE status IN ('office_review', 'approved')");
            const d = await one("SELECT COUNT(*) AS n FROM student_documents WHERE status = 'pending'");
            return [
                { key: "doc-requests", title: "Certificate requests", value: r.n, hint: "Awaiting office review or issue", link: "/documents", icon: "certificate", tone: r.n ? "warning" : "success" },
                { key: "doc-verify", title: "Documents to verify", value: d.n, link: "/documents", icon: "file", tone: d.n ? "warning" : "" },
            ];
        },
    },
    {
        module: "documents",
        perms: ["documents.approve"],
        build: async (req) => {
            const params = [];
            let where = "TRUE";
            if (!req.scope.all) {
                params.push(req.scope.departmentIds);
                where = "st.department_id = ANY($1)";
            }
            const r = await one(
                `SELECT COUNT(*) AS n FROM certificate_requests cr JOIN students st ON st.id = cr.student_id WHERE cr.status = 'hod_review' AND ${where}`,
                params
            );
            return { key: "doc-hod", title: "Certificates to approve", value: r.n, link: "/documents", icon: "certificate", tone: r.n ? "warning" : "" };
        },
    },
    // ---------- Admissions ----------
    {
        module: "admissions",
        perms: ["admissions.manage", "admissions.enroll"],
        build: async () => {
            const a = await one("SELECT COUNT(*) FILTER (WHERE status IN ('submitted','under_review')) AS review, COUNT(*) FILTER (WHERE status = 'approved') AS enroll FROM admission_applications");
            return [
                { key: "adm-review", title: "Applications to review", value: a.review, link: "/admissions", icon: "inbox", tone: a.review ? "warning" : "success" },
                { key: "adm-enroll", title: "Approved, not yet enrolled", value: a.enroll, link: "/admissions", icon: "students", tone: a.enroll ? "warning" : "" },
            ];
        },
    },
    // ---------- Leave ----------
    {
        module: "leave",
        perms: ["leave.approve"],
        build: async (req) => {
            const { pendingForMe } = require("../leave/leave.service");
            const n = (await pendingForMe(req)).length;
            return { key: "leave-approve", title: "Leave requests to approve", value: n, link: "/leave?tab=approvals", icon: "leave", tone: n ? "warning" : "success" };
        },
    },
    // ---------- ID verification ----------
    {
        module: "idcard",
        perms: ["idcard.verify"],
        build: async (req) => {
            const v = await one(
                `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE result <> 'valid') AS bad FROM id_verifications WHERE verified_by = $1 AND ${IS_TODAY("created_at")}`,
                [req.user.id]
            );
            return { key: "id-verify", title: "IDs verified today", value: v.n, hint: v.bad ? `${v.bad} rejected` : "Open the scanner", link: "/id-card/verify", icon: "qr", tone: v.bad ? "warning" : "" };
        },
    },
    // ---------- Timetable ----------
    {
        module: "timetable",
        perms: ["timetable.manage"],
        build: async () => {
            const s = await one(
                `SELECT COUNT(*) AS n FROM sections sec JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.is_current
                  WHERE NOT EXISTS (SELECT 1 FROM timetable_publications tp WHERE tp.section_id = sec.id)`
            );
            return { key: "tt-unpublished", title: "Sections without a published timetable", value: s.n, link: "/timetable", icon: "timetable", tone: s.n ? "warning" : "success" };
        },
    },
    // ---------- Events ----------
    {
        module: "events",
        perms: ["events.manage"],
        build: async (req) => {
            const e = await one("SELECT COUNT(*) AS n FROM events WHERE coordinator_user_id = $1 AND status = 'published' AND start_at > NOW()", [req.user.id]);
            if (!e.n) return null;
            return { key: "ev-mine", title: "Upcoming events you coordinate", value: e.n, link: "/events", icon: "award" };
        },
    },
    // ---------- Lab staff ----------
    {
        module: "staff",
        perms: ["staff.self"],
        build: async (req) => {
            if (!req.user.roles.includes("lab_staff")) return null;
            const dow = `EXTRACT(ISODOW FROM ${TODAY})`;
            const l = await one(
                `SELECT COUNT(*) AS n FROM timetable_slots ts
                   JOIN staff_lab_assignments la ON la.classroom_id = ts.classroom_id
                   JOIN staff_members sm ON sm.id = la.staff_id AND sm.user_id = $1
                  WHERE ts.day_of_week = ${dow}`,
                [req.user.id]
            );
            return { key: "lab-today", title: "Lab sessions today", value: l.n, hint: "In your assigned labs", link: "/staff/my-labs", icon: "building" };
        },
    },
];

async function buildWork(req) {
    const enabled = await enabledModules();
    const items = [];
    for (const t of TASKS) {
        if (!enabled.has(t.module) || !t.perms.some((p) => req.user.permissions.has(p))) continue;
        try {
            const out = await t.build(req);
            if (out) items.push(...[].concat(out));
        } catch (err) {
            // One module's problem must not break the dashboard.
            console.error(`dashboard work (${t.module}):`, err.message);
        }
    }
    return items;
}

module.exports = { buildWork };
