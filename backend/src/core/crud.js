// Small helper for simple table CRUD with whitelisted columns, validation, and audit logging.
const { query } = require("../db");
const { notFound, badRequest } = require("./errors");
const { audit } = require("./audit");
const { ok, created } = require("./http");
const { validate, idParam } = require("./validate");
const { requirePermission } = require("../middleware/authorize");

/**
 * @param router express router
 * @param cfg {
 *   path, table, entity, readPerm, writePerm,
 *   createSchema, updateSchema,        // zod; keys are camelCase, mapped via `columns`
 *   columns: { camelKey: 'db_column' },
 *   list: async (req) => rows,         // custom list query
 *   softDelete?: boolean
 * }
 */
function mountCrud(router, cfg) {
    const toDb = (body) => {
        const cols = [];
        const vals = [];
        for (const [k, col] of Object.entries(cfg.columns)) {
            if (body[k] !== undefined) {
                cols.push(col);
                vals.push(body[k]);
            }
        }
        return { cols, vals };
    };
    const alive = cfg.softDelete ? " AND deleted_at IS NULL" : "";

    router.get(cfg.path, requirePermission(...[].concat(cfg.readPerm)), async (req, res) => ok(res, await cfg.list(req)));

    router.post(cfg.path, requirePermission(cfg.writePerm), validate({ body: cfg.createSchema }), async (req, res) => {
        const { cols, vals } = toDb(req.body);
        const { rows } = await query(
            `INSERT INTO ${cfg.table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
            vals
        );
        await audit(req, { action: `${cfg.entity}.create`, entity: cfg.entity, entityId: rows[0].id, after: rows[0] });
        if (cfg.afterSave) await cfg.afterSave(req, rows[0], null);
        created(res, rows[0]);
    });

    router.patch(
        `${cfg.path}/:id`,
        requirePermission(cfg.writePerm),
        validate({ params: idParam, body: cfg.updateSchema || cfg.createSchema.partial() }),
        async (req, res) => {
            const { cols, vals } = toDb(req.body);
            if (!cols.length) throw badRequest("Nothing to update");
            const before = (await query(`SELECT * FROM ${cfg.table} WHERE id = $1${alive}`, [req.params.id])).rows[0];
            if (!before) throw notFound(cfg.entity);
            const { rows } = await query(
                `UPDATE ${cfg.table} SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1 RETURNING *`,
                [req.params.id, ...vals]
            );
            await audit(req, { action: `${cfg.entity}.update`, entity: cfg.entity, entityId: req.params.id, before, after: rows[0] });
            if (cfg.afterSave) await cfg.afterSave(req, rows[0], before);
            ok(res, rows[0]);
        }
    );

    router.delete(`${cfg.path}/:id`, requirePermission(cfg.writePerm), validate({ params: idParam }), async (req, res) => {
        const sql = cfg.softDelete
            ? `UPDATE ${cfg.table} SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING *`
            : `DELETE FROM ${cfg.table} WHERE id = $1 RETURNING *`;
        const { rows } = await query(sql, [req.params.id]);
        if (!rows[0]) throw notFound(cfg.entity);
        await audit(req, { action: `${cfg.entity}.delete`, entity: cfg.entity, entityId: req.params.id, before: rows[0] });
        ok(res, { id: req.params.id, deleted: true });
    });
}

module.exports = { mountCrud };
