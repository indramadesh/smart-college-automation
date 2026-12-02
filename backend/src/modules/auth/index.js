const express = require("express");
const rateLimit = require("express-rate-limit");
const env = require("../../config/env");
const { validate, z } = require("../../core/validate");
const { ok } = require("../../core/http");
const { authenticate } = require("../../middleware/authenticate");
const service = require("./auth.service");

const router = express.Router();

const REFRESH_COOKIE = "scm_rt";
const cookieOpts = (expires) => ({
    httpOnly: true,
    secure: env.isProd,
    sameSite: "strict",
    path: "/api/v1/auth",
    expires,
});

function readCookie(req, name) {
    const header = req.headers.cookie || "";
    for (const part of header.split(";")) {
        const [k, ...v] = part.trim().split("=");
        if (k === name) return decodeURIComponent(v.join("="));
    }
    return null;
}

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.loginRateLimit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Try again later." } },
});

// Strong-enough password policy for an institutional system.
const password = z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
    .regex(/[A-Za-z]/, "Password must contain a letter")
    .regex(/\d/, "Password must contain a number");

router.post(
    "/login",
    authLimiter,
    validate({ body: z.object({ email: z.string().trim().email(), password: z.string().min(1) }) }),
    async (req, res) => {
        const { accessToken, refresh, profile } = await service.login(req, req.body.email, req.body.password);
        res.cookie(REFRESH_COOKIE, refresh.token, cookieOpts(refresh.expiresAt));
        ok(res, { accessToken, user: profile });
    }
);

router.post("/refresh", async (req, res) => {
    try {
        const { accessToken, refresh, userId } = await service.refresh(req, readCookie(req, REFRESH_COOKIE));
        res.cookie(REFRESH_COOKIE, refresh.token, cookieOpts(refresh.expiresAt));
        ok(res, { accessToken, user: await service.getProfile(userId) });
    } catch (err) {
        res.clearCookie(REFRESH_COOKIE, cookieOpts());
        throw err;
    }
});

router.post("/logout", async (req, res) => {
    await service.logout(readCookie(req, REFRESH_COOKIE));
    res.clearCookie(REFRESH_COOKIE, cookieOpts());
    ok(res, { loggedOut: true });
});

router.post(
    "/forgot-password",
    authLimiter,
    validate({ body: z.object({ email: z.string().trim().email() }) }),
    async (req, res) => {
        const link = await service.forgotPassword(req, req.body.email);
        ok(res, {
            message: "If an account exists for that email, a reset link has been sent.",
            // Development convenience only: no email provider configured yet.
            ...(!env.isProd && link ? { devResetLink: link } : {}),
        });
    }
);

router.post(
    "/reset-password",
    authLimiter,
    validate({ body: z.object({ token: z.string().min(10), password }) }),
    async (req, res) => {
        await service.resetPassword(req, req.body.token, req.body.password);
        ok(res, { message: "Password updated. You can now log in." });
    }
);

router.get("/me", authenticate, async (req, res) => ok(res, await service.getProfile(req.user.id)));

router.post(
    "/change-password",
    authenticate,
    validate({ body: z.object({ currentPassword: z.string().min(1), newPassword: password }) }),
    async (req, res) => {
        const r = await service.changePassword(req, req.body.currentPassword, req.body.newPassword, readCookie(req, REFRESH_COOKIE));
        ok(res, { message: r.otherSessionsSignedOut ? `Password changed. ${r.otherSessionsSignedOut} other session(s) were signed out.` : "Password changed", ...r });
    }
);

router.get("/login-history", authenticate, async (req, res) => {
    const { query } = require("../../db");
    const { rows } = await query(
        "SELECT success, reason, ip, user_agent, created_at FROM login_history WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20",
        [req.user.id]
    );
    ok(res, rows);
});

module.exports = {
    key: "auth",
    name: "Authentication",
    description: "Login, sessions, password management",
    isCore: true,
    sortOrder: 0,
    basePath: "/auth",
    public: true, // router handles its own authentication
    router,
    permissions: [],
    passwordSchema: password,
};
