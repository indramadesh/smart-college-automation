import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import CredentialsNotice from "../../components/CredentialsNotice";
import RolesTab from "./RolesTab";
import AccessModal from "./AccessModal";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Tabs } from "../../components/ui";
import { roleLabel, fmtDateTime } from "../../utils/format";

function UserModal({ target, roles, onClose, onDone }) {
    const toast = useToast();
    const editing = !!target?.id;
    const [f, setF] = useState(() => (editing ? { fullName: target.full_name, phone: target.phone || "", email: target.email, roles: target.roles } : { fullName: "", email: "", phone: "", roles: [] }));
    const [busy, setBusy] = useState(false);
    const toggle = (key) => setF({ ...f, roles: f.roles.includes(key) ? f.roles.filter((r) => r !== key) : [...f.roles, key] });
    const save = async () => {
        setBusy(true);
        try {
            if (editing) {
                await api.patch(`/users/${target.id}`, { fullName: f.fullName, phone: f.phone || null, roles: f.roles });
                toast.success("User updated");
                onDone();
            } else {
                const r = await api.post("/users", { fullName: f.fullName, email: f.email, phone: f.phone || undefined, roles: f.roles });
                onDone({ email: f.email, temporaryPassword: r.temporaryPassword });
            }
            onClose();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={editing ? `Edit ${target.full_name}` : "Create user"}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.fullName || !f.email || !f.roles.length} onClick={save}>
                        Save
                    </Button>
                </>
            }
        >
            <div className="stack">
                <div className="form-grid">
                    <Field label="Full name"><Input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
                    <Field label="Email"><Input type="email" value={f.email} disabled={editing} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
                    <Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
                </div>
                <Field label="Roles" hint="Students and faculty are best created from their own pages so their academic profile is set up too.">
                    <div className="grid grid-3" style={{ gap: 8 }}>
                        {roles.map((r) => (
                            <label key={r.key} className="checkbox">
                                <input type="checkbox" checked={f.roles.includes(r.key)} onChange={() => toggle(r.key)} /> {r.name}
                            </label>
                        ))}
                    </div>
                </Field>
            </div>
        </Modal>
    );
}

function UsersTab() {
    const { can, user: me } = useAuth();
    const toast = useToast();
    const [filters, setFilters] = useState({ search: "", role: "" });
    const [page, setPage] = useState(1);
    const list = useApi(`/users${qs({ ...filters, page })}`, { paged: true });
    const roles = useApi("/roles");
    const [modal, setModal] = useState(null);
    const [creds, setCreds] = useState(null);
    const [confirm, setConfirm] = useState(null);
    const [access, setAccess] = useState(null);
    const manage = can("users.manage");
    const manageAccess = can("roles.manage");

    return (
        <>
            <div className="toolbar">
                <Input className="grow" placeholder="Search name or email…" value={filters.search} onChange={(e) => { setFilters({ ...filters, search: e.target.value }); setPage(1); }} />
                <Select value={filters.role} placeholder="All roles" onChange={(e) => { setFilters({ ...filters, role: e.target.value }); setPage(1); }} options={(roles.data || []).map((r) => ({ value: r.key, label: r.name }))} />
                {manage && <Button variant="primary" icon="plus" onClick={() => setModal({})}>Create user</Button>}
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="users" title="No users found" />}
                                columns={[
                                    { key: "full_name", label: "Name", render: (u) => <><strong>{u.full_name}</strong><div className="subtle">{u.email}</div></> },
                                    {
                                        key: "roles",
                                        label: "Roles",
                                        render: (u) => (
                                            <>
                                                {roleLabel(u.roles)}{" "}
                                                {u.extra_grants > 0 && <Badge tone="success">+{u.extra_grants} extra</Badge>}{" "}
                                                {u.extra_denies > 0 && <Badge tone="warning">−{u.extra_denies} removed</Badge>}
                                            </>
                                        ),
                                    },
                                    { key: "last_login_at", label: "Last login", render: (u) => <span className="subtle">{fmtDateTime(u.last_login_at)}</span> },
                                    { key: "is_active", label: "Status", render: (u) => <Badge tone={u.is_active ? "success" : "danger"}>{u.is_active ? "active" : "deactivated"}</Badge> },
                                    {
                                        key: "act",
                                        label: "",
                                        className: "right",
                                        render: (u) =>
                                            manage &&
                                            u.id !== me.id && (
                                                <div className="row" style={{ justifyContent: "flex-end" }}>
                                                    <Button size="sm" variant="ghost" icon="edit" aria-label="Edit" onClick={() => setModal(u)} />
                                                    {manageAccess && !u.roles.includes("super_admin") && (
                                                        <Button size="sm" icon="shield" onClick={() => setAccess(u)}>Access</Button>
                                                    )}
                                                    <Button size="sm" onClick={() => setConfirm({ kind: "reset", user: u })}>Reset password</Button>
                                                    <Button size="sm" variant={u.is_active ? "" : "primary"} onClick={() => setConfirm({ kind: "status", user: u })}>
                                                        {u.is_active ? "Deactivate" : "Activate"}
                                                    </Button>
                                                </div>
                                            ),
                                    },
                                ]}
                            />
                            <Pagination meta={list.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            {modal && roles.data && <UserModal target={modal} roles={roles.data} onClose={() => setModal(null)} onDone={(c) => { list.reload(); if (c) setCreds(c); }} />}
            <CredentialsNotice creds={creds} onClose={() => setCreds(null)} />
            <AccessModal user={access} onClose={() => setAccess(null)} onSaved={list.reload} />
            <ConfirmDialog
                open={!!confirm}
                danger={confirm?.kind === "status" && confirm.user.is_active}
                title={confirm?.kind === "reset" ? "Reset password?" : confirm?.user.is_active ? "Deactivate account?" : "Activate account?"}
                message={
                    confirm?.kind === "reset"
                        ? `A temporary password will be generated for ${confirm?.user.full_name}. All their sessions will be signed out.`
                        : confirm?.user.is_active
                          ? `${confirm?.user.full_name} will be signed out and unable to log in.`
                          : `${confirm?.user.full_name} will be able to log in again.`
                }
                onClose={() => setConfirm(null)}
                onConfirm={async () => {
                    try {
                        if (confirm.kind === "reset") {
                            const r = await api.post(`/users/${confirm.user.id}/reset-password`);
                            setCreds({ email: confirm.user.email, temporaryPassword: r.temporaryPassword });
                        } else {
                            await api.patch(`/users/${confirm.user.id}/status`, { isActive: !confirm.user.is_active });
                            toast.success("Account updated");
                        }
                        list.reload();
                    } catch (e) {
                        toast.apiError(e);
                    }
                }}
            />
        </>
    );
}

export default function UsersPage() {
    const [tab, setTab] = useState("users");
    return (
        <>
            <PageHeader title="Users & roles" subtitle="Accounts, activation, and role-based permissions" />
            <Tabs value={tab} onChange={setTab} tabs={[{ value: "users", label: "Users" }, { value: "roles", label: "Roles & permissions" }]} />
            {tab === "users" ? <UsersTab /> : <RolesTab />}
        </>
    );
}
