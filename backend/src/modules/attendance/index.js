const express = require("express");
const rateLimit = require("express-rate-limit");
const QRCode = require("qrcode");
const { query } = require("../../db");
const { validate, z, id, idParam, dateStr } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { toCsv } = require("../../core/csv");
const { notFound } = require("../../core/errors");
const service = require("./attendance.service");
const reports = require("./attendance.reports");

const router = express.Router();
router.use(withScope);

const markLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    keyGenerator: (req) => `u${req.user.id}`,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Wait a minute." } },
});

/* ---------- Faculty: sessions ---------- */

router.post(
    "/sessions",
    requirePermission("attendance.session_manage"),
    validate({
        body: z.object({
            allocationId: id,
            durationMinutes: z.coerce.number().int().min(1).max(180).optional(),
            requireFace: z.boolean().optional(),
            topic: z.string().trim().max(200).optional(),
        }),
    }),
    async (req, res) => created(res, await service.createSession(req, req.body))
);

router.get("/sessions", requirePermission("attendance.session_manage", "attendance.read_all"), async (req, res) => {
    const pg = paginate(req.query);
    const { rows, total } = await service.listSessions(req, {
        status: req.query.status,
        sectionId: req.query.sectionId ? Number(req.query.sectionId) : null,
        subjectId: req.query.subjectId ? Number(req.query.subjectId) : null,
        ...pg,
    });
    ok(res, rows, pageMeta(pg, total));
});

router.get("/sessions/:id", requirePermission("attendance.session_manage", "attendance.read_all"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.sessionRoster(req, req.params.id))
);

router.get("/sessions/:id/qr", requirePermission("attendance.session_manage"), validate({ params: idParam }), async (req, res) => {
    const data = await service.currentQr(req, req.params.id);
    const image = await QRCode.toDataURL(data.token, { width: 420, margin: 1, errorCorrectionLevel: "M" });
    res.setHeader("Cache-Control", "no-store");
    ok(res, { ...data, image });
});

router.post("/sessions/:id/close", requirePermission("attendance.session_manage"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.closeSession(req, req.params.id))
);

router.post(
    "/sessions/:id/discard",
    requirePermission("attendance.session_manage"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(3, "Give a short reason").max(300) }) }),
    async (req, res) => ok(res, await service.discardSession(req, req.params.id, req.body.reason))
);

router.post(
    "/sessions/:id/mark",
    requirePermission("attendance.session_manage"),
    validate({
        params: idParam,
        body: z.object({ studentId: id, status: z.enum(["present", "absent", "late", "excused"]), reason: z.string().max(300).optional() }),
    }),
    async (req, res) => ok(res, await service.manualMark(req, req.params.id, req.body))
);

router.patch(
    "/records/:id",
    requirePermission("attendance.correct"),
    validate({
        params: idParam,
        body: z.object({ status: z.enum(["present", "absent", "late", "excused"]), reason: z.string().trim().min(3).max(300) }),
    }),
    async (req, res) => ok(res, await service.correctRecord(req, req.params.id, req.body))
);

/* ---------- Student: mark attendance ---------- */

router.get("/active", requirePermission("attendance.mark"), async (req, res) => {
    if (!req.scope.studentId) return ok(res, []);
    const { rows } = await query(
        `SELECT ses.id, ses.expires_at, ses.require_face, sub.code AS subject_code, sub.name AS subject_name, u.full_name AS faculty_name,
                EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.session_id = ses.id AND ar.student_id = st.id) AS marked
           FROM students st
           JOIN attendance_sessions ses ON ses.section_id = st.section_id AND ses.status = 'active' AND ses.expires_at > NOW()
           JOIN subjects sub ON sub.id = ses.subject_id
           JOIN faculty f ON f.id = ses.faculty_id JOIN users u ON u.id = f.user_id
          WHERE st.id = $1`,
        [req.scope.studentId]
    );
    ok(res, rows);
});

router.post(
    "/scan",
    requirePermission("attendance.mark"),
    markLimiter,
    validate({ body: z.object({ qr: z.string().min(5).max(300) }) }),
    async (req, res) => ok(res, await service.scan(req, req.body.qr))
);

router.post(
    "/verify-face",
    requirePermission("attendance.mark"),
    markLimiter,
    validate({ body: z.object({ scanTicket: z.string().min(10), descriptor: z.array(z.number()).length(128) }) }),
    async (req, res) => ok(res, await service.verifyFace(req, req.body))
);

/* ---------- Face enrollment ---------- */

