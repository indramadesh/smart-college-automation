const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const env = require("./config/env");
const { authenticate } = require("./middleware/authenticate");
const { requireModule } = require("./middleware/authorize");
const errorHandler = require("./middleware/errorHandler");
const { manifests } = require("./modules");

function createApp() {
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", env.trustProxy);

    app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
    app.use(cors({ origin: env.corsOrigins, credentials: true }));
    app.use(express.json({ limit: "1mb" }));

    // General API rate limit (per IP).
    app.use(
        "/api",
        rateLimit({
            windowMs: 60 * 1000,
            limit: env.apiRateLimit,
            standardHeaders: "draft-7",
            legacyHeaders: false,
            message: { success: false, error: { code: "RATE_LIMITED", message: "Too many requests" } },
        })
    );

    app.get("/api/v1/health", (req, res) => res.json({ success: true, data: { status: "ok" } }));

    const api = express.Router();
    for (const m of manifests) {
        const chain = [];
        if (!m.public) chain.push(authenticate);
        if (!m.isCore && !m.public) chain.push(requireModule(m.key));
        api.use(m.basePath, ...chain, m.router);
    }
    app.use("/api/v1", api);

    app.use("/api", (req, res) => res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Endpoint not found" } }));
    app.use(errorHandler);
    return app;
}

module.exports = { createApp };
