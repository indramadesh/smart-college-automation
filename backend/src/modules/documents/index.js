// SCM-DOC-019: certificate requests (HOD/office workflow), issuing with serials + verification codes,
// printable certificates, revocation, print history, student document storage + verification,
// and a public, rate-limited certificate verification endpoint.
const express = require("express");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");
const rateLimit = require("express-rate-limit");
const env = require("../../config/env");
const { query, withTransaction } = require("../../db");
const { validate, z, id, idParam, nonEmpty } = require("../../core/validate");
const { ok, created, paginate, pageMeta, clientIp } = require("../../core/http");
const { requirePermission, withScope } = require("../../middleware/authorize");
const { upload, filePathFor, removeFile } = require("../../middleware/upload");
const { badRequest, forbidden, notFound, conflict } = require("../../core/errors");
const { audit } = require("../../core/audit");
const { notifyUsers } = require("../../core/notify");
const { isModuleEnabled } = require("../../core/moduleRegistry");
const svc = require("./documents.service");

const router = express.Router();
router.use(withScope);

const ALL_PERMS = ["documents.request", "documents.approve", "documents.process", "documents.manage"];
const PROCESS = ["documents.process", "documents.manage"];
const ACTIVE_STATES = ["submitted", "hod_review", "office_review"];
const DOC_TYPES = ["marksheet", "id_proof", "address_proof", "photo", "transfer_certificate", "caste_certificate", "income_certificate", "medical", "other"];
const DOC_EXTS = [".pdf", ".png", ".jpg", ".jpeg"];

const has = (req, perm) => req.user.permissions.has(perm);
const isProcessor = (req) => has(req, "documents.process") || has(req, "documents.manage");
const selfIds = (req) => [req.scope.studentId, ...req.scope.childStudentIds].filter(Boolean);

/** SQL condition limiting rows to students whose documents this user may see. `alias` = students alias. */
function visibleStudentsSql(req, alias, params) {
    if (isProcessor(req)) return "TRUE";
    const parts = [];
    if (has(req, "documents.approve")) {
        if (req.scope.all) return "TRUE";
        if (req.scope.departmentIds.length) {
            params.push(req.scope.departmentIds);
            parts.push(`${alias}.department_id = ANY($${params.length})`);
        }
    }
    const own = selfIds(req);
    if (own.length) {
        params.push(own);
        parts.push(`${alias}.id = ANY($${params.length})`);
    }
    return parts.length ? `(${parts.join(" OR ")})` : "FALSE";
}

async function canSeeStudent(req, studentId) {
    const params = [studentId];
    const cond = visibleStudentsSql(req, "st", params);
    return (await query(`SELECT 1 FROM students st WHERE st.id = $1 AND ${cond}`, params)).rowCount > 0;
}

/** May act on the HOD step for a student of this department. */
const canHodApprove = (req, departmentId) =>
    has(req, "documents.manage") || (has(req, "documents.approve") && (req.scope.all || req.scope.departmentIds.includes(departmentId)));

/** Which student a requester acts for: students -> self; parents -> a linked child (studentId required if several). */
function requesterStudentId(req, studentId) {
    if (req.scope.studentId && (!studentId || studentId === req.scope.studentId)) return req.scope.studentId;
    const kids = req.scope.childStudentIds;
    if (kids.length) {
        if (studentId && kids.includes(studentId)) return studentId;
        if (!studentId && kids.length === 1) return kids[0];
    }
    return null;
}

async function officeUserIds() {
    const { rows } = await query(
        `SELECT DISTINCT ur.user_id FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id AND r.key <> 'super_admin'
           JOIN role_permissions rp ON rp.role_id = ur.role_id
           JOIN permissions p ON p.id = rp.permission_id AND p.key = 'documents.process'
           JOIN users u ON u.id = ur.user_id AND u.is_active AND u.deleted_at IS NULL`
    );
    return rows.map((r) => r.user_id);
}

async function hodUserIds(departmentId) {
    const { rows } = await query("SELECT hod_user_id FROM departments WHERE id = $1 AND hod_user_id IS NOT NULL", [departmentId]);
    return rows.map((r) => r.hod_user_id);
}

