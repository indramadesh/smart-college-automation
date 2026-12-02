const { forbidden, AppError } = require("../core/errors");
const { isModuleEnabled } = require("../core/moduleRegistry");
const { resolveScope } = require("../core/rbac");

/** Allow if the user has ANY of the listed permissions. */
const requirePermission =
    (...perms) =>
    (req, res, next) => {
        if (!req.user) return next(forbidden());
        if (perms.some((p) => req.user.permissions.has(p))) return next();
        next(forbidden());
    };

const hasPerm = (req, perm) => req.user?.permissions.has(perm);

/** Block all routes of a disabled module (module independence, PRD section 13). */
const requireModule = (key) => async (req, res, next) => {
    if (await isModuleEnabled(key)) return next();
    next(new AppError(404, "MODULE_DISABLED", `The ${key} module is not enabled`));
};

/** Attach req.scope (department/section/student visibility). */
const withScope = async (req, res, next) => {
    req.scope = await resolveScope(req.user);
    next();
};

module.exports = { requirePermission, hasPerm, requireModule, withScope };
