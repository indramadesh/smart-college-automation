// Module registry (PRD section 13). Each module folder exports a manifest:
//   { key, name, description, isCore, version, sortOrder, basePath, router, permissions: [{ key, description }] }
// Disabled modules have their routes blocked (requireModule) and are hidden from navigation.
const { query } = require("../db");

let enabledCache = null;
let cacheAt = 0;
const CACHE_MS = 10_000;

async function enabledModules() {
    if (enabledCache && Date.now() - cacheAt < CACHE_MS) return enabledCache;
    const { rows } = await query("SELECT key FROM modules WHERE enabled AND is_installed");
    enabledCache = new Set(rows.map((r) => r.key));
    cacheAt = Date.now();
    return enabledCache;
}

const invalidateModuleCache = () => {
    enabledCache = null;
};

const isModuleEnabled = async (key) => (await enabledModules()).has(key);

/** Upsert manifests + their permissions into the DB on startup so new modules self-register. */
/** Returns the permission keys that were created by this sync (new modules / new permissions). */
async function syncManifests(manifests, planned) {
    const newPermissions = [];
    for (const m of manifests) {
        await query(
            `INSERT INTO modules (key, name, description, is_core, is_installed, enabled, version, sort_order)
             VALUES ($1, $2, $3, $4, TRUE, TRUE, $5, $6)
             ON CONFLICT (key) DO UPDATE
                SET name = EXCLUDED.name, description = EXCLUDED.description, is_core = EXCLUDED.is_core,
                    is_installed = TRUE, version = EXCLUDED.version, sort_order = EXCLUDED.sort_order,
                    -- core modules are always on; a module moving from "planned" to installed is switched on once;
                    -- otherwise the administrator's choice is kept.
                    enabled = CASE WHEN EXCLUDED.is_core OR NOT modules.is_installed THEN TRUE ELSE modules.enabled END`,
            [m.key, m.name, m.description || null, !!m.isCore, m.version || "1.0.0", m.sortOrder ?? 100]
        );
        for (const p of m.permissions || []) {
            const { rows } = await query(
                `INSERT INTO permissions (key, module_key, description) VALUES ($1, $2, $3)
                 ON CONFLICT (key) DO UPDATE SET module_key = EXCLUDED.module_key, description = EXCLUDED.description
                 RETURNING (xmax = 0) AS inserted`,
                [p.key, m.key, p.description || null]
            );
            if (rows[0].inserted) newPermissions.push(p.key);
        }
    }
    // Planned modules from the PRD roadmap: visible to admins as "not installed", never active.
    for (const p of planned) {
        await query(
            `INSERT INTO modules (key, name, description, is_installed, enabled, sort_order)
             VALUES ($1, $2, $3, FALSE, FALSE, $4)
             ON CONFLICT (key) DO NOTHING`,
            [p.key, p.name, p.description, p.sortOrder]
        );
    }
    // A planned module that is now built becomes installed (handled by the upsert above).
    invalidateModuleCache();
    return newPermissions;
}

module.exports = { enabledModules, isModuleEnabled, invalidateModuleCache, syncManifests };
