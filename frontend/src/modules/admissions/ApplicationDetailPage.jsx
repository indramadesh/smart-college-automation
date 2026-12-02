// Application review + enrollment. Route: /admissions/applications/:id
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download } from "../../services/api";
import { Async, Button, Card, Field, Input, Modal, PageHeader, Select, StatusBadge, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";

const DOCS = [
    ["photo", "Photo"],
    ["marksheet", "Marksheet"],
    ["dob_proof", "Date of birth proof"],
    ["id_proof", "ID proof"],
    ["transfer_certificate", "Transfer certificate"],
];

function EnrollModal({ app, open, onClose, onDone }) {
    const toast = useToast();
    const sections = useApi(open ? `/academics/sections?courseId=${app.course_id}` : null);
    const [v, setV] = useState({ sectionId: "", admissionNo: "", createParentAccount: !!app.guardian_email });
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        setBusy(true);
        try {
            const r = await api.post(`/admissions/applications/${app.id}/enroll`, {
                sectionId: v.sectionId ? Number(v.sectionId) : null,
                ...(v.admissionNo ? { admissionNo: v.admissionNo } : {}),
                createParentAccount: v.createParentAccount,
            });
            onDone(r);
        } catch (e) {
            toast.apiError(e, "Enrollment failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title={`Enroll ${app.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="students" loading={busy} onClick={submit}>Enroll student</Button>
                </>
            }
        >
            <div className="stack">
                <p className="muted">Creates the student login and record for {app.course_name}. The temporary password is shown once.</p>
                <Field label="Section / class">
                    <Select
                        value={v.sectionId}
                        onChange={(e) => setV({ ...v, sectionId: e.target.value })}
                        placeholder="Assign later"
                        options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))}
                    />
                </Field>
                <Field label="Admission number" hint={`Defaults to ${app.application_no}`}>
                    <Input value={v.admissionNo} onChange={(e) => setV({ ...v, admissionNo: e.target.value })} />
                </Field>
                <label className="checkbox">
                    <input type="checkbox" disabled={!app.guardian_email} checked={v.createParentAccount} onChange={(e) => setV({ ...v, createParentAccount: e.target.checked })} />
                    <span>Create / link parent login {app.guardian_email ? `(${app.guardian_email})` : "(no guardian email given)"}</span>
                </label>
            </div>
        </Modal>
    );
}

function CredentialsModal({ creds, onClose }) {
    if (!creds) return null;
    return (
        <Modal open title="Student enrolled" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
            <div className="stack">
                <p>Share these sign-in details securely. Temporary passwords are shown only once and must be changed at first login.</p>
                <dl className="kv">
                    <dt>Student ID</dt><dd className="mono">{creds.studentCode}</dd>
                    <dt>Student email</dt><dd>{creds.email}</dd>
                    <dt>Temporary password</dt><dd><code style={{ fontSize: 15 }}>{creds.temporaryPassword || "(set manually)"}</code></dd>
                </dl>
                {creds.parent?.error && <div className="alert warning">{creds.parent.error}</div>}
                {creds.parent && !creds.parent.error && (
                    <dl className="kv">
                        <dt>Parent email</dt><dd>{creds.parent.email}</dd>
                        <dt>Parent password</dt>
                        <dd>{creds.parent.temporaryPassword ? <code style={{ fontSize: 15 }}>{creds.parent.temporaryPassword}</code> : "Existing account linked"}</dd>
                    </dl>
                )}
            </div>
        </Modal>
    );
}

