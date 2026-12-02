// Secure file uploads: random stored names, extension + MIME allow-list, size limit.
// Files are served only through authenticated download endpoints, never statically.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const env = require("../config/env");
const { badRequest } = require("../core/errors");

fs.mkdirSync(env.uploadDir, { recursive: true });

const ALLOWED = {
    ".pdf": ["application/pdf"],
    ".doc": ["application/msword"],
    ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ".ppt": ["application/vnd.ms-powerpoint"],
    ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ".xls": ["application/vnd.ms-excel"],
    ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ".txt": ["text/plain"],
    ".csv": ["text/csv", "application/vnd.ms-excel", "text/plain"],
    ".zip": ["application/zip", "application/x-zip-compressed"],
    ".png": ["image/png"],
    ".jpg": ["image/jpeg"],
    ".jpeg": ["image/jpeg"],
    ".mp4": ["video/mp4"],
    ".webm": ["video/webm"],
};

const storage = multer.diskStorage({
    destination: env.uploadDir,
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `${Date.now()}-${crypto.randomBytes(12).toString("hex")}${ext}`);
    },
});

function fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimes = ALLOWED[ext];
    if (!mimes || !mimes.includes(file.mimetype)) {
        return cb(badRequest(`File type not allowed: ${ext || file.mimetype}`));
    }
    cb(null, true);
}

const multerUpload = multer({ storage, fileFilter, limits: { fileSize: env.maxUploadBytes, files: 1 } });

// The file's first bytes must match its extension (a renamed .exe or .html is refused).
const startsWith = (buf, bytes, offset = 0) => bytes.every((b, i) => buf[offset + i] === b);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const SIGNATURES = {
    ".pdf": (b) => startsWith(b, ascii("%PDF")),
    ".png": (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47]),
    ".jpg": (b) => startsWith(b, [0xff, 0xd8, 0xff]),
    ".jpeg": (b) => startsWith(b, [0xff, 0xd8, 0xff]),
    ".zip": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
    ".docx": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
    ".xlsx": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
    ".pptx": (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
    ".doc": (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0]),
    ".xls": (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0]),
    ".ppt": (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0]),
    ".mp4": (b) => startsWith(b, ascii("ftyp"), 4),
    ".webm": (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]),
    // Plain text: no NUL bytes in the first 4 KB.
    ".txt": (b) => !b.includes(0),
    ".csv": (b) => !b.includes(0),
};

async function checkUploadedContent(req, res, next) {
    const file = req.file;
    if (!file) return next();
    try {
        const fd = await fs.promises.open(file.path, "r");
        const buf = Buffer.alloc(4096);
        const { bytesRead } = await fd.read(buf, 0, 4096, 0);
        await fd.close();
        const head = buf.subarray(0, bytesRead);
        const ext = path.extname(file.originalname).toLowerCase();
        const looksExecutable = startsWith(head, ascii("MZ")) || startsWith(head, [0x7f, 0x45, 0x4c, 0x46]); // Windows / Linux binaries
        const check = SIGNATURES[ext];
        if (looksExecutable || (check && !check(head)) || bytesRead === 0) {
            await fs.promises.unlink(file.path).catch(() => {});
            return next(badRequest(`The file's content does not match a real ${ext.slice(1).toUpperCase()} file`));
        }
        next();
    } catch (err) {
        next(err);
    }
}

/** Same API as multer (`upload.single("file")`), plus the content check. */
const upload = {
    single: (field) => [multerUpload.single(field), checkUploadedContent],
};

/** Memory upload for small CSV imports. */
const csvUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) =>
        path.extname(file.originalname).toLowerCase() === ".csv" ? cb(null, true) : cb(badRequest("Upload a .csv file")),
});

const filePathFor = (storedName) => {
    const resolved = path.resolve(env.uploadDir, storedName);
    if (!resolved.startsWith(env.uploadDir)) throw badRequest("Invalid file path");
    return resolved;
};

const removeFile = (storedName) => {
    if (storedName) fs.promises.unlink(filePathFor(storedName)).catch(() => {});
};

module.exports = { upload, csvUpload, filePathFor, removeFile };
