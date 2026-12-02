const { z } = require("zod");
const { badRequest } = require("./errors");

/**
 * Validate request parts with zod schemas and replace them with the parsed values.
 * Usage: validate({ body: schema, query: schema, params: schema })
 */
const validate = (schemas) => (req, res, next) => {
    for (const part of ["params", "query", "body"]) {
        if (!schemas[part]) continue;
        const result = schemas[part].safeParse(req[part] ?? {});
        if (!result.success) {
            const details = result.error.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
            return next(badRequest("Validation failed", details));
        }
        // Express 5 exposes req.query as a getter, so store parsed values separately.
        if (part === "query") req.validQuery = result.data;
        else req[part] = result.data;
    }
    next();
};

// Common reusable schemas
const id = z.coerce.number().int().positive();
const idParam = z.object({ id });
const optionalId = z.union([id, z.literal("").transform(() => undefined)]).optional();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const nonEmpty = z.string().trim().min(1);

module.exports = { validate, z, id, idParam, optionalId, dateStr, nonEmpty };
