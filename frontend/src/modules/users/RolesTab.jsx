// Roles & permissions: built-in and custom roles, feature-level toggles, reset to defaults, clone.
import { useMemo, useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, Select } from "../../components/ui";
import { groupPermissions, groupState } from "./permissionGroups";

function NewRoleModal({ open, roles, onClose, onCreated }) {
    const toast = useToast();
    const [f, setF] = useState({ name: "", key: "", description: "", cloneFrom: "" });
    const [busy, setBusy] = useState(false);
    const keyFromName = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
    const save = async () => {
        setBusy(true);
        try {
            const r = await api.post("/roles", { ...f, cloneFrom: f.cloneFrom || undefined, description: f.description || undefined });
            toast.success("Role created", f.cloneFrom ? "Permissions copied — adjust them below." : "Now choose its permissions.");
            setF({ name: "", key: "", description: "", cloneFrom: "" });
            onCreated(r.id);
            onClose();
        } catch (e) {
            toast.apiError(e, "Could not create role");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="New role"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.name || !/^[a-z][a-z0-9_]{2,40}$/.test(f.key)} onClick={save}>
                        Create role
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Role name" hint="e.g. Canteen Manager, Sports Coordinator, Hostel Assistant">
                    <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, key: keyFromName(e.target.value) })} />
                </Field>
                <Field label="Key" hint="Lowercase letters, digits and _ (used internally)">
                    <Input value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} />
                </Field>
                <Field label="What this role does">
                    <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
                </Field>
                <Field label="Start from" hint="Copy the permissions of an existing role, then adjust">
                    <Select
                        value={f.cloneFrom}
                        placeholder="Blank (no permissions)"
                        onChange={(e) => setF({ ...f, cloneFrom: e.target.value })}
                        options={roles.filter((r) => r.key !== "super_admin").map((r) => ({ value: r.key, label: r.name }))}
                    />
                </Field>
            </div>
        </Modal>
    );
}

