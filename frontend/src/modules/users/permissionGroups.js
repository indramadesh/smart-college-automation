// Group the permission catalog by module (feature) for the role and access editors.
export function groupPermissions(catalog = []) {
    const groups = new Map();
    for (const p of catalog) {
        const key = p.module_key;
        if (!groups.has(key)) groups.set(key, { key, name: p.module_name || key, enabled: p.module_enabled !== false, perms: [] });
        groups.get(key).perms.push(p);
    }
    return [...groups.values()];
}

/** Friendly one-line summary of what a role/user has in a module: "Full", "Partial (2/5)" or "None". */
export function groupState(group, has) {
    const n = group.perms.filter((p) => has(p.key)).length;
    if (n === 0) return { n, label: "No access", tone: "" };
    if (n === group.perms.length) return { n, label: "Full access", tone: "success" };
    return { n, label: `${n} of ${group.perms.length}`, tone: "info" };
}