function sendFile(res, storedName, downloadName, mime) {
    const full = filePathFor(storedName);
    if (!fs.existsSync(full)) throw notFound("File");
    res.setHeader("Content-Type", mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName || path.basename(storedName))}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    fs.createReadStream(full).pipe(res);
}

const verifyUrl = (code) => `${env.publicAppUrl.replace(/\/$/, "")}/verify/${code}`;
const zBool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);

/** Students the current user acts for (self, or a parent's linked children). */
router.get("/my-students", requirePermission(...ALL_PERMS), async (req, res) => {
    const ids = selfIds(req);
    const { rows } = await query(
        "SELECT st.id, st.student_code, u.full_name FROM students st JOIN users u ON u.id = st.user_id WHERE st.id = ANY($1) ORDER BY u.full_name",
        [ids.length ? ids : [0]]
    );
    ok(res, rows);
});

/* ======================= Certificate types ======================= */

router.get("/types", requirePermission(...ALL_PERMS), async (req, res) => {
    const all = has(req, "documents.manage");
    const { rows } = await query(
        `SELECT id, key, code, name, title, body_template, requires_hod, fee_paise, is_requestable, is_active
           FROM certificate_types WHERE ($1 OR (is_active AND is_requestable)) ORDER BY is_requestable DESC, id`,
        [all]
    );
    ok(res, rows);
});

const typeBody = z.object({
    key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,40}$/, "lowercase letters, digits, underscore"),
    code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{2,6}$/, "2-6 capital letters")),
    name: nonEmpty.max(120),
    title: nonEmpty.max(200),
    bodyTemplate: nonEmpty.max(5000),
    requiresHod: zBool.optional(),
    feePaise: z.coerce.number().int().min(0).max(100000000).optional(),
    isRequestable: zBool.optional(),
    isActive: zBool.optional(),
});

router.post("/types", requirePermission("documents.manage"), validate({ body: typeBody }), async (req, res) => {
    const d = req.body;
    const dup = await query("SELECT 1 FROM certificate_types WHERE key = $1 OR code = $2", [d.key, d.code]);
    if (dup.rowCount) throw conflict("A certificate type with this key or code already exists");
    const { rows } = await query(
        `INSERT INTO certificate_types (key, code, name, title, body_template, requires_hod, fee_paise, is_requestable, is_active)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6,FALSE),COALESCE($7,0),COALESCE($8,TRUE),COALESCE($9,TRUE)) RETURNING *`,
        [d.key, d.code, d.name, d.title, d.bodyTemplate, d.requiresHod, d.feePaise, d.isRequestable, d.isActive]
    );
    await audit(req, { action: "documents.type.create", entity: "certificate_type", entityId: rows[0].id, after: rows[0] });
    created(res, rows[0]);
});

router.put(
    "/types/:id",
    requirePermission("documents.manage"),
    validate({ params: idParam, body: typeBody.omit({ key: true, code: true }).partial() }),
    async (req, res) => {
        const before = (await query("SELECT * FROM certificate_types WHERE id = $1", [req.params.id])).rows[0];
        if (!before) throw notFound("Certificate type");
        const d = req.body;
        const { rows } = await query(
            `UPDATE certificate_types SET name = COALESCE($2, name), title = COALESCE($3, title), body_template = COALESCE($4, body_template),
                    requires_hod = COALESCE($5, requires_hod), fee_paise = COALESCE($6, fee_paise),
                    is_requestable = COALESCE($7, is_requestable), is_active = COALESCE($8, is_active), updated_at = NOW()
              WHERE id = $1 RETURNING *`,
            [before.id, d.name, d.title, d.bodyTemplate, d.requiresHod, d.feePaise, d.isRequestable, d.isActive]
        );
        await audit(req, { action: "documents.type.update", entity: "certificate_type", entityId: before.id, before, after: rows[0] });
        ok(res, rows[0]);
    }
);

/* ======================= Requests ======================= */