router.get("/face", requirePermission("attendance.face_register"), async (req, res) => ok(res, await service.faceStatus(req)));

router.post(
    "/face",
    requirePermission("attendance.face_register"),
    markLimiter,
    validate({ body: z.object({ consent: z.literal(true), descriptors: z.array(z.array(z.number()).length(128)).min(3).max(10) }) }),
    async (req, res) => created(res, await service.registerFace(req, req.body))
);

router.delete("/face", requirePermission("attendance.face_register"), async (req, res) => ok(res, await service.deleteOwnFace(req)));

router.post("/face/:id/reset", requirePermission("attendance.face_admin"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.adminResetFace(req, req.params.id))
);

/* ---------- Reports ---------- */

// Self-service (student or parent). ?studentId= lets a parent choose a child.
router.get("/me/summary", requirePermission("attendance.read_own"), async (req, res) => {
    const studentId = reports.resolveSelfStudent(req, req.query.studentId ? Number(req.query.studentId) : null);
    if (!studentId) throw notFound("Linked student");
    ok(res, await reports.studentSummary(req, studentId));
});

router.get("/me/history", requirePermission("attendance.read_own"), async (req, res) => {
    const studentId = reports.resolveSelfStudent(req, req.query.studentId ? Number(req.query.studentId) : null);
    if (!studentId) throw notFound("Linked student");
    ok(res, await reports.studentHistory(req, studentId, { subjectId: req.query.subjectId ? Number(req.query.subjectId) : null }));
});

router.get("/students/:id/summary", requirePermission("attendance.read_all"), validate({ params: idParam }), async (req, res) =>
    ok(res, await reports.studentSummary(req, req.params.id))
);

router.get("/students/:id/history", requirePermission("attendance.read_all"), validate({ params: idParam }), async (req, res) =>
    ok(res, await reports.studentHistory(req, req.params.id))
);

const reportQuery = z.object({
    sectionId: id.optional(),
    subjectId: id.optional(),
    departmentId: id.optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
    threshold: z.coerce.number().min(0).max(100).optional(),
    format: z.enum(["json", "csv"]).optional(),
});

router.get("/reports/section", requirePermission("attendance.read_all"), validate({ query: reportQuery }), async (req, res) => {
    const q = req.validQuery;
    const data = await reports.sectionReport(req, q);
    if (q.format === "csv") {
        const cols = [
            { key: "student_code", label: "Student ID" },
            { key: "full_name", label: "Name" },
            ...data.subjects.map((s) => ({ key: `sub_${s}`, label: `${s} %` })),
            { key: "attended", label: "Attended" },
            { key: "total", label: "Total" },
            { key: "percent", label: "Overall %" },
        ];
        const rows = data.students.map((st) => ({
            ...st,
            ...Object.fromEntries(data.subjects.map((s) => [`sub_${s}`, st.subjects[s]?.percent ?? ""])),
        }));
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", `attachment; filename="attendance-section-${q.sectionId}.csv"`);
        return res.send(toCsv(rows, cols));
    }
    ok(res, data);
});

router.get("/reports/shortage", requirePermission("attendance.read_all"), validate({ query: reportQuery }), async (req, res) => {
    const q = req.validQuery;
    const data = await reports.shortageReport(req, q);
    if (q.format === "csv") {
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", 'attachment; filename="attendance-shortage.csv"');
        return res.send(
            toCsv(data.students, [
                { key: "student_code", label: "Student ID" },
                { key: "full_name", label: "Name" },
                { key: "department_code", label: "Department" },
                { key: "section_label", label: "Section" },
                { key: "attended", label: "Attended" },
                { key: "total", label: "Total" },
                { key: "percent", label: "%" },
            ])
        );
    }
    ok(res, data);
});

module.exports = {
    key: "attendance",
    name: "Smart Attendance",
    description: "Rotating QR + face verification attendance, reports and alerts",
    isCore: false,
    sortOrder: 40,
    basePath: "/attendance",
    router,
    permissions: [
        { key: "attendance.session_manage", description: "Start/close sessions, show QR, mark manually (own classes)" },
        { key: "attendance.mark", description: "Mark own attendance by QR + face" },
        { key: "attendance.face_register", description: "Register / delete own face data" },
        { key: "attendance.face_admin", description: "Reset students' face registrations" },
        { key: "attendance.read_own", description: "View own (or child's) attendance" },
        { key: "attendance.read_all", description: "View attendance reports within scope" },
        { key: "attendance.correct", description: "Correct attendance records (audited)" },
    ],
    service,
};
