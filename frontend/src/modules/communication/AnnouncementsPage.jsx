import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Select, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";

const ROLE_OPTIONS = ["student", "parent", "faculty", "hod", "admin", "principal"].map((r) => ({ value: r, label: r }));

function ComposeModal({ open, onClose, onDone }) {
    const { user, hasRole } = useAuth();
    const toast = useToast();
    const broad = hasRole("super_admin", "admin", "principal");
    const [f, setF] = useState({ title: "", body: "", audience: broad ? "all" : "section", audienceRef: "", priority: "normal" });
    const [busy, setBusy] = useState(false);
    const depts = useApi(open && (broad || hasRole("hod")) ? "/academics/departments" : null);
    const sections = useApi(open ? (broad || hasRole("hod") ? "/academics/sections" : `/academics/allocations?facultyId=${user.faculty?.id || 0}`) : null);
    const sectionOpts = [...new Map((sections.data || []).map((s) => [s.section_id ?? s.id, { value: s.section_id ?? s.id, label: s.section_label ?? s.label }])).values()];

    const send = async () => {
        setBusy(true);
        try {
            await api.post("/communication/announcements", { ...f, audienceRef: f.audience === "all" ? undefined : String(f.audienceRef) });
            toast.success("Announcement published", "Recipients have been notified.");
            setF({ ...f, title: "", body: "" });
            onDone();
            onClose();
        } catch (e) {
            toast.apiError(e, "Could not publish");
        } finally {
            setBusy(false);
        }
    };
    const audiences = [
        ...(broad ? [{ value: "all", label: "Everyone" }, { value: "role", label: "A role" }] : []),
        ...(broad || hasRole("hod") ? [{ value: "department", label: "A department" }] : []),
        { value: "section", label: "A class / section" },
    ];
    return (
        <Modal
            open={open}
            title="New announcement"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="send" loading={busy} disabled={!f.title || !f.body || (f.audience !== "all" && !f.audienceRef)} onClick={send}>
                        Publish
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
                <Field label="Message"><Textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
                <div className="form-grid">
                    <Field label="Send to">
                        <Select value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value, audienceRef: "" })} options={audiences} />
                    </Field>
                    {f.audience === "role" && (
                        <Field label="Role"><Select value={f.audienceRef} placeholder="Select…" onChange={(e) => setF({ ...f, audienceRef: e.target.value })} options={ROLE_OPTIONS} /></Field>
                    )}
                    {f.audience === "department" && (
                        <Field label="Department"><Select value={f.audienceRef} placeholder="Select…" onChange={(e) => setF({ ...f, audienceRef: e.target.value })} options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} /></Field>
                    )}
                    {f.audience === "section" && (
                        <Field label="Section"><Select value={f.audienceRef} placeholder="Select…" onChange={(e) => setF({ ...f, audienceRef: e.target.value })} options={sectionOpts} /></Field>
                    )}
                    <Field label="Priority">
                        <Select
                            value={f.priority}
                            onChange={(e) => setF({ ...f, priority: e.target.value })}
                            options={[{ value: "normal", label: "Normal" }, { value: "important", label: "Important" }, ...(broad ? [{ value: "emergency", label: "Emergency" }] : [])]}
                        />
                    </Field>
                </div>
            </div>
        </Modal>
    );
}

export default function AnnouncementsPage() {
    const { can, user, hasRole } = useAuth();
    const toast = useToast();
    const list = useApi("/communication/announcements");
    const [compose, setCompose] = useState(false);
    const [deleting, setDeleting] = useState(null);
    const broad = hasRole("super_admin", "admin", "principal");
    return (
        <>
            <PageHeader
                title="Announcements"
                subtitle="College, department and class notices"
                actions={can("communication.announce") && <Button variant="primary" icon="megaphone" onClick={() => setCompose(true)}>New announcement</Button>}
            />
            <Async state={list} empty={<Card><EmptyState icon="megaphone" title="No announcements" /></Card>}>
                {(rows) => (
                    <div className="stack">
                        {rows.map((a) => (
                            <Card key={a.id}>
                                <div className="row between" style={{ alignItems: "flex-start" }}>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div className="row mb-1">
                                            {a.priority !== "normal" && <Badge tone={a.priority === "emergency" ? "danger" : "warning"}>{a.priority}</Badge>}
                                            <Badge>{a.audience === "all" ? "Everyone" : `${a.audience}: ${a.audience_label || a.audience_ref}`}</Badge>
                                        </div>
                                        <h2>{a.title}</h2>
                                        <p className="mt-1" style={{ whiteSpace: "pre-wrap" }}>{a.body}</p>
                                        <p className="subtle mt-1">
                                            <Icon name="user" size={13} /> {a.created_by_name} · {fmtDateTime(a.created_at)}
                                        </p>
                                    </div>
                                    {(a.created_by === user.id || broad) && can("communication.announce") && (
                                        <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => setDeleting(a)} />
                                    )}
                                </div>
                            </Card>
                        ))}
                    </div>
                )}
            </Async>
            <ComposeModal open={compose} onClose={() => setCompose(false)} onDone={list.reload} />
            <ConfirmDialog
                open={!!deleting}
                danger
                title="Delete announcement?"
                message={`"${deleting?.title}" will be removed for everyone.`}
                confirmLabel="Delete"
                onClose={() => setDeleting(null)}
                onConfirm={async () => {
                    await api.del(`/communication/announcements/${deleting.id}`).catch((e) => toast.apiError(e));
                    list.reload();
                }}
            />
        </>
    );
}