const REQUEST_SELECT = `
    SELECT r.id, r.student_id, r.type_id, r.purpose, r.details, r.status, r.requested_by, r.created_at, r.updated_at,
           t.name AS type_name, t.code AS type_code, t.requires_hod, t.fee_paise,
           st.student_code, st.department_id, u.full_name AS student_name, ru.full_name AS requested_by_name,
           CASE WHEN sec.id IS NULL THEN NULL ELSE c.code || '-S' || sec.semester || '-' || sec.name END AS section_label,
           cert.id AS certificate_id, cert.serial_no, cert.status AS certificate_status
      FROM certificate_requests r
      JOIN certificate_types t ON t.id = r.type_id
      JOIN students st ON st.id = r.student_id
      JOIN users u ON u.id = st.user_id
      JOIN users ru ON ru.id = r.requested_by
      JOIN courses c ON c.id = st.course_id
      LEFT JOIN sections sec ON sec.id = st.section_id
      LEFT JOIN certificates cert ON cert.request_id = r.id`;

router.get(
    "/requests",
    requirePermission(...ALL_PERMS),
    validate({
        query: z.object({
            status: z.enum(["submitted", "hod_review", "office_review", "approved", "rejected", "issued", "cancelled", "pending", "mine"]).optional(),
            studentId: id.optional(),
            typeId: id.optional(),
            search: z.string().max(100).optional(),
            page: z.coerce.number().optional(),
            pageSize: z.coerce.number().optional(),
        }),
    }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [];
        const where = [visibleStudentsSql(req, "st", params)];
        if (q.status === "pending") {
            // Items waiting for an action this user can take.
            const parts = [];
            if (isProcessor(req)) parts.push("r.status IN ('office_review', 'approved')");
            if (has(req, "documents.approve") || has(req, "documents.manage")) parts.push("r.status = 'hod_review'");
            where.push(parts.length ? `(${parts.join(" OR ")})` : "FALSE");
        } else if (q.status === "mine") {
            const own = selfIds(req);
            params.push(own.length ? own : [0]);
            where.push(`r.student_id = ANY($${params.length})`);
        } else if (q.status) {
            params.push(q.status);
            where.push(`r.status = $${params.length}`);
        }
        if (q.studentId) {
            params.push(q.studentId);
            where.push(`r.student_id = $${params.length}`);
        }
        if (q.typeId) {
            params.push(q.typeId);
            where.push(`r.type_id = $${params.length}`);
        }
        if (q.search) {
            params.push(`%${q.search}%`);
            where.push(`(u.full_name ILIKE $${params.length} OR st.student_code ILIKE $${params.length})`);
        }
        params.push(pg.limit, pg.offset);
        const { rows } = await query(
            `SELECT x.*, COUNT(*) OVER() AS total_count FROM (${REQUEST_SELECT} WHERE ${where.join(" AND ")}) x
              ORDER BY x.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = rows[0]?.total_count || 0;
        ok(res, rows.map(({ total_count, ...r }) => r), pageMeta(pg, total));
    }
);

router.post(
    "/requests",
    requirePermission("documents.request"),
    validate({ body: z.object({ typeId: id, purpose: z.string().trim().min(3).max(500), details: z.string().trim().max(2000).optional(), studentId: id.optional() }) }),
    async (req, res) => {
        const d = req.body;
        const studentId = requesterStudentId(req, d.studentId);
        if (!studentId) throw forbidden("You can request certificates only for yourself or your linked child");
        const type = (await query("SELECT * FROM certificate_types WHERE id = $1 AND is_active AND is_requestable", [d.typeId])).rows[0];
        if (!type) throw badRequest("This certificate type is not available");
        if (type.key === "custom" && !d.details) throw badRequest("Describe what the custom certificate should state");
        const dup = await query(
            "SELECT 1 FROM certificate_requests WHERE student_id = $1 AND type_id = $2 AND status = ANY($3)",
            [studentId, type.id, ACTIVE_STATES.concat("approved")]
        );
        if (dup.rowCount) throw conflict("A request for this certificate is already in progress");
        const next = type.requires_hod ? "hod_review" : "office_review";
        const row = await withTransaction(async (db) => {
            // Serialise per student + type so two simultaneous submits cannot both pass the duplicate check.
            await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`cert-request:${studentId}:${type.id}`]);
            const again = await db.query("SELECT 1 FROM certificate_requests WHERE student_id = $1 AND type_id = $2 AND status = ANY($3)", [
                studentId,
                type.id,
                ACTIVE_STATES.concat("approved"),
            ]);
            if (again.rowCount) throw conflict("A request for this certificate is already in progress");
            const { rows } = await db.query(
                `INSERT INTO certificate_requests (student_id, type_id, purpose, details, status, requested_by)
                 VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
                [studentId, type.id, d.purpose, d.details || null, next, req.user.id]
            );
            await db.query(
                `INSERT INTO certificate_request_history (request_id, from_status, to_status, action, remarks, actor_id)
                 VALUES ($1, NULL, 'submitted', 'submit', $2, $3), ($1, 'submitted', $4, 'route', NULL, NULL)`,
                [rows[0].id, d.purpose, req.user.id, next]
            );
            await audit(req, { action: "documents.request.create", entity: "certificate_request", entityId: rows[0].id, after: { type: type.key, studentId } }, db);
            return rows[0];
        });
        const dept = (await query("SELECT department_id FROM students WHERE id = $1", [studentId])).rows[0].department_id;
        const reviewers = next === "hod_review" ? await hodUserIds(dept) : await officeUserIds();
        notifyUsers(reviewers, { type: "certificate", title: `New ${type.name} request`, body: d.purpose.slice(0, 120), link: `/documents/requests/${row.id}` });
        notifyUsers([req.user.id], { type: "certificate", title: `${type.name} request submitted`, body: `Status: ${next.replace("_", " ")}`, link: `/documents/requests/${row.id}` });
        created(res, row);
    }
);