function Detail({ app, reload }) {
    const { can } = useAuth();
    const toast = useToast();
    const canManage = can("admissions.manage");
    const [status, setStatus] = useState("");
    const [remarks, setRemarks] = useState("");
    const [busy, setBusy] = useState(false);
    const [enrollOpen, setEnrollOpen] = useState(false);
    const [creds, setCreds] = useState(null);
    const verified = app.docs_verified || {};

    const changeStatus = async () => {
        setBusy(true);
        try {
            await api.patch(`/admissions/applications/${app.id}/status`, { status, ...(remarks ? { remarks } : {}) });
            toast.success("Status updated", status.replace(/_/g, " "));
            setStatus("");
            setRemarks("");
            reload();
        } catch (e) {
            toast.apiError(e, "Could not update status");
        } finally {
            setBusy(false);
        }
    };
    const toggleDoc = async (key, checked) => {
        try {
            await api.patch(`/admissions/applications/${app.id}/verification`, { [key]: checked });
            reload();
        } catch (e) {
            toast.apiError(e, "Could not save verification");
        }
    };
    const getDoc = (kind) => download(`/admissions/applications/${app.id}/documents/${kind}`, kind).catch((e) => toast.apiError(e, "Download failed"));

    return (
        <div className="stack">
            <PageHeader
                back={<Link to="/admissions" className="subtle">← Admissions</Link>}
                title={app.full_name}
                subtitle={`${app.application_no} · ${app.course_name} · submitted ${fmtDate(app.created_at)}`}
                actions={
                    <>
                        <StatusBadge status={app.status} />
                        {app.status === "approved" && can("admissions.enroll") && (
                            <Button variant="primary" icon="students" onClick={() => setEnrollOpen(true)}>Enroll</Button>
                        )}
                        {app.student_id && <Link className="btn" to={`/students/${app.student_id}`}>Student {app.student_code}</Link>}
                    </>
                }
            />
            <div className="grid grid-2">
                <Card title="Applicant">
                    <dl className="kv">
                        <dt>Date of birth</dt><dd>{fmtDate(app.date_of_birth)}</dd>
                        <dt>Gender</dt><dd>{app.gender}</dd>
                        <dt>Email</dt><dd>{app.email}</dd>
                        <dt>Phone</dt><dd>{app.phone}</dd>
                        <dt>Address</dt><dd>{app.address}</dd>
                        <dt>Guardian</dt><dd>{app.guardian_name}{app.guardian_relation ? ` (${app.guardian_relation})` : ""}</dd>
                        <dt>Guardian phone</dt><dd>{app.guardian_phone}</dd>
                        <dt>Guardian email</dt><dd>{app.guardian_email || "—"}</dd>
                    </dl>
                </Card>
                <Card title="Academic">
                    <dl className="kv">
                        <dt>Course</dt><dd>{app.course_name} ({app.department_name})</dd>
                        <dt>Previous school</dt><dd>{app.previous_school}</dd>
                        <dt>Board</dt><dd>{app.previous_board}</dd>
                        <dt>Marks</dt><dd><strong>{app.marks_percent}%</strong></dd>
                        <dt>Remarks</dt><dd>{app.remarks || "—"}</dd>
                        <dt>Reviewed by</dt><dd>{app.reviewed_by_name ? `${app.reviewed_by_name}, ${fmtDateTime(app.reviewed_at)}` : "—"}</dd>
                    </dl>
                </Card>
                <Card title="Documents & verification">
                    <div className="stack">
                        <div className="row">
                            <Button size="sm" icon="download" disabled={!app.has_photo} onClick={() => getDoc("photo")}>Photo</Button>
                            <Button size="sm" icon="download" disabled={!app.has_marksheet} onClick={() => getDoc("marksheet")}>Marksheet</Button>
                        </div>
                        {DOCS.map(([key, label]) => (
                            <label key={key} className="checkbox">
                                <input type="checkbox" disabled={!canManage} checked={!!verified[key]} onChange={(e) => toggleDoc(key, e.target.checked)} />
                                <span>{label} verified</span>
                            </label>
                        ))}
                    </div>
                </Card>
                <Card title="Workflow">
                    <div className="stack">
                        {canManage && app.allowed_transitions?.length > 0 ? (
                            <>
                                <Field label="Move to">
                                    <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="Select…" options={app.allowed_transitions.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))} />
                                </Field>
                                <Field label="Remarks" hint={status === "rejected" ? "Required when rejecting; visible to the applicant" : "Visible to the applicant"}>
                                    <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                                </Field>
                                <div className="row"><Button variant="primary" disabled={!status} loading={busy} onClick={changeStatus}>Update status</Button></div>
                            </>
                        ) : (
                            <p className="muted">No status changes available.</p>
                        )}
                        <h3 style={{ fontSize: 14 }}>History</h3>
                        <ul className="list">
                            {app.history.map((h, i) => (
                                <li key={i} className="list-item">
                                    <div>
                                        <StatusBadge status={h.to_status} /> <span className="subtle">{fmtDateTime(h.created_at)} {h.changed_by_name ? `· ${h.changed_by_name}` : ""}</span>
                                        {h.remarks && <div className="subtle">{h.remarks}</div>}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </div>
                </Card>
            </div>
            {enrollOpen && (
                <EnrollModal
                    app={app}
                    open
                    onClose={() => setEnrollOpen(false)}
                    onDone={(r) => {
                        setEnrollOpen(false);
                        setCreds(r);
                        reload();
                    }}
                />
            )}
            <CredentialsModal creds={creds} onClose={() => setCreds(null)} />
        </div>
    );
}

export default function ApplicationDetailPage() {
    const { id } = useParams();
    const state = useApi(`/admissions/applications/${id}`);
    return <Async state={state}>{(app) => <Detail app={app} reload={state.reload} />}</Async>;
}
