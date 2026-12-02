// Standardized API responses:
//   success: { success: true, data, meta? }
//   failure: { success: false, error: { code, message, details? } }   (see middleware/errorHandler)

const ok = (res, data, meta) => res.json(meta ? { success: true, data, meta } : { success: true, data });
const created = (res, data) => res.status(201).json({ success: true, data });

/** Parse ?page=&pageSize= into limit/offset. */
function paginate(query, { defaultSize = 25, maxSize = 200 } = {}) {
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const pageSize = Math.min(maxSize, Math.max(1, parseInt(query.pageSize, 10) || defaultSize));
    return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

const pageMeta = ({ page, pageSize }, total) => ({ page, pageSize, total, totalPages: Math.ceil(total / pageSize) });

const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;

module.exports = { ok, created, paginate, pageMeta, clientIp };
