// Leave management (PRD Module 13).
const express = require("express");
const fs = require("fs");
const path = require("path");
const { query } = require("../../db");
const { validate, z, id, idParam, dateStr, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { upload, filePathFor, removeFile } = require("../../middleware/upload");
const { badRequest, notFound } = require("../../core/errors");
const { audit } = require("../../core/audit");
const service = require("./leave.service");

const router = express.Router();
router.use(withScope);

const ANY = ["leave.apply", "leave.approve", "leave.read_all", "leave.read_children", "leave.manage"];
const bool = z.union([z.boolean(), z.enum(["true", "false", "on", ""]).transform((v) => v === "true" || v === "on")]);

/* ---------- Leave types ---------- */
router.get(
    "/types",
    requirePermission(...ANY),
    validate({ query: z.object({ appliesTo: z.enum(["staff", "student"]).optional() }) }),
    async (req, res) => {
        const { rows } = await query(
            "SELECT * FROM leave_types WHERE ($1::text IS NULL OR applies_to = $1) ORDER BY sort_order, id",
            [req.validQuery.appliesTo || null]
        );
        ok(res, rows);
    }
);

router.patch(
    "/types/:id",
    requirePermission("leave.manage"),
    validate({
        params: idParam,
        body: z
            .object({
                name: nonEmpty.max(80),
                annualQuota: z.number().min(0).max(365).nullable(),
                isPaid: z.boolean(),
                requiresDocument: z.boolean(),
                isActive: z.boolean(),
            })
            .partial(),
    }),
    async (req, res) => {
        const before = (await query("SELECT * FROM leave_types WHERE id = $1", [req.params.id])).rows[0];
        if (!before) throw notFound("Leave type");
        const b = req.body;
        const { rows } = await query(
            `UPDATE leave_types SET name = COALESCE($2, name),
                    annual_quota = CASE WHEN $3 THEN $4::numeric ELSE annual_quota END,
                    is_paid = COALESCE($5, is_paid), requires_document = COALESCE($6, requires_document), is_active = COALESCE($7, is_active)
              WHERE id = $1 RETURNING *`,
            [req.params.id, b.name ?? null, b.annualQuota !== undefined, b.annualQuota ?? null, b.isPaid ?? null, b.requiresDocument ?? null, b.isActive ?? null]
        );
        await audit(req, { action: "leave.type.update", entity: "leave_type", entityId: req.params.id, before, after: rows[0] });
        ok(res, rows[0]);
    }
);

/* ---------- Me ---------- */
router.get("/profile", requirePermission("leave.apply"), async (req, res) => {
    const p = await service.applicantProfile(req.user.id);
    ok(res, p ? { kind: p.kind, appliesTo: p.appliesTo, isHod: !!p.isHod } : null);
});

router.get(
    "/balances",
    requirePermission("leave.apply"),
    validate({ query: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }) }),
    async (req, res) => ok(res, await service.balances(req.user.id, req.validQuery.year))
);

router.get("/my", requirePermission("leave.apply"), async (req, res) => {
    const { rows } = await service.listRequests(req, { mine: true, limit: 500 });
    ok(res, rows);
});

/* ---------- Lists ---------- */
const listQuery = z.object({
    status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional().or(z.literal("").transform(() => undefined)),
    kind: z.enum(["student", "faculty", "staff"]).optional().or(z.literal("").transform(() => undefined)),
    from: dateStr.optional(),
    to: dateStr.optional(),
    page: z.string().optional(),
    pageSize: z.string().optional(),
});

router.get(
    "/requests",
    requirePermission("leave.read_all", "leave.approve", "leave.read_children"),
    validate({ query: listQuery }),
    async (req, res) => {
        const pg = paginate(req.query);
        const { rows, total } = await service.listRequests(req, { ...req.validQuery, limit: pg.limit, offset: pg.offset });
        ok(res, rows, pageMeta(pg, total));
    }
);

router.get("/approvals", requirePermission("leave.approve"), async (req, res) => ok(res, await service.pendingForMe(req)));

router.get(
    "/calendar",
    requirePermission("leave.read_all", "leave.approve"),
    validate({ query: z.object({ from: dateStr, to: dateStr, includePending: bool.optional() }) }),
    async (req, res) => {
        const { from, to, includePending } = req.validQuery;
        if (to < from) throw badRequest("'to' must be on or after 'from'");
        if ((new Date(to) - new Date(from)) / 86400000 > 92) throw badRequest("Choose a range of at most 3 months");
        ok(res, await service.calendar(req, { from, to, includePending }));
    }
);

router.get("/requests/:id", requirePermission(...ANY), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.getRequest(req, req.params.id))
);

router.get("/requests/:id/document", requirePermission(...ANY), validate({ params: idParam }), async (req, res) => {
    await service.getRequest(req, req.params.id); // visibility check
    const lr = (await query("SELECT document_path, document_name, document_mime FROM leave_requests WHERE id = $1", [req.params.id])).rows[0];
    if (!lr?.document_path) throw notFound("Document");
    const full = filePathFor(lr.document_path);
    if (!fs.existsSync(full)) throw notFound("Document");
    res.setHeader("Content-Type", lr.document_mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(lr.document_name || path.basename(full))}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    fs.createReadStream(full).pipe(res);
});

router.get("/requests/:id/substitutes", requirePermission("leave.approve", "leave.apply", "leave.read_all"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.substitutes(req, req.params.id))
);

/* ---------- Apply / decide / cancel ---------- */
const applySchema = z
    .object({
        leaveTypeId: id,
        startDate: dateStr,
        endDate: dateStr,
        halfDay: bool.optional(),
        halfDaySession: z.enum(["morning", "afternoon"]).optional().or(z.literal("").transform(() => undefined)),
        reason: nonEmpty.max(1000),
    })
    .refine((d) => !d.halfDay || d.halfDaySession, { message: "Choose morning or afternoon for a half day", path: ["halfDaySession"] });

router.post("/requests", requirePermission("leave.apply"), upload.single("document"), async (req, res) => {
    try {
        const parsed = applySchema.safeParse(req.body || {});
        if (!parsed.success) throw badRequest("Validation failed", parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
        created(res, await service.apply(req, parsed.data, req.file));
    } catch (err) {
        if (req.file) removeFile(req.file.filename);
        throw err;
    }
});

router.post(
    "/requests/:id/decision",
    requirePermission("leave.approve"),
    validate({ params: idParam, body: z.object({ action: z.enum(["approve", "reject"]), remarks: z.string().trim().max(500).optional() }) }),
    async (req, res) => ok(res, await service.decide(req, req.params.id, req.body))
);

router.post("/requests/:id/cancel", requirePermission("leave.apply"), validate({ params: idParam }), async (req, res) =>
    ok(res, await service.cancel(req, req.params.id))
);

module.exports = {
    key: "leave",
    name: "Leave Management",
    description: "Student and faculty leave workflows",
    sortOrder: 67,
    basePath: "/leave",
    router,
    permissions: [
        { key: "leave.apply", description: "Apply for leave, view own balances and history, cancel own requests" },
        { key: "leave.approve", description: "Approve or reject leave at your stage (HOD / principal / admin)" },
        { key: "leave.read_all", description: "View leave calendar and requests within scope" },
        { key: "leave.read_children", description: "Parents: view linked children's leave" },
        { key: "leave.manage", description: "Configure leave types and quotas" },
    ],
    // Cross-module hook for attendance (integrator wires it in): see leave.service.excuseApprovedLeave
    excuseApprovedLeave: service.excuseApprovedLeave,
};
