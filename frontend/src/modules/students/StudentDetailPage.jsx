import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Donut, PercentBars } from "../../components/Charts";
import CredentialsNotice from "../../components/CredentialsNotice";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, StatusBadge } from "../../components/ui";
import StudentForm from "./StudentForm";
import { formToPayload, studentToForm } from "./studentFormUtils";
import { fmtDate, fmtDateTime } from "../../utils/format";

function GuardianModal({ open, studentId, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState({ fullName: "", email: "", phone: "", relation: "" });
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            const r = await api.post(`/students/${studentId}/guardians`, f);
            onDone({ email: f.email, temporaryPassword: r.temporaryPassword });
            setF({ fullName: "", email: "", phone: "", relation: "" });
            onClose();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="Link parent / guardian account"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.fullName || !f.email} onClick={save}>
                        Link parent
                    </Button>
                </>
            }
        >
            <div className="form-grid">
                <Field label="Full name"><Input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
                <Field label="Relation"><Input value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} placeholder="Father / Mother / Guardian" /></Field>
                <Field label="Email (login)"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
                <Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
            </div>
            <p className="subtle mt-2">If an account with this email exists it is linked; otherwise a parent account is created.</p>
        </Modal>
    );
}

export default function StudentDetailPage() {
    const { id } = useParams();
    const { can } = useAuth();
    const toast = useToast();
    const state = useApi(`/students/${id}`);
    const summary = useApi(can("attendance.read_all") ? `/attendance/students/${id}/summary` : null);
    const history = useApi(can("attendance.read_all") ? `/attendance/students/${id}/history` : null);
    const [editing, setEditing] = useState(false);
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [guardianOpen, setGuardianOpen] = useState(false);
    const [creds, setCreds] = useState(null);
    const [confirmReset, setConfirmReset] = useState(false);
    const manage = can("students.manage");

    const save = async () => {
        setBusy(true);
        try {
            const payload = formToPayload(form, { partial: true });
            await api.patch(`/students/${id}`, payload);
            toast.success("Student updated");
            setEditing(false);
            state.reload();
        } catch (e) {
            toast.apiError(e, "Update failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Async state={state}>
            {(s) => (
                <>
                    <PageHeader
                        back={<Link to="/students" className="subtle">← Students</Link>}
                        title={s.full_name}
                        subtitle={`${s.student_code} · ${s.course_name}${s.section_label ? ` · ${s.section_label}` : ""}`}
                        actions={
                            manage && (
                                <Button
                                    icon="edit"
                                    onClick={() => {
                                        setForm(studentToForm(s));
                                        setEditing(true);
                                    }}
                                >
                                    Edit
                                </Button>
                            )
                        }
                    />
                    <div className="grid grid-3">
                        <Card title="Profile" className="span-2">
                            <dl className="kv">
                                <dt>Status</dt><dd><StatusBadge status={s.status} /></dd>
                                <dt>Email</dt><dd>{s.email}</dd>
                                <dt>Phone</dt><dd>{s.phone || "—"}</dd>
                                <dt>Admission no.</dt><dd className="mono">{s.admission_no}</dd>
                                <dt>Admitted</dt><dd>{fmtDate(s.admission_date)}</dd>
                                <dt>Date of birth</dt><dd>{fmtDate(s.date_of_birth)}</dd>
                                <dt>Gender</dt><dd style={{ textTransform: "capitalize" }}>{s.gender || "—"}</dd>
                                <dt>Department</dt><dd>{s.department_name}</dd>
                                <dt>Academic year</dt><dd>{s.academic_year_name || "—"}</dd>
                                <dt>Guardian</dt><dd>{[s.guardian_name, s.guardian_relation, s.guardian_phone].filter(Boolean).join(" · ") || "—"}</dd>
                                <dt>Address</dt><dd>{s.address || "—"}</dd>
                            </dl>
                        </Card>
                        <div className="stack">
                            <Card title="Attendance">
                                {summary.data ? (
                                    <div className="row" style={{ gap: 16 }}>
                                        <Donut percent={summary.data.overall.percent} threshold={summary.data.threshold} size={100} />
                                        <div>
                                            {summary.data.overall.attended}/{summary.data.overall.total} classes
                                            <div className="subtle">Required {summary.data.threshold}%</div>
                                        </div>
                                    </div>
                                ) : (
                                    <p className="muted">—</p>
                                )}
                            </Card>
                            <Card title="Face verification">
                                <p className="mb-1">{s.face_registered ? <Badge tone="success">Registered</Badge> : <Badge>Not registered</Badge>}</p>
                                {can("attendance.face_admin") && (
                                    <>
                                        <p className="subtle mb-1">Resetting deletes the stored face data and lets the student register again.</p>
                                        <Button size="sm" onClick={() => setConfirmReset(true)}>
                                            Reset face registration
                                        </Button>
                                    </>
                                )}
                            </Card>
                        </div>
                    </div>
                    <div className="grid grid-2 mt-2">
                        <Card title="Parents / guardians (portal access)" flush actions={manage && <Button size="sm" icon="plus" onClick={() => setGuardianOpen(true)}>Link parent</Button>}>
                            <DataTable
                                rowKey="user_id"
                                rows={s.guardians}
                                empty={<EmptyState icon="users" title="No parent account linked" />}
                                columns={[
                                    { key: "full_name", label: "Name" },
                                    { key: "relation", label: "Relation" },
                                    { key: "email", label: "Email" },
                                    {
                                        key: "x",
                                        label: "",
                                        render: (g) =>
                                            manage && (
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    icon="trash"
                                                    aria-label="Unlink"
                                                    onClick={async () => {
                                                        await api.del(`/students/${id}/guardians/${g.user_id}`).catch((e) => toast.apiError(e));
                                                        state.reload();
                                                    }}
                                                />
                                            ),
                                    },
                                ]}
                            />
                        </Card>
                        {summary.data && (
                            <Card title="Subject-wise attendance">
                                {summary.data.subjects.length ? (
                                    <PercentBars threshold={summary.data.threshold} items={summary.data.subjects.map((x) => ({ label: x.subject_code, percent: x.percent, hint: x.subject_name }))} />
                                ) : (
                                    <EmptyState title="No attendance yet" />
                                )}
                            </Card>
                        )}
                    </div>
                    {history.data && (
                        <Card title="Recent attendance" flush className="mt-2">
                            <DataTable
                                rows={history.data.slice(0, 30)}
                                empty={<EmptyState title="No records" />}
                                columns={[
                                    { key: "started_at", label: "Date", render: (r) => fmtDateTime(r.started_at) },
                                    { key: "subject_code", label: "Subject" },
                                    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                    { key: "method", label: "Method", render: (r) => <span className="subtle">{r.method}</span> },
                                    { key: "correction_reason", label: "Note", render: (r) => r.correction_reason || "" },
                                ]}
                            />
                        </Card>
                    )}
                    <Modal
                        open={editing}
                        wide
                        title="Edit student"
                        onClose={() => setEditing(false)}
                        footer={
                            <>
                                <Button onClick={() => setEditing(false)}>Cancel</Button>
                                <Button variant="primary" loading={busy} onClick={save}>
                                    Save changes
                                </Button>
                            </>
                        }
                    >
                        {form && <StudentForm value={form} onChange={setForm} editing />}
                    </Modal>
                    <GuardianModal open={guardianOpen} studentId={id} onClose={() => setGuardianOpen(false)} onDone={(c) => { state.reload(); if (c.temporaryPassword) setCreds(c); }} />
                    <CredentialsNotice creds={creds} onClose={() => setCreds(null)} />
                    <ConfirmDialog
                        open={confirmReset}
                        title="Reset face registration?"
                        message="The student's face data will be deleted. They must register again before marking attendance by face."
                        confirmLabel="Reset"
                        danger
                        onClose={() => setConfirmReset(false)}
                        onConfirm={async () => {
                            await api.post(`/attendance/face/${id}/reset`).catch((e) => toast.apiError(e));
                            toast.success("Face registration reset");
                            state.reload();
                        }}
                    />
                </>
            )}
        </Async>
    );
}
