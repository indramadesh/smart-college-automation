// One certificate request: details, workflow history and the actions this user may take.
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Button, Card, Field, Input, Modal, PageHeader, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import { RequestStatus } from "./DocBadges";
import { REQUEST_STATUS, rupees } from "./docsConstants";

const ACTION_LABELS = { approve: "Approve", reject: "Reject", issue: "Issue certificate", cancel: "Cancel request" };

function ActionModal({ request, action, onClose, onDone }) {
    const toast = useToast();
    const [remarks, setRemarks] = useState("");
    const [edit, setEdit] = useState(null); // { title, body } when editing text before issuing
    const [busy, setBusy] = useState(false);
    const preview = useApi(action === "issue" ? `/documents/requests/${request.id}/preview` : null);
    const needsRemarks = action === "reject";
    const run = async () => {
        setBusy(true);
        try {
            const body = { action };
            if (remarks.trim()) body.remarks = remarks.trim();
            if (edit) {
                body.titleOverride = edit.title;
                body.bodyOverride = edit.body;
            }
            const r = await api.post(`/documents/requests/${request.id}/action`, body);
            toast.success(`${ACTION_LABELS[action]}: done`, r.certificate ? `Serial ${r.certificate.serial_no}` : `Status: ${REQUEST_STATUS[r.status]?.label}`);
            onDone(r);
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            wide={action === "issue"}
            title={`${ACTION_LABELS[action]} — ${request.type_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Close</Button>
                    <Button variant={action === "reject" || action === "cancel" ? "danger" : "primary"} loading={busy} disabled={needsRemarks && remarks.trim().length < 3} onClick={run}>
                        {ACTION_LABELS[action]}
                    </Button>
                </>
            }
        >
            <div className="stack">
                {action === "issue" && (
                    <Async state={preview}>
                        {(p) =>
                            edit ? (
                                <>
                                    <Field label="Title">
                                        <Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                                    </Field>
                                    <Field label="Text" hint="Edits apply to this certificate only and are recorded in the audit log.">
                                        <Textarea rows={8} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
                                    </Field>
                                </>
                            ) : (
                                <div className="card">
                                    <div className="card-body">
                                        <h3 style={{ textAlign: "center" }}>{p.title}</h3>
                                        <p style={{ whiteSpace: "pre-wrap" }}>{p.body}</p>
                                        <Button size="sm" icon="edit" onClick={() => setEdit({ title: p.title, body: p.body })}>
                                            Edit text
                                        </Button>
                                    </div>
                                </div>
                            )
                        }
                    </Async>
                )}
                {action === "issue" && <p className="subtle">A serial number and a verification QR code are generated when you issue. The text is frozen at this point.</p>}
                <Field label={needsRemarks ? "Reason (sent to the student)" : "Remarks (optional)"}>
                    <Textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} />
                </Field>
            </div>
        </Modal>
    );
}

export default function RequestDetailPage() {
    const { id } = useParams();
    const state = useApi(`/documents/requests/${id}`);
    const [action, setAction] = useState(null);
    return (
        <>
            <PageHeader
                title="Certificate request"
                back={
                    <Link to="/documents" className="subtle">
                        ← Documents
                    </Link>
                }
            />
            <Async state={state}>
                {(r) => (
                    <div className="grid grid-2">
                        <Card
                            title={r.type_name}
                            actions={r.actions.map((a) => (
                                <Button key={a} size="sm" variant={a === "reject" || a === "cancel" ? "danger" : "primary"} onClick={() => setAction(a)}>
                                    {ACTION_LABELS[a]}
                                </Button>
                            ))}
                        >
                            <div className="kv">
                                <span>Status</span>
                                <span>
                                    <RequestStatus status={r.status} />
                                </span>
                                <span>Student</span>
                                <span>
                                    {r.student_name} ({r.student_code}) {r.section_label && `· ${r.section_label}`}
                                </span>
                                <span>Purpose</span>
                                <span>{r.purpose}</span>
                                {r.details && (
                                    <>
                                        <span>Details</span>
                                        <span style={{ whiteSpace: "pre-wrap" }}>{r.details}</span>
                                    </>
                                )}
                                <span>Requested by</span>
                                <span>
                                    {r.requested_by_name} · {fmtDateTime(r.created_at)}
                                </span>
                                <span>Approval route</span>
                                <span>{r.requires_hod ? "HOD → Office" : "Office"}</span>
                                <span>Fee</span>
                                <span>{r.fee_paise ? `${rupees(r.fee_paise)} (pay at the office)` : "None"}</span>
                                {r.certificate_id && (
                                    <>
                                        <span>Certificate</span>
                                        <span>
                                            <Link to={`/documents/certificates/${r.certificate_id}`}>
                                                <Icon name="certificate" size={14} /> {r.serial_no}
                                            </Link>{" "}
                                            {r.certificate_status === "revoked" && <span className="badge danger">Revoked</span>}
                                        </span>
                                    </>
                                )}
                            </div>
                        </Card>
                        <Card title="History" flush>
                            <ul className="list">
                                {r.history.map((h) => (
                                    <li key={h.id} className="list-item">
                                        <Icon name={h.to_status === "rejected" ? "x" : h.to_status === "issued" ? "certificate" : "check"} size={18} />
                                        <div style={{ flex: 1 }}>
                                            <strong>{REQUEST_STATUS[h.to_status]?.label || h.to_status}</strong>
                                            <div className="subtle">
                                                {h.actor_name || "System"} · {fmtDateTime(h.created_at)}
                                            </div>
                                            {h.remarks && <div className="muted">“{h.remarks}”</div>}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </Card>
                        {action && (
                            <ActionModal
                                request={r}
                                action={action}
                                onClose={() => setAction(null)}
                                onDone={() => {
                                    setAction(null);
                                    state.reload();
                                }}
                            />
                        )}
                    </div>
                )}
            </Async>
        </>
    );
}