async function loadRequest(req, requestId, db) {
    const run = db ? db.query.bind(db) : query;
    const r = (await run(`${REQUEST_SELECT} WHERE r.id = $1`, [requestId])).rows[0];
    if (!r) throw notFound("Request");
    if (!(await canSeeStudent(req, r.student_id))) throw notFound("Request");
    return r;
}

router.get("/requests/:id", requirePermission(...ALL_PERMS), validate({ params: idParam }), async (req, res) => {
    const r = await loadRequest(req, req.params.id);
    const history = (
        await query(
            `SELECT h.id, h.from_status, h.to_status, h.action, h.remarks, h.created_at, u.full_name AS actor_name
               FROM certificate_request_history h LEFT JOIN users u ON u.id = h.actor_id
              WHERE h.request_id = $1 ORDER BY h.id`,
            [r.id]
        )
    ).rows;
    const actions = [];
    if (r.status === "hod_review" && canHodApprove(req, r.department_id)) actions.push("approve", "reject");
    if (r.status === "office_review" && isProcessor(req)) actions.push("approve", "reject");
    if (r.status === "approved" && isProcessor(req)) actions.push("issue", "reject");
    if (ACTIVE_STATES.includes(r.status) && selfIds(req).includes(r.student_id)) actions.push("cancel");
    ok(res, { ...r, history, actions });
});

// Preview of the rendered text (before issuing), for processors.
router.get("/requests/:id/preview", requirePermission(...PROCESS), validate({ params: idParam }), async (req, res) => {
    const r = await loadRequest(req, req.params.id);
    const type = (await query("SELECT * FROM certificate_types WHERE id = $1", [r.type_id])).rows[0];
    const s = await svc.studentContext(r.student_id);
    const inst = await svc.institutionInfo();
    const vars = { ...s, institution_name: inst.name, date: svc.fmtLongDate(), purpose: r.purpose, details: r.details || "" };
    ok(res, { title: svc.renderTemplate(type.title, vars), body: svc.renderTemplate(type.body_template, vars) });
});

