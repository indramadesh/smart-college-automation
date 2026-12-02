const multer = require("multer");
const { AppError } = require("../core/errors");
const env = require("../config/env");

// Map common PostgreSQL errors to friendly API errors.
const PG_ERRORS = {
    23505: [409, "CONFLICT", "A record with these details already exists"],
    23503: [400, "INVALID_REFERENCE", "A referenced record does not exist or is still in use"],
    23514: [400, "CONSTRAINT_FAILED", "A value is outside the allowed range"],
    "22P02": [400, "BAD_REQUEST", "Invalid input format"],
};

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    if (err instanceof AppError) {
        return res.status(err.status).json({
            success: false,
            error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
        });
    }
    if (err instanceof multer.MulterError) {
        return res.status(400).json({ success: false, error: { code: "UPLOAD_ERROR", message: err.message } });
    }
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({ success: false, error: { code: "BAD_REQUEST", message: "Malformed JSON body" } });
    }
    if (err.code === "23505" && err.detail) {
        // e.g. 'Key (code)=(CSE) already exists.' -> 'A record with this code (CSE) already exists'
        const m = /Key \((.+?)\)=\((.*?)\)/.exec(err.detail);
        if (m) {
            const field = m[1].replace(/lower\(|\)|::text/gi, "").replace(/_/g, " ").split(",").map((s) => s.trim()).join(" and ");
            return res.status(409).json({ success: false, error: { code: "CONFLICT", message: `A record with this ${field} (${m[2]}) already exists`, details: [{ field: m[1], message: "already exists" }] } });
        }
    }
    if (err.code && PG_ERRORS[err.code]) {
        const [status, code, message] = PG_ERRORS[err.code];
        return res.status(status).json({
            success: false,
            error: { code, message, ...(env.isProd ? {} : { details: err.detail || err.constraint }) },
        });
    }
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    res.status(500).json({ success: false, error: { code: "INTERNAL", message: "Something went wrong" } });
}

module.exports = errorHandler;
