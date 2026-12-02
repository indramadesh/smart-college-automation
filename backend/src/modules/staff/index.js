// Staff directory (non-teaching staff) + Digital ID card (separate module key "idcard").
const express = require("express");
const QRCode = require("qrcode");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta, clientIp } = require("../../core/http");
const { requirePermission } = require("../../middleware/authorize");
const { toCsv } = require("../../core/csv");
const { notFound, forbidden } = require("../../core/errors");
const { issuePass, verifyPass } = require("../../core/pass");
const service = require("./staff.service");
const idcard = require("./idcard.service");

/* =========================== Staff directory =========================== */
const router = express.Router();

const optStr = (max = 200) => z.string().trim().max(max).optional().or(z.literal("").transform(() => undefined));
const optDate = dateStr.optional().or(z.literal("").transform(() => undefined));
const bloodGroup = z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]);

const createSchema = z.object({
    fullName: nonEmpty.max(120),
    email: z.string().trim().email().max(200),
    phone: optStr(20),
    password: z.string().min(8).max(128).optional(),
    staffType: z.enum(service.STAFF_TYPES),
    departmentId: id.nullable().optional(),
    designation: optStr(120),
    joiningDate: optDate,
    bloodGroup: bloodGroup.optional().or(z.literal("").transform(() => undefined)),
    emergencyContactName: optStr(120),
    emergencyContactPhone: optStr(20),
    linkExisting: z.boolean().optional(),
});

const updateSchema = z
    .object({
        fullName: nonEmpty.max(120),
        phone: z.string().trim().max(20),
        staffType: z.enum(service.STAFF_TYPES),
        departmentId: id.nullable(),
        designation: z.string().trim().max(120),
        joiningDate: dateStr.or(z.literal("")),
        bloodGroup: bloodGroup.or(z.literal("")),
        emergencyContactName: z.string().trim().max(120),
        emergencyContactPhone: z.string().trim().max(20),
        status: z.enum(["active", "inactive", "on_leave"]),
    })
    .partial();

const listQuery = z.object({
    search: z.string().max(100).optional(),
    staffType: z.enum(service.STAFF_TYPES).optional().or(z.literal("").transform(() => undefined)),
    status: z.enum(["active", "inactive", "on_leave"]).optional().or(z.literal("").transform(() => undefined)),
    departmentId: id.optional().or(z.literal("").transform(() => undefined)),
    page: z.string().optional(),
    pageSize: z.string().optional(),
    format: z.enum(["json", "csv"]).optional(),
});

router.get("/types", requirePermission("staff.read", "staff.manage"), (req, res) =>
    ok(res, service.STAFF_TYPES.map((t) => ({ value: t, role: service.ROLE_FOR_TYPE[t] })))
);

router.get("/", requirePermission("staff.read", "staff.manage"), validate({ query: listQuery }), async (req, res) => {
    const q = req.validQuery;
    if (q.format === "csv") {
        const { rows } = await service.list({ ...q, limit: 100000, offset: 0 });
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", 'attachment; filename="staff.csv"');
        return res.send(
            toCsv(
                rows.map((r) => ({ ...r, labs: r.labs.map((l) => l.name).join(" ") })),
                [
                    { key: "employee_code", label: "Employee code" },
                    { key: "full_name", label: "Name" },
                    { key: "email", label: "Email" },
                    { key: "phone", label: "Phone" },
                    { key: "staff_type", label: "Type" },
                    { key: "designation", label: "Designation" },
                    { key: "department_code", label: "Department" },
                    { key: "joining_date", label: "Joining date" },
                    { key: "status", label: "Status" },
                    { key: "labs", label: "Labs" },
                ]
            )
        );
    }
    const pg = paginate(req.query);
    const { rows, total } = await service.list({ ...q, ...pg });
    ok(res, rows, pageMeta(pg, total));
});

/** My staff profile (+ assigned labs and their timetable for lab staff). */
router.get("/me", requirePermission("staff.self", "staff.read", "staff.manage"), async (req, res) => {
    const me = await service.getByUser(req.user.id);
    if (!me) throw notFound("Staff profile");
    const timetable = await service.labTimetable(me.labs.map((l) => l.id));
    ok(res, { ...me, labTimetable: timetable });
});

