import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Async, Button, Card, DataTable, EmptyState, Field, Input, Modal, Pagination, Select, Textarea } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { RequestStatus } from "./DocBadges";
import { REQUEST_STATUS, rupees } from "./docsConstants";

function NewRequestModal({ open, onClose, onDone }) {
    const toast = useToast();
    const types = useApi(open ? "/documents/types" : null);
    const students = useApi(open ? "/documents/my-students" : null);
    const [form, setForm] = useState({ typeId: "", purpose: "", details: "", studentId: "" });
    const [busy, setBusy] = useState(false);
    const type = types.data?.find((t) => String(t.id) === String(form.typeId));
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const submit = async () => {
        setBusy(true);
        try {
            const body = { typeId: Number(form.typeId), purpose: form.purpose };
            if (form.details.trim()) body.details = form.details;
            if (form.studentId) body.studentId = Number(form.studentId);
            const r = await api.post("/documents/requests", body);
            toast.success("Request submitted", `${type?.name} — you will be notified at each step`);
            setForm({ typeId: "", purpose: "", details: "", studentId: "" });
            onDone(r);
        } catch (e) {
            toast.apiError(e, "Could not submit request");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="Request a certificate"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="send" loading={busy} disabled={!form.typeId || form.purpose.trim().length < 3} onClick={submit}>
                        Submit request
                    </Button>
                </>
            }
        >
            <div className="stack">
                {students.data?.length > 1 && (
                    <Field label="Student">
                        <Select value={form.studentId} onChange={set("studentId")} placeholder="Choose…" options={students.data.map((s) => ({ value: s.id, label: `${s.full_name} (${s.student_code})` }))} />
                    </Field>
                )}
                <Field label="Certificate">
                    <Select value={form.typeId} onChange={set("typeId")} placeholder="Choose a certificate…" options={(types.data || []).map((t) => ({ value: t.id, label: t.name }))} />
                </Field>
                {type && (
                    <div className="alert">
                        {type.requires_hod ? "Needs HOD approval, then office processing." : "Processed directly by the office."} Fee: {type.fee_paise ? rupees(type.fee_paise) : "none"} (pay at the office counter).
                    </div>
                )}
                <Field label="Purpose" hint="Printed on the certificate, e.g. “opening a bank account”, “passport application”">
                    <Input value={form.purpose} onChange={set("purpose")} maxLength={500} />
                </Field>
                {type?.key === "custom" && (
                    <Field label="What should the certificate state?">
                        <Textarea value={form.details} onChange={set("details")} rows={4} maxLength={2000} />
                    </Field>
                )}
            </div>
        </Modal>
    );
}

/** mode: "mine" (requester), "queue" (waiting for my action), "all" (reviewers). */
export default function RequestsTab({ mode }) {
    const { can } = useAuth();
    const navigate = useNavigate();
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState("");
    const [search, setSearch] = useState("");
    const [showNew, setShowNew] = useState(false);
    const statusParam = mode === "mine" ? "mine" : mode === "queue" ? "pending" : status;
    const list = useApi(`/documents/requests${qs({ status: statusParam, search: mode === "mine" ? "" : search, page })}`, { paged: true });
    const reviewer = mode !== "mine";
    const columns = [
        { key: "created_at", label: "Requested", render: (r) => fmtDate(r.created_at) },
        reviewer && { key: "student_name", label: "Student", render: (r) => <><strong>{r.student_name}</strong><div className="subtle">{r.student_code} · {r.section_label || "—"}</div></> },
        { key: "type_name", label: "Certificate" },
        { key: "purpose", label: "Purpose", render: (r) => <span className="muted">{r.purpose}</span> },
        { key: "status", label: "Status", render: (r) => <RequestStatus status={r.status} /> },
        { key: "serial_no", label: "Serial", render: (r) => (r.serial_no ? <span className="mono">{r.serial_no}</span> : "—") },
    ].filter(Boolean);
    return (
        <Card
            title={mode === "mine" ? "Certificate requests" : mode === "queue" ? "Waiting for your action" : "All requests"}
            actions={
                <>
                    {mode === "all" && (
                        <>
                            <Input placeholder="Search student…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} style={{ width: 200 }} />
                            <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="All statuses" options={Object.entries(REQUEST_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
                        </>
                    )}
                    {mode === "mine" && can("documents.request") && (
                        <Button variant="primary" icon="plus" onClick={() => setShowNew(true)}>
                            New request
                        </Button>
                    )}
                </>
            }
            flush
        >
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            columns={columns}
                            rows={rows}
                            onRowClick={(r) => navigate(`/documents/requests/${r.id}`)}
                            empty={<EmptyState icon="certificate" title={mode === "queue" ? "Nothing waiting for you" : "No requests yet"}>{mode === "mine" ? "Request a bonafide, conduct, NOC or other certificate here." : null}</EmptyState>}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
            <NewRequestModal
                open={showNew}
                onClose={() => setShowNew(false)}
                onDone={(r) => {
                    setShowNew(false);
                    navigate(`/documents/requests/${r.id}`);
                }}
            />
        </Card>
    );
}