router.post(
    "/requests/:id/action",
    requirePermission(...ALL_PERMS),
    validate({
        params: idParam,
        body: z.object({
            action: z.enum(["approve", "reject", "issue", "cancel"]),
            remarks: z.string().trim().max(1000).optional(),
            titleOverride: z.string().trim().max(200).optional(),
            bodyOverride: z.string().trim().max(5000).optional(),
        }),
    }),
    async (req, res) => {
        const { action, remarks, titleOverride, bodyOverride } = req.body;
        const result = await withTransaction(async (db) => {
            await db.query("SELECT id FROM certificate_requests WHERE id = $1 FOR UPDATE", [req.params.id]);
            const r = await loadRequest(req, req.params.id, db);
            let to;
            if (action === "cancel") {
                if (!selfIds(req).includes(r.student_id)) throw forbidden("Only the requester can cancel");
                if (!ACTIVE_STATES.includes(r.status)) throw badRequest(`A ${r.status} request cannot be cancelled`);
                to = "cancelled";
            } else if (r.status === "hod_review") {
                if (!canHodApprove(req, r.department_id)) throw forbidden("HOD approval is required for this step");
                if (action === "issue") throw badRequest("The request must be approved first");
                to = action === "approve" ? "office_review" : "rejected";
            } else if (r.status === "office_review") {
                if (!isProcessor(req)) throw forbidden("Only the office can process this step");
                if (action === "issue") throw badRequest("The request must be approved first");
                to = action === "approve" ? "approved" : "rejected";
            } else if (r.status === "approved") {
                if (!isProcessor(req)) throw forbidden("Only the office can issue certificates");
                if (action === "approve") throw badRequest("Already approved; issue the certificate");
                to = action === "issue" ? "issued" : "rejected";
            } else {
                throw badRequest(`No further action is possible on a ${r.status} request`);
            }
            if (to === "rejected" && (!remarks || remarks.length < 3)) throw badRequest("Give a reason for rejection");
            if ((titleOverride || bodyOverride) && to !== "issued") throw badRequest("Text can only be edited when issuing");

            await db.query("UPDATE certificate_requests SET status = $2, updated_at = NOW() WHERE id = $1", [r.id, to]);
            await db.query(
                `INSERT INTO certificate_request_history (request_id, from_status, to_status, action, remarks, actor_id)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [r.id, r.status, to, action, remarks || null, req.user.id]
            );
            let certificate = null;
            if (to === "issued") {
                certificate = await svc.issueCertificate(db, {
                    typeId: r.type_id,
                    studentId: r.student_id,
                    requestId: r.id,
                    issuedBy: req.user.id,
                    vars: { purpose: r.purpose, details: r.details || "" },
                    titleOverride,
                    bodyOverride,
                });
            }
            await audit(
                req,
                {
                    action: `documents.request.${action}`,
                    entity: "certificate_request",
                    entityId: r.id,
                    before: { status: r.status },
                    after: { status: to, remarks, serial: certificate?.serial_no, edited: !!(titleOverride || bodyOverride) },
                },
                db
            );
            return { request: r, to, certificate };
        });
        const { request: r, to, certificate } = result;
        const studentUser = (await query("SELECT user_id FROM students WHERE id = $1", [r.student_id])).rows[0]?.user_id;
        const link = certificate ? `/documents/certificates/${certificate.id}` : `/documents/requests/${r.id}`;
        if (action !== "cancel") {
            notifyUsers([r.requested_by, studentUser], {
                type: "certificate",
                title: `${r.type_name}: ${to.replace("_", " ")}`,
                body: certificate ? `Serial ${certificate.serial_no}` : remarks || null,
                link,
            });
        }
        if (to === "office_review") notifyUsers(await officeUserIds(), { type: "certificate", title: `${r.type_name} request approved by HOD`, body: `${r.student_name} (${r.student_code})`, link });
        ok(res, { id: r.id, status: to, certificate: certificate && { id: certificate.id, serial_no: certificate.serial_no, verification_code: certificate.verification_code } });
    }
);

/* ======================= Issued certificates ======================= */

const CERT_SELECT = `
    SELECT cert.id, cert.type_id, cert.student_id, cert.request_id, cert.event_id, cert.serial_no, cert.verification_code,
           cert.title, cert.body, cert.student_name, cert.student_code, cert.status, cert.issued_at, cert.revoked_at, cert.revoke_reason,
           t.name AS type_name, t.code AS type_code, iu.full_name AS issued_by_name, st.department_id
      FROM certificates cert
      JOIN certificate_types t ON t.id = cert.type_id
      JOIN students st ON st.id = cert.student_id
      LEFT JOIN users iu ON iu.id = cert.issued_by`;

router.get(
    "/certificates",
    requirePermission(...ALL_PERMS),
    validate({
        query: z.object({
            studentId: id.optional(),
            status: z.enum(["valid", "revoked"]).optional(),
            search: z.string().max(100).optional(),
            page: z.coerce.number().optional(),
            pageSize: z.coerce.number().optional(),
        }),
    }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [];
        const where = [visibleStudentsSql(req, "st", params)];
        if (q.studentId) {
            params.push(q.studentId);
            where.push(`cert.student_id = $${params.length}`);
        }
        if (q.status) {
            params.push(q.status);
            where.push(`cert.status = $${params.length}`);
        }
        if (q.search) {
            params.push(`%${q.search}%`);
            where.push(`(cert.student_name ILIKE $${params.length} OR cert.student_code ILIKE $${params.length} OR cert.serial_no ILIKE $${params.length})`);
        }
        params.push(pg.limit, pg.offset);
        const { rows } = await query(
            `SELECT x.*, COUNT(*) OVER() AS total_count FROM (${CERT_SELECT} WHERE ${where.join(" AND ")}) x
              ORDER BY x.issued_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = rows[0]?.total_count || 0;
        ok(res, rows.map(({ total_count, body, verification_code, ...r }) => r), pageMeta(pg, total));
    }
);

async function loadCertificate(req, certId) {
    const c = (await query(`${CERT_SELECT} WHERE cert.id = $1`, [certId])).rows[0];
    if (!c || !(await canSeeStudent(req, c.student_id))) throw notFound("Certificate");
    return c;
}

router.get("/certificates/:id", requirePermission(...ALL_PERMS), validate({ params: idParam }), async (req, res) => {
    const c = await loadCertificate(req, req.params.id);
    const url = verifyUrl(c.verification_code);
    const qr = await QRCode.toDataURL(url, { width: 260, margin: 1, errorCorrectionLevel: "M" });
    const inst = await svc.institutionInfo();
    ok(res, { ...c, verify_url: url, qr, institution: inst, can_revoke: has(req, "documents.manage") && c.status === "valid" });
});

router.post(
    "/certificates/:id/print",
    requirePermission(...ALL_PERMS),
    validate({ params: idParam, body: z.object({ action: z.enum(["print", "download"]).optional() }) }),
    async (req, res) => {
        const c = await loadCertificate(req, req.params.id);
        await query("INSERT INTO certificate_print_log (certificate_id, user_id, action, ip) VALUES ($1,$2,$3,$4)", [c.id, req.user.id, req.body.action || "print", clientIp(req)]);
        ok(res, { logged: true });
    }
);

router.get("/certificates/:id/prints", requirePermission(...PROCESS), validate({ params: idParam }), async (req, res) => {
    const c = await loadCertificate(req, req.params.id);
    const { rows } = await query(
        `SELECT l.id, l.action, l.created_at, l.ip, u.full_name AS user_name, u.email
           FROM certificate_print_log l LEFT JOIN users u ON u.id = l.user_id
          WHERE l.certificate_id = $1 ORDER BY l.created_at DESC LIMIT 200`,
        [c.id]
    );
    ok(res, rows);
});

router.post(
    "/certificates/:id/revoke",
    requirePermission("documents.manage"),
    validate({ params: idParam, body: z.object({ reason: z.string().trim().min(5).max(500) }) }),
    async (req, res) => {
        const c = await loadCertificate(req, req.params.id);
        const { rows } = await query(
            `UPDATE certificates SET status = 'revoked', revoked_at = NOW(), revoked_by = $2, revoke_reason = $3
              WHERE id = $1 AND status = 'valid' RETURNING id, status, revoked_at, revoke_reason`,
            [c.id, req.user.id, req.body.reason]
        );
        if (!rows[0]) throw conflict("This certificate is already revoked");
        await audit(req, { action: "documents.certificate.revoke", entity: "certificate", entityId: c.id, before: { status: "valid", serial: c.serial_no }, after: rows[0] });
        const studentUser = (await query("SELECT user_id FROM students WHERE id = $1", [c.student_id])).rows[0]?.user_id;
        notifyUsers([studentUser], { type: "certificate", title: `Certificate revoked: ${c.serial_no}`, body: req.body.reason, link: `/documents/certificates/${c.id}` });
        ok(res, rows[0]);
    }
);

/* ======================= Student document storage ======================= */

router.get(
    "/student-docs",
    requirePermission(...ALL_PERMS),
    validate({
        query: z.object({
            studentId: id.optional(),
            status: z.enum(["pending", "verified", "rejected"]).optional(),
            search: z.string().max(100).optional(),
            page: z.coerce.number().optional(),
            pageSize: z.coerce.number().optional(),
        }),
    }),
    async (req, res) => {
        const q = req.validQuery;
        const pg = paginate(q);
        const params = [];
        const where = ["d.deleted_at IS NULL", visibleStudentsSql(req, "st", params)];
        if (q.studentId) {
            params.push(q.studentId);
            where.push(`d.student_id = $${params.length}`);
        }
        if (q.status) {
            params.push(q.status);
            where.push(`d.status = $${params.length}`);
        }
        if (q.search) {
            params.push(`%${q.search}%`);
            where.push(`(u.full_name ILIKE $${params.length} OR st.student_code ILIKE $${params.length} OR d.title ILIKE $${params.length})`);
        }
        params.push(pg.limit, pg.offset);
        const { rows } = await query(
            `SELECT d.id, d.student_id, d.doc_type, d.title, d.file_name, d.mime_type, d.size_bytes, d.status, d.remarks,
                    d.created_at, d.verified_at, st.student_code, u.full_name AS student_name, vu.full_name AS verified_by_name,
                    COUNT(*) OVER() AS total_count
               FROM student_documents d
               JOIN students st ON st.id = d.student_id
               JOIN users u ON u.id = st.user_id
               LEFT JOIN users vu ON vu.id = d.verified_by
              WHERE ${where.join(" AND ")}
              ORDER BY d.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = rows[0]?.total_count || 0;
        ok(res, rows.map(({ total_count, ...r }) => r), pageMeta(pg, total));
    }
);

const docBody = z.object({ docType: z.enum(DOC_TYPES), title: nonEmpty.max(200), studentId: id.optional() });

router.post("/student-docs", requirePermission("documents.request", ...PROCESS), upload.single("file"), async (req, res) => {
    try {
        const parsed = docBody.safeParse(req.body);
        if (!parsed.success) throw badRequest("Validation failed", parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
        if (!req.file) throw badRequest("Attach the document file");
        if (!DOC_EXTS.includes(path.extname(req.file.originalname).toLowerCase())) throw badRequest("Upload a PDF, PNG or JPG file");
        const d = parsed.data;
        let studentId;
        if (req.scope.studentId && (!d.studentId || d.studentId === req.scope.studentId)) studentId = req.scope.studentId;
        else if (d.studentId && isProcessor(req)) studentId = d.studentId;
        else throw forbidden("Students upload their own documents");
        const { rows } = await query(
            `INSERT INTO student_documents (student_id, doc_type, title, file_path, file_name, mime_type, size_bytes, uploaded_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, student_id, doc_type, title, file_name, status, created_at`,
            [studentId, d.docType, d.title, req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, req.user.id]
        );
        await audit(req, { action: "documents.student_doc.upload", entity: "student_document", entityId: rows[0].id, after: { studentId, docType: d.docType, title: d.title } });
        created(res, rows[0]);
    } catch (err) {
        if (req.file) removeFile(req.file.filename);
        throw err;
    }
});

async function loadDoc(req, docId) {
    const d = (await query("SELECT * FROM student_documents WHERE id = $1 AND deleted_at IS NULL", [docId])).rows[0];
    if (!d || !(await canSeeStudent(req, d.student_id))) throw notFound("Document");
    return d;
}

router.get("/student-docs/:id/download", requirePermission(...ALL_PERMS), validate({ params: idParam }), async (req, res) => {
    const d = await loadDoc(req, req.params.id);
    sendFile(res, d.file_path, d.file_name, d.mime_type);
});

router.patch(
    "/student-docs/:id/verify",
    requirePermission(...PROCESS),
    validate({ params: idParam, body: z.object({ status: z.enum(["verified", "rejected"]), remarks: z.string().trim().max(500).optional() }) }),
    async (req, res) => {
        const d = await loadDoc(req, req.params.id);
        if (req.body.status === "rejected" && !req.body.remarks) throw badRequest("Give a reason for rejection");
        const { rows } = await query(
            `UPDATE student_documents SET status = $2, remarks = $3, verified_by = $4, verified_at = NOW() WHERE id = $1
             RETURNING id, status, remarks, verified_at`,
            [d.id, req.body.status, req.body.remarks || null, req.user.id]
        );
        await audit(req, { action: "documents.student_doc.verify", entity: "student_document", entityId: d.id, before: { status: d.status }, after: rows[0] });
        const studentUser = (await query("SELECT user_id FROM students WHERE id = $1", [d.student_id])).rows[0]?.user_id;
        notifyUsers([studentUser], { type: "document", title: `Document ${req.body.status}: ${d.title}`, body: req.body.remarks || null, link: "/documents?tab=uploads" });
        ok(res, rows[0]);
    }
);

router.delete("/student-docs/:id", requirePermission(...ALL_PERMS), validate({ params: idParam }), async (req, res) => {
    const d = await loadDoc(req, req.params.id);
    const own = d.student_id === req.scope.studentId;
    if (!(own && d.status !== "verified") && !has(req, "documents.manage")) throw forbidden("Verified documents can only be removed by an administrator");
    await query("UPDATE student_documents SET deleted_at = NOW() WHERE id = $1", [d.id]);
    await audit(req, { action: "documents.student_doc.delete", entity: "student_document", entityId: d.id, before: { title: d.title, status: d.status } });
    ok(res, { deleted: true });
});

/* ======================= Public verification ======================= */

const verifyRouter = express.Router();
const verifyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many verification attempts. Try again later." } },
});

verifyRouter.get(
    "/certificate/:code",
    verifyLimiter,
    validate({ params: z.object({ code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{6,32}$/, "Invalid code")) }) }),
    async (req, res) => {
        if (!(await isModuleEnabled("documents"))) throw notFound("Certificate");
        const c = (
            await query(
                `SELECT cert.status, cert.serial_no, cert.student_name, cert.issued_at, cert.revoked_at, t.name AS type_name
                   FROM certificates cert JOIN certificate_types t ON t.id = cert.type_id
                  WHERE cert.verification_code = $1`,
                [req.params.code]
            )
        ).rows[0];
        if (!c) throw notFound("Certificate");
        res.setHeader("Cache-Control", "no-store");
        ok(res, {
            valid: c.status === "valid",
            status: c.status,
            type: c.type_name,
            serialNo: c.serial_no,
            studentName: svc.maskName(c.student_name),
            issueDate: new Date(c.issued_at).toISOString().slice(0, 10),
            ...(c.revoked_at ? { revokedDate: new Date(c.revoked_at).toISOString().slice(0, 10) } : {}),
        });
    }
);

module.exports = [
    {
        key: "documents",
        name: "Documents & Certificates",
        description: "Certificate requests, approvals, issuing, verification and student document storage",
        sortOrder: 71,
        basePath: "/documents",
        router,
        permissions: [
            { key: "documents.request", description: "Request certificates and upload own documents (students, parents)" },
            { key: "documents.approve", description: "HOD approval of certificate requests for own department" },
            { key: "documents.process", description: "Process certificate requests, issue certificates, verify student documents" },
            { key: "documents.manage", description: "Manage certificate types/templates, revoke certificates, all requests" },
        ],
    },
    // Public, unauthenticated, rate-limited certificate verification (QR on printed certificates).
    { key: "documents", basePath: "/verify", router: verifyRouter, public: true, mountOnly: true },
];