router.get("/:id", requirePermission("staff.read", "staff.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.get(req.params.id))
);

router.get("/:id/lab-timetable", requirePermission("staff.read", "staff.manage"), validate({ params: idParam }), async (req, res) => {
    const s = await service.get(req.params.id);
    ok(res, await service.labTimetable(s.labs.map((l) => l.id)));
});

router.post("/", requirePermission("staff.manage"), validate({ body: createSchema }), async (req, res) => {
    const result = await withTransaction((db) => service.create(req, req.body, db));
    created(res, result);
});

router.patch("/:id", requirePermission("staff.manage"), validate({ params: idParam, body: updateSchema }), async (req, res) =>
    ok(res, await service.update(req, req.params.id, req.body))
);

// Deactivate (soft): keeps history, disables the login.
router.delete("/:id", requirePermission("staff.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.update(req, req.params.id, { status: "inactive" }))
);

router.put(
    "/:id/labs",
    requirePermission("staff.manage"),
    validate({ params: idParam, body: z.object({ classroomIds: z.array(id).max(50) }) }),
    async (req, res) => ok(res, await service.setLabs(req, req.params.id, req.body.classroomIds))
);

/* =========================== Digital ID card =========================== */
const idRouter = express.Router();
const PASS_TTL_SECONDS = 90; // client refreshes every ~60 s

idRouter.get("/me", requirePermission("idcard.view"), async (req, res) => {
    const card = await idcard.requireCard(req.user.id);
    ok(res, card);
});

idRouter.get("/me/pass", requirePermission("idcard.view"), async (req, res) => {
    const pass = issuePass(req.user.id, PASS_TTL_SECONDS);
    const image = await QRCode.toDataURL(pass.token, { width: 320, margin: 1, errorCorrectionLevel: "M" });
    ok(res, { ...pass, image, refreshSeconds: 60 });
});

/** Admin view of anyone's card (for printing). */
idRouter.get("/users/:id", requirePermission("idcard.verify", "staff.manage", "users.manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await idcard.requireCard(req.params.id))
);

idRouter.post(
    "/verify",
    requirePermission("idcard.verify"),
    validate({ body: z.object({ token: z.string().trim().min(1).max(300), location: optStr(80) }) }),
    async (req, res) => {
        const userId = verifyPass(req.body.token);
        const base = { verifiedBy: req.user.id, location: req.body.location, ip: clientIp(req) };
        if (!userId) {
            const log = await idcard.logVerification({ ...base, result: "invalid", reason: "Forged, malformed or expired pass" });
            return ok(res, { valid: false, reason: "Invalid or expired pass. Ask the holder to refresh their ID card.", logId: log.id });
        }
        const card = await idcard.cardFor(userId);
        if (!card) {
            const log = await idcard.logVerification({ ...base, result: "invalid", reason: "Unknown user" });
            return ok(res, { valid: false, reason: "Unknown card holder", logId: log.id });
        }
        const leave = await idcard.onLeaveToday(userId);
        const result = card.isActive ? "valid" : "inactive";
        const log = await idcard.logVerification({ ...base, subjectUserId: userId, result, reason: card.isActive ? null : "Account or record inactive" });
        ok(res, {
            valid: card.isActive,
            reason: card.isActive ? null : "This ID belongs to an inactive account",
            holder: {
                userId: card.userId,
                fullName: card.fullName,
                initials: card.initials,
                roleLabel: card.roleLabel,
                kind: card.kind,
                idCode: card.idCode,
                department: card.department,
                section: card.section,
                designation: card.designation,
                validUntil: card.validUntil,
                isActive: card.isActive,
            },
            onLeaveToday: !!leave,
            leave,
            logId: log.id,
        });
    }
);

/**
 * Staff "scan & check": identify a person from their ID pass (or a typed ID code) and show the details the
 * caller is allowed to see. Each extra section is gated by the caller's own permissions and data scope.
 */
idRouter.post(
    "/lookup",
    requirePermission("idcard.lookup"),
    validate({ body: z.object({ token: z.string().trim().max(300).optional(), code: z.string().trim().max(40).optional() }).refine((b) => b.token || b.code, { message: "Scan a pass or enter an ID" }) }),
    async (req, res) => {
        const { resolveScope, canAccessStudent } = require("../../core/rbac");
        const { isModuleEnabled } = require("../../core/moduleRegistry");
        const has = (p) => req.user.permissions.has(p);
        const base = { verifiedBy: req.user.id, location: "lookup", ip: clientIp(req) };

        let userId = null;
        if (req.body.token) {
            userId = verifyPass(req.body.token);
            if (!userId) {
                await idcard.logVerification({ ...base, result: "invalid", reason: "Forged, malformed or expired pass" });
                return ok(res, { found: false, reason: "Invalid or expired pass. Ask them to refresh their ID card." });
            }
        } else {
            // Typing an ID (instead of scanning the holder's own pass) needs records or gate-verification access,
            // so IDs cannot be enumerated by anyone with lookup rights.
            if (!has("students.read") && !has("students.manage") && !has("idcard.verify")) {
                throw forbidden("Scan the person's ID card QR — typing an ID needs student-records access");
            }
            const code = req.body.code.toUpperCase();
            const { rows } = await query(
                `SELECT user_id FROM students WHERE UPPER(student_code) = $1 OR UPPER(admission_no) = $1
                 UNION ALL SELECT user_id FROM faculty WHERE UPPER(faculty_code) = $1
                 UNION ALL SELECT user_id FROM staff_members WHERE UPPER(employee_code) = $1
                 LIMIT 1`,
                [code]
            );
            userId = rows[0]?.user_id || null;
            if (!userId) return ok(res, { found: false, reason: `No one found with ID ${req.body.code}` });
        }

        const card = await idcard.cardFor(userId);
        if (!card) return ok(res, { found: false, reason: "Unknown card holder" });
        const leave = await idcard.onLeaveToday(userId);
        await idcard.logVerification({ ...base, subjectUserId: userId, result: card.isActive ? "valid" : "inactive", reason: req.body.code ? "looked up by ID" : null });

        const out = {
            found: true,
            active: card.isActive,
            holder: {
                userId: card.userId, fullName: card.fullName, initials: card.initials, roleLabel: card.roleLabel, kind: card.kind,
                idCode: card.idCode, department: card.department, section: card.section, designation: card.designation, validUntil: card.validUntil,
            },
            onLeaveToday: !!leave,
            leave: null, // details (type, reason) only for staff who may see this person's records — set below
            sections: {},
        };

        // Student details — only for staff who may see this student (scope: department / own classes / all).
        const st = (await query(
            `SELECT st.id, st.student_code, st.admission_no, st.status, st.guardian_name, st.guardian_phone, st.guardian_relation, u.email, u.phone
               FROM students st JOIN users u ON u.id = st.user_id WHERE st.user_id = $1`,
            [userId]
        )).rows[0];
        if (st) {
            out.holder.studentId = st.id;
            const scope = await resolveScope(req.user);
            const canSee = (has("students.read") || has("students.manage")) && (await canAccessStudent(scope, st.id));
            if (canSee) {
                out.leave = leave;
                out.sections.student = {
                    admissionNo: st.admission_no, status: st.status, email: st.email, phone: st.phone,
                    guardian: [st.guardian_name, st.guardian_relation].filter(Boolean).join(" · ") || null, guardianPhone: st.guardian_phone,
                };
                if (await isModuleEnabled("attendance")) {
                    const a = (await query(
                        `SELECT COUNT(*) FILTER (WHERE status <> 'excused') AS total, COUNT(*) FILTER (WHERE status IN ('present','late')) AS attended
                           FROM attendance_records WHERE student_id = $1`,
                        [st.id]
                    )).rows[0];
                    out.sections.attendance = { total: a.total, attended: a.attended, percent: a.total ? Math.round((1000 * a.attended) / a.total) / 10 : null };
                }
            }
            if ((has("finance.read_all") || has("finance.collect")) && (await isModuleEnabled("finance"))) {
                // Same calculation as the Fees page: includes the late fee accrued up to today.
                const F = require("../finance/finance.service");
                const invs = (await query("SELECT * FROM student_fee_invoices WHERE student_id = $1 AND status IN ('unpaid','partial')", [st.id])).rows;
                const today = F.istToday();
                let due = 0;
                let overdue = 0;
                for (const inv of invs) {
                    due += Number(inv.gross_paise) - Number(inv.concession_paise) + F.lateFeeAsOf(inv, today) - Number(inv.paid_paise);
                    if (String(inv.due_date).slice(0, 10) < today) overdue++;
                }
                out.sections.fees = { duePaise: due, overdueInvoices: overdue };
            }
            if (canSee && (has("events.manage") || has("events.reports"))) {
                if (await isModuleEnabled("events")) {
                    const c = (await query("SELECT COALESCE(SUM(credits), 0) AS credits FROM credit_ledger WHERE student_id = $1", [st.id]).catch(() => ({ rows: [{ credits: null }] }))).rows[0];
                    out.sections.credits = { total: c.credits };
                }
            }
        }
        if (has("library.manage") && (await isModuleEnabled("library"))) {
            const l = (await query(
                `SELECT (SELECT COUNT(*) FROM library_loans WHERE user_id = $1 AND returned_at IS NULL) AS out,
                        (SELECT COUNT(*) FROM library_loans WHERE user_id = $1 AND returned_at IS NULL AND due_date < CURRENT_DATE) AS overdue,
                        (SELECT COALESCE(SUM(amount_paise), 0) FROM library_fines WHERE user_id = $1 AND status = 'unpaid') AS fines`,
                [userId]
            )).rows[0];
            out.sections.library = { booksOut: l.out, overdue: l.overdue, unpaidFinesPaise: l.fines };
        }
        ok(res, out);
    }
);

idRouter.get(
    "/verifications",
    requirePermission("idcard.verify"),
    validate({ query: z.object({ page: z.string().optional(), pageSize: z.string().optional(), result: z.enum(["valid", "invalid", "inactive"]).optional() }) }),
    async (req, res) => {
        const pg = paginate(req.query);
        const params = [req.validQuery.result || null];
        const total = (await query("SELECT COUNT(*) AS n FROM id_verifications WHERE ($1::text IS NULL OR result = $1)", params)).rows[0].n;
        const { rows } = await query(
            `SELECT v.id, v.result, v.reason, v.location, v.created_at, v.subject_user_id,
                    su.full_name AS subject_name, vb.full_name AS verified_by_name
               FROM id_verifications v
               LEFT JOIN users su ON su.id = v.subject_user_id
               JOIN users vb ON vb.id = v.verified_by
              WHERE ($1::text IS NULL OR v.result = $1)
              ORDER BY v.created_at DESC LIMIT $2 OFFSET $3`,
            [...params, pg.limit, pg.offset]
        );
        ok(res, rows, pageMeta(pg, total));
    }
);

module.exports = [
    {
        key: "staff",
        name: "Staff Directory",
        description: "Non-teaching staff profiles, roles and lab assignments",
        sortOrder: 46,
        basePath: "/staff",
        router,
        permissions: [
            { key: "staff.read", description: "View the staff directory" },
            { key: "staff.manage", description: "Create, edit and deactivate staff members; assign labs" },
            { key: "staff.self", description: "View own staff profile and assigned labs" },
        ],
    },
    {
        key: "idcard",
        name: "Digital ID Card",
        description: "Personal ID card with rotating QR pass; gate verification",
        sortOrder: 47,
        basePath: "/idcard",
        router: idRouter,
        permissions: [
            { key: "idcard.view", description: "View own digital ID card and QR pass" },
            { key: "idcard.verify", description: "Scan and verify ID passes; view the gate log" },
            { key: "idcard.lookup", description: "Scan a student or staff ID to see their details (limited to what your role may see)" },
        ],
    },
];