function RoleEditor({ role, catalog, canEdit, onSaved, onDeleted }) {
    const toast = useToast();
    const [draft, setDraft] = useState(() => new Set(role.permissions));
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState(null); // 'reset' | 'delete'
    const groups = useMemo(() => groupPermissions(catalog), [catalog]);
    const dirty = draft.size !== role.permissions.length || role.permissions.some((p) => !draft.has(p));
    const isSuper = role.key === "super_admin";
    const editable = canEdit && !isSuper;

    const toggle = (keys, on) => {
        const next = new Set(draft);
        keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
        setDraft(next);
    };
    const save = async () => {
        setBusy(true);
        try {
            await api.put(`/roles/${role.id}/permissions`, { permissions: [...draft] });
            toast.success("Permissions saved", "Applies to everyone with this role on their next action.");
            onSaved();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card
            className="span-2"
            title={
                <div>
                    <h2>{role.name}</h2>
                    <div className="subtle">{role.duty || "Custom role"}</div>
                </div>
            }
            actions={
                editable && (
                    <>
                        {role.has_defaults && !role.matches_defaults && (
                            <Button size="sm" onClick={() => setConfirm("reset")}>
                                Reset to defaults
                            </Button>
                        )}
                        {!role.has_defaults && (
                            <Button size="sm" variant="ghost" icon="trash" onClick={() => setConfirm("delete")}>
                                Delete role
                            </Button>
                        )}
                        <Button size="sm" variant="primary" loading={busy} disabled={!dirty} onClick={save}>
                            Save changes
                        </Button>
                    </>
                )
            }
        >
            {isSuper ? (
                <div className="alert info">The super administrator always has every permission, including new modules.</div>
            ) : (
                <div className="stack">
                    {!canEdit && <div className="alert info">Only a super administrator can change role permissions.</div>}
                    {groups.map((g) => {
                        const st = groupState(g, (k) => draft.has(k));
                        const all = st.n === g.perms.length;
                        return (
                            <div key={g.key} className="card" style={{ boxShadow: "none" }}>
                                <div className="card-header" style={{ padding: "10px 14px" }}>
                                    <div className="row">
                                        <strong>{g.name}</strong>
                                        <Badge tone={st.tone}>{st.label}</Badge>
                                        {!g.enabled && <Badge tone="warning">module off</Badge>}
                                    </div>
                                    {editable && (
                                        <div className="row">
                                            <Button size="sm" variant="ghost" disabled={all} onClick={() => toggle(g.perms.map((p) => p.key), true)}>
                                                Give all
                                            </Button>
                                            <Button size="sm" variant="ghost" disabled={st.n === 0} onClick={() => toggle(g.perms.map((p) => p.key), false)}>
                                                Remove all
                                            </Button>
                                        </div>
                                    )}
                                </div>
                                <div className="card-body grid grid-2" style={{ gap: 8, padding: "10px 14px" }}>
                                    {g.perms.map((p) => (
                                        <label key={p.key} className="checkbox" title={p.key}>
                                            <input type="checkbox" checked={draft.has(p.key)} disabled={!editable} onChange={(e) => toggle([p.key], e.target.checked)} />
                                            <span>
                                                {p.description}
                                                <div className="subtle mono">{p.key}</div>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            <ConfirmDialog
                open={confirm === "reset"}
                title={`Reset ${role.name} to defaults?`}
                message="Custom changes to this role are removed and it gets its built-in permissions back."
                confirmLabel="Reset"
                onClose={() => setConfirm(null)}
                onConfirm={async () => {
                    await api.post(`/roles/${role.id}/reset`).catch((e) => toast.apiError(e));
                    toast.success("Role reset to defaults");
                    onSaved();
                }}
            />
            <ConfirmDialog
                open={confirm === "delete"}
                danger
                title={`Delete ${role.name}?`}
                message="This custom role is removed. Roles still assigned to users cannot be deleted."
                confirmLabel="Delete"
                onClose={() => setConfirm(null)}
                onConfirm={async () => {
                    try {
                        await api.del(`/roles/${role.id}`);
                        onDeleted();
                    } catch (e) {
                        toast.apiError(e);
                    }
                }}
            />
        </Card>
    );
}

export default function RolesTab() {
    const { can } = useAuth();
    const canEdit = can("roles.manage");
    const roles = useApi("/roles");
    const catalog = useApi(can("roles.manage", "users.manage") ? "/roles/permissions" : null);
    const [roleId, setRoleId] = useState(null);
    const [creating, setCreating] = useState(false);
    const role = roles.data?.find((r) => r.id === roleId);

    return (
        <div className="grid grid-3">
            <Card title="Roles" flush actions={canEdit && <Button size="sm" variant="primary" icon="plus" onClick={() => setCreating(true)}>New role</Button>}>
                <Async state={roles}>
                    {(rows) => (
                        <ul className="list">
                            {rows.map((r) => (
                                <li key={r.id} className={`list-item ${r.id === roleId ? "unread" : ""}`} style={{ cursor: "pointer" }} onClick={() => setRoleId(r.id)}>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div className="row" style={{ gap: 6 }}>
                                            <strong>{r.name}</strong>
                                            {!r.has_defaults && <Badge tone="primary">custom</Badge>}
                                            {r.has_defaults && r.matches_defaults === false && <Badge tone="warning">customised</Badge>}
                                        </div>
                                        <div className="subtle">
                                            {r.user_count} user(s) · {r.key === "super_admin" ? "all" : r.permissions.length} permission(s)
                                        </div>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </Async>
            </Card>
            {!role ? (
                <Card className="span-2">
                    <EmptyState icon="shield" title="Select a role">
                        Choose which features each role can use. To give one person something extra (for example the wallet or timetable for one staff member),
                        use <strong>Access</strong> on the Users tab instead.
                    </EmptyState>
                </Card>
            ) : catalog.data ? (
                <RoleEditor
                    key={`${role.id}:${role.permissions.join(",")}`}
                    role={role}
                    catalog={catalog.data}
                    canEdit={canEdit}
                    onSaved={roles.reload}
                    onDeleted={() => {
                        setRoleId(null);
                        roles.reload();
                    }}
                />
            ) : (
                <Card className="span-2">
                    <Async state={catalog}>{() => null}</Async>
                </Card>
            )}
            <NewRoleModal open={creating} roles={roles.data || []} onClose={() => setCreating(false)} onCreated={(id) => { roles.reload(); setRoleId(id); }} />
        </div>
    );
}
