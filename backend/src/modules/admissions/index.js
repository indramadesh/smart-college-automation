// Admissions: public online application + status check (public manifest), and the staff workflow.
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const env = require("../../config/env");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission } = require("../../middleware/authorize");
const { filePathFor, removeFile } = require("../../middleware/upload");
const { toCsv } = require("../../core/csv");
const { AppError, badRequest, notFound } = require("../../core/errors");
const { isModuleEnabled } = require("../../core/moduleRegistry");
const { query } = require("../../db");
const service = require("./admissions.service");

/* ============================ Public (unauthenticated) ============================ */
const publicRouter = express.Router();

const limiter = (limit, windowMs) =>
    rateLimit({
        windowMs,
        limit,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        message: { success: false, error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." } },
    });
const applyLimiter = limiter(8, 60 * 60 * 1000);       // 8 submissions / hour / IP
const statusLimiter = limiter(20, 15 * 60 * 1000);     // 20 status checks / 15 min / IP
const readLimiter = limiter(60, 60 * 1000);

// The public module stays off when admissions is disabled.
publicRouter.use(async (req, res, next) => {
    if (await isModuleEnabled("admissions")) return next();
    next(new AppError(404, "MODULE_DISABLED", "Online admissions are not available"));
});

// Stricter upload rules than the shared uploader: small images/PDFs only, 2 files, few short fields.
const PUBLIC_MAX_BYTES = 2 * 1024 * 1024;
const PUBLIC_TYPES = {
    photo: { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" },
    marksheet: { ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" },
};
const publicUpload = multer({
    storage: multer.diskStorage({
        destination: env.uploadDir,
        filename: (req, file, cb) => cb(null, `adm-${Date.now()}-${crypto.randomBytes(12).toString("hex")}${path.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: PUBLIC_MAX_BYTES, files: 2, fields: 30, fieldSize: 2000, parts: 40 },
    fileFilter: (req, file, cb) => {
        const allowed = PUBLIC_TYPES[file.fieldname];
        const ext = path.extname(file.originalname).toLowerCase();
        if (!allowed || allowed[ext] !== file.mimetype) return cb(badRequest(`File type not allowed for ${file.fieldname}: ${ext || file.mimetype}`));
        cb(null, true);
    },
}).fields([
    { name: "photo", maxCount: 1 },
    { name: "marksheet", maxCount: 1 },
]);

/** Check file content really matches its declared type (magic bytes). */
function contentMatches(file) {
    const fd = fs.openSync(file.path, "r");
    const buf = Buffer.alloc(8);
    fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);
    if (file.mimetype === "image/png") return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (file.mimetype === "image/jpeg") return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (file.mimetype === "application/pdf") return buf.subarray(0, 5).toString("latin1") === "%PDF-";
    return false;
}

const allFiles = (req) => Object.values(req.files || {}).flat();
const cleanup = (req) => allFiles(req).forEach((f) => removeFile(f.filename));

const name = z.string().trim().min(2).max(120).regex(/^[\p{L}][\p{L} .'-]*$/u, "Use letters, spaces, . ' - only");
const phone = z.string().trim().regex(/^\+?[0-9][0-9 -]{6,18}$/, "Enter a valid phone number");
const optEmail = z.string().trim().email().max(200).optional().or(z.literal("").transform(() => undefined));
const text = (min, max) => z.string().trim().min(min).max(max);

const applicationSchema = z.object({
    courseId: id,
    fullName: name,
    dateOfBirth: dateStr.refine((v) => {
        const d = new Date(`${v}T00:00:00Z`);
        if (Number.isNaN(d.getTime())) return false;
        const age = (Date.now() - d.getTime()) / (365.25 * 86400000);
        return age >= 14 && age <= 60;
    }, "Applicant must be between 14 and 60 years old"),
    gender: z.enum(["male", "female", "other"]),
    email: z.string().trim().email().max(200),
    phone,
    address: text(5, 500),
    guardianName: name,
    guardianRelation: z.string().trim().max(40).optional(),
    guardianPhone: phone,
    guardianEmail: optEmail,
    previousSchool: text(2, 200),
    previousBoard: text(2, 100),
    marksPercent: z.coerce.number().min(0).max(100).transform((v) => Math.round(v * 100) / 100),
    declaration: z.enum(["true", "on", "yes"], { message: "You must accept the declaration" }),
    website: z.string().optional(), // honeypot
});

publicRouter.get("/courses", readLimiter, async (req, res) => ok(res, await service.openCourses()));

publicRouter.post("/apply", applyLimiter, publicUpload, async (req, res) => {
    try {
        // Honeypot: humans never see this field. Pretend success, store nothing.
        if (req.body?.website) {
            cleanup(req);
            return created(res, { received: true, applicationNo: null, message: "Application received." });
        }
        const parsed = applicationSchema.safeParse(req.body || {});
        if (!parsed.success) throw badRequest("Validation failed", parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
        const photo = req.files?.photo?.[0];
        const marksheet = req.files?.marksheet?.[0];
        if (!photo || !marksheet) throw badRequest("Upload both a passport photo and the marksheet");
        for (const f of [photo, marksheet]) {
            if (!contentMatches(f)) throw badRequest(`The ${f.fieldname} file content does not match its type`);
        }
        const app = await service.submitApplication(req, parsed.data, { photo, marksheet });
        created(res, {
            received: true,
            applicationNo: app.application_no,
            status: app.status,
            message: "Application submitted. Keep your application number to check its status.",
        });
    } catch (err) {
        cleanup(req);
        throw err;
    }
});

publicRouter.post(
    "/status",
    statusLimiter,
    validate({ body: z.object({ applicationNo: z.string().trim().regex(/^APP-\d{4}-\d{5,}$/i, "Invalid application number"), email: z.string().trim().email() }) }),
    async (req, res) => {
        const s = await service.publicStatus(req.body.applicationNo, req.body.email);
        ok(res, { applicationNo: s.application_no, courseName: s.course_name, status: s.status, remarks: s.remarks, submittedAt: s.submitted_at, updatedAt: s.updated_at });
    }
);

/* ============================ Staff workflow ============================ */
const router = express.Router();
const READ = ["admissions.read", "admissions.manage", "admissions.enroll"];

router.get("/stats", requirePermission(...READ), async (req, res) => ok(res, await service.stats()));

const listQuery = z.object({
    status: z.enum(service.STATUSES).optional().or(z.literal("").transform(() => undefined)),
    courseId: id.optional().or(z.literal("").transform(() => undefined)),
    search: z.string().max(100).optional(),
    page: z.string().optional(),
    pageSize: z.string().optional(),
    format: z.enum(["json", "csv"]).optional(),
});

const APP_COLUMNS = [
    { key: "application_no", label: "Application No" },
    { key: "full_name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "course_code", label: "Course" },
    { key: "marks_percent", label: "Marks %" },
    { key: "previous_board", label: "Board" },
    { key: "status", label: "Status" },
    { key: "created_at", label: "Submitted" },
];

router.get("/applications", requirePermission(...READ), validate({ query: listQuery }), async (req, res) => {
    const q = req.validQuery;
    if (q.format === "csv") {
        const { rows } = await service.list({ ...q, limit: 100000, offset: 0 });
        res.setHeader("Content-Type", "text/csv");
        res.setHeader("Content-Disposition", 'attachment; filename="applications.csv"');
        return res.send(toCsv(rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })), APP_COLUMNS));
    }
    const pg = paginate(req.query);
    const { rows, total } = await service.list({ ...q, ...pg });
    ok(res, rows, pageMeta(pg, total));
});

router.get("/applications/:id", requirePermission(...READ), validate({ params: idParam }), async (req, res) => ok(res, await service.get(req.params.id)));

router.get(
    "/applications/:id/documents/:kind",
    requirePermission(...READ),
    validate({ params: z.object({ id, kind: z.enum(["photo", "marksheet"]) }) }),
    async (req, res) => {
        const col = req.params.kind;
        const a = (
            await query(`SELECT ${col}_path AS p, ${col}_name AS n, ${col}_mime AS m FROM admission_applications WHERE id = $1`, [req.params.id])
        ).rows[0];
        if (!a?.p) throw notFound("Document");
        const full = filePathFor(a.p);
        if (!fs.existsSync(full)) throw notFound("Document");
        res.setHeader("Content-Type", a.m || "application/octet-stream");
        res.setHeader("Content-Disposition", `${req.query.inline === "1" ? "inline" : "attachment"}; filename="${encodeURIComponent(a.n || path.basename(full))}"`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        fs.createReadStream(full).pipe(res);
    }
);

router.patch(
    "/applications/:id/status",
    requirePermission("admissions.manage"),
    validate({ params: idParam, body: z.object({ status: z.enum(service.STATUSES.filter((s) => s !== "enrolled")), remarks: z.string().trim().max(1000).optional() }) }),
    async (req, res) => ok(res, await service.changeStatus(req, req.params.id, req.body))
);

router.patch(
    "/applications/:id/verification",
    requirePermission("admissions.manage"),
    validate({ params: idParam, body: z.object(Object.fromEntries(service.DOC_KEYS.map((k) => [k, z.boolean().optional()]))) }),
    async (req, res) => ok(res, await service.setVerification(req, req.params.id, req.body))
);

router.post(
    "/applications/:id/enroll",
    requirePermission("admissions.enroll"),
    validate({
        params: idParam,
        body: z.object({
            sectionId: id.nullable().optional(),
            admissionNo: z.string().trim().min(1).max(40).optional(),
            email: z.string().trim().email().optional(),
            admissionDate: dateStr.optional(),
            createParentAccount: z.boolean().optional(),
        }),
    }),
    async (req, res) => created(res, await service.enroll(req, req.params.id, req.body))
);

router.get(
    "/merit",
    requirePermission(...READ),
    validate({ query: z.object({ courseId: id, format: z.enum(["json", "csv"]).optional() }) }),
    async (req, res) => {
        const rows = await service.meritList(req.validQuery.courseId);
        if (req.validQuery.format === "csv") {
            res.setHeader("Content-Type", "text/csv");
            res.setHeader("Content-Disposition", 'attachment; filename="merit-list.csv"');
            return res.send(
                toCsv(rows, [
                    { key: "rank", label: "Rank" },
                    { key: "application_no", label: "Application No" },
                    { key: "full_name", label: "Name" },
                    { key: "marks_percent", label: "Marks %" },
                    { key: "previous_board", label: "Board" },
                    { key: "previous_school", label: "Previous school" },
                    { key: "status", label: "Status" },
                ])
            );
        }
        ok(res, rows);
    }
);

router.get("/settings", requirePermission(...READ), async (req, res) => ok(res, await service.settingsList()));

router.put(
    "/settings/:courseId",
    requirePermission("admissions.manage"),
    validate({
        params: z.object({ courseId: id }),
        body: z.object({
            isOpen: z.boolean(),
            intakeCapacity: z.number().int().positive().max(100000).nullable().optional(),
            lastDate: dateStr.nullable().optional().or(z.literal("").transform(() => null)),
            notes: z.string().trim().max(500).optional(),
        }),
    }),
    async (req, res) => ok(res, await service.saveSetting(req, req.params.courseId, req.body))
);

module.exports = [
    {
        key: "admissions",
        name: "Admissions",
        description: "Online applications, merit lists and student enrollment",
        sortOrder: 45,
        basePath: "/admissions",
        router,
        permissions: [
            { key: "admissions.read", description: "View applications, documents and merit lists" },
            { key: "admissions.manage", description: "Review applications, verify documents, change status, configure intake" },
            { key: "admissions.enroll", description: "Enroll approved applicants as students (creates accounts)" },
        ],
    },
    // Public application form + status check (no login). Rate-limited; disabled with the admissions module.
    { key: "admissions", public: true, mountOnly: true, basePath: "/public/admissions", router: publicRouter },
];
