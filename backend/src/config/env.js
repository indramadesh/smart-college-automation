const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env"), quiet: true });

function required(name, fallbackName) {
    const value = process.env[name] || (fallbackName && process.env[fallbackName]);
    if (!value) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}

const env = {
    nodeEnv: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT || 5000),
    corsOrigins: (process.env.CORS_ORIGINS || "http://localhost:5173")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    // Only trust X-Forwarded-For when a known reverse proxy sits in front (e.g. TRUST_PROXY=1 for one hop).
    // Otherwise clients could spoof their IP and bypass every rate limit.
    trustProxy: !process.env.TRUST_PROXY
        ? false
        : /^\d+$/.test(process.env.TRUST_PROXY)
          ? Number(process.env.TRUST_PROXY)
          : process.env.TRUST_PROXY,
    // Rate limits (per IP). Raise only for local load/QA testing.
    loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT || 20), // per 15 minutes
    apiRateLimit: Number(process.env.API_RATE_LIMIT || 600), // per minute
    publicAppUrl: process.env.PUBLIC_APP_URL || "http://localhost:5173",

    db: {
        host: process.env.DB_HOST || "localhost",
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER || "postgres",
        password: required("DB_PASSWORD"),
        database: process.env.DB_NAME || "smart_college",
    },

    jwt: {
        accessSecret: required("JWT_ACCESS_SECRET", "JWT_SECRET"),
        refreshSecret: required("JWT_REFRESH_SECRET"),
        accessTtl: process.env.JWT_ACCESS_TTL || "15m",
        refreshTtlDays: Number(process.env.REFRESH_TTL_DAYS || 7),
    },

    qrSecret: required("QR_SECRET"),

    uploadDir: path.resolve(__dirname, "..", "..", process.env.UPLOAD_DIR || "../storage/uploads"),
    maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024,
};

env.isProd = env.nodeEnv === "production";

module.exports = env;
