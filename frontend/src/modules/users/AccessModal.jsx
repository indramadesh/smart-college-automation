// Per-person access: give one user a feature their role lacks, or take one away, without changing the role.
import { useMemo, useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Badge, Button, Input, Modal } from "../../components/ui";
import { roleLabel } from "../../utils/format";
import { groupPermissions, groupState } from "./permissionGroups";

const CHOICES = [
    { value: "", label: "As role" },
    { value: "grant", label: "Give" },
    { value: "deny", label: "Remove" },
];

function AccessEditor({ data, catalog, onClose, onSaved }) {
    const toast = useToast();
    const { can } = useAuth();
    const editable = can("roles.manage");
    const [choice, setChoice] = useState(() => Object.fromEntries(data.overrides.map((o) => [o.key, o.effect])));
    const [filter, setFilter] = useState("");
    const [busy, setBusy] = useState(false);
    const fromRole = useMemo(() => new Set(data.rolePermissions), [data.rolePermissions]);
    const effective = (k) => (choice[k] === "grant" ? true : choice[k] === "deny" ? false : fromRole.has(k));
    const groups = useMemo(() => groupPermissions(catalog), [catalog]);
    const q = filter.trim().toLowerCase();
    const shown = groups
        .map((g) => ({ ...g, perms: q ? g.perms.filter((p) => `${g.name} ${p.description} ${p.key}`.toLowerCase().includes(q)) : g.perms }))
        .filter((g) => g.perms.length);
    const changes = Object.values(choice).filter(Boolean).length;

    const setGroup = (g, value) => {
        const next = { ...choice };
        for (const p of g.perms) {
            // Only record an override where it differs from the role.
            if (value === "grant") next[p.key] = fromRole.has(p.key) ? "" : "grant";
            else if (value === "deny") next[p.key] = fromRole.has(p.key) ? "deny" : "";
            else next[p.key] = "";
        }
        setChoice(next);
    };

    const save = async () => {
        setBusy(true);
        try {
            const grants = Object.keys(choice).filter((k) => choice[k] === "grant" && !fromRole.has(k));
            const denies = Object.keys(choice).filter((k) => choice[k] === "deny" && fromRole.has(k));
            await api.put(`/users/${data.user.id}/access`, { grants, denies });
            toast.success("Access updated", `${data.user.full_name}'s changes apply immediately.`);
            onSaved();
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
            wide
            title={`Access — ${data.user.full_name}`}
            onClose={onClose}
            footer={
                <>
                    {editable && changes > 0 && (
                        <Button variant="ghost" style={{ marginRight: "auto" }} onClick={() => setChoice({})}>
                            Clear personal changes
                        </Button>
                    )}
                    <Button onClick={onClose}>Close</Button>
                    {editable && (
                        <Button variant="primary" loading={busy} onClick={save}>
                            Save access
                        </Button>
                    )}
                </>
            }
        >
            <div className="stack">
                <div className="alert info">
                    <span>
                        Role: <strong>{roleLabel(data.user.roles)}</strong>. Leave a feature on <em>As role</em> to follow the role, or choose <em>Give</em> /{" "}
                        <em>Remove</em> for this person only. {changes > 0 && <strong>{changes} personal change(s).</strong>}
                    </span>
                </div>
                {!editable && <div className="alert warning">Only a super administrator can change access.</div>}
                <Input placeholder="Search features… (e.g. wallet, timetable, library)" value={filter} onChange={(e) => setFilter(e.target.value)} />
                {shown.map((g) => {
                    const st = groupState(g, effective);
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
                                        <Button size="sm" variant="ghost" onClick={() => setGroup(g, "grant")}>Give all</Button>
                                        <Button size="sm" variant="ghost" onClick={() => setGroup(g, "deny")}>Remove all</Button>
                                        <Button size="sm" variant="ghost" onClick={() => setGroup(g, "")}>As role</Button>
                                    </div>
                                )}
                            </div>
                            <div className="table-wrap">
                                <table className="table">
                                    <tbody>
                                        {g.perms.map((p) => {
                                            const c = choice[p.key] || "";
                                            const on = effective(p.key);
                                            return (
                                                <tr key={p.key}>
                                                    <td>
                                                        {p.description}
                                                        <div className="subtle mono">{p.key}</div>
                                                    </td>
                                                    <td style={{ width: 120 }}>
                                                        <span className="subtle">Role: {fromRole.has(p.key) ? "yes" : "no"}</span>
                                                    </td>
                                                    <td style={{ width: 230 }}>
                                                        <div className="row" style={{ gap: 4 }} role="radiogroup" aria-label={p.description}>
                                                            {CHOICES.map((o) => (
                                                                <Button
                                                                    key={o.value}
                                                                    size="sm"
                                                                    variant={c === o.value ? "primary" : ""}
                                                                    disabled={!editable}
                                                                    aria-pressed={c === o.value}
                                                                    onClick={() => setChoice({ ...choice, [p.key]: o.value })}
                                                                >
                                                                    {o.label}
                                                                </Button>
                                                            ))}
                                                        </div>
                                                    </td>
                                                    <td style={{ width: 90 }}>
                                                        <Badge tone={on ? "success" : ""}>{on ? "has it" : "no"}</Badge>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    );
                })}
            </div>
        </Modal>
    );
}

export default function AccessModal({ user, onClose, onSaved }) {
    const data = useApi(user ? `/users/${user.id}/access` : null);
    const catalog = useApi(user ? "/roles/permissions" : null);
    if (!user) return null;
    if (!data.data || !catalog.data) {
        return (
            <Modal open title={`Access — ${user.full_name}`} onClose={onClose}>
                <Async state={data.data ? catalog : data}>{() => null}</Async>
            </Modal>
        );
    }
    return <AccessEditor data={data.data} catalog={catalog.data} onClose={onClose} onSaved={onSaved} />;
}
