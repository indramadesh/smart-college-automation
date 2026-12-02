// Printable certificate with institution header, serial, signature line and verification QR.
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Button, Card, DataTable, Field, Modal, PageHeader, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { CertStatus } from "./DocBadges";

function RevokeModal({ cert, onClose, onDone }) {
    const toast = useToast();
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            await api.post(`/documents/certificates/${cert.id}/revoke`, { reason });
            toast.success("Certificate revoked", "Verification now shows it as revoked.");
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`Revoke ${cert.serial_no}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="danger" loading={busy} disabled={reason.trim().length < 5} onClick={run}>
                        Revoke
                    </Button>
                </>
            }
        >
            <Field label="Reason (recorded in the audit log and sent to the student)">
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
        </Modal>
    );
}

export function CertificateSheet({ cert }) {
    const inst = cert.institution || {};
    return (
        <div className="printable card" style={{ maxWidth: 820, margin: "0 auto", padding: "48px 56px", fontFamily: "Georgia, 'Times New Roman', serif", position: "relative" }}>
            {cert.status === "revoked" && (
                <div style={{ position: "absolute", top: "40%", left: 0, right: 0, textAlign: "center", fontSize: 72, color: "rgba(200,0,0,0.18)", transform: "rotate(-18deg)", fontWeight: 700, pointerEvents: "none" }}>REVOKED</div>
            )}
            <div style={{ textAlign: "center", borderBottom: "2px solid #333", paddingBottom: 12 }}>
                <h1 style={{ margin: 0, fontSize: 28, letterSpacing: 1 }}>{inst.name}</h1>
                {inst.address && <div style={{ fontSize: 14 }}>{inst.address}</div>}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginTop: 12 }}>
                <span>
                    Serial No: <strong>{cert.serial_no}</strong>
                </span>
                <span>Date: {fmtDate(cert.issued_at)}</span>
            </div>
            <h2 style={{ textAlign: "center", margin: "28px 0 20px", textDecoration: "underline", letterSpacing: 2 }}>{cert.title}</h2>
            <div style={{ fontSize: 17, lineHeight: 1.8, whiteSpace: "pre-wrap", textAlign: "justify", minHeight: 180 }}>{cert.body}</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: 56 }}>
                <div style={{ textAlign: "center", fontSize: 11 }}>
                    <img src={cert.qr} alt="Verification QR code" style={{ width: 110, height: 110 }} />
                    <div>Verify at {cert.verify_url.replace(/^https?:\/\//, "")}</div>
                </div>
                <div style={{ textAlign: "center", minWidth: 220 }}>
                    <div style={{ borderTop: "1px solid #333", paddingTop: 6 }}>Principal / Authorised Signatory</div>
                    <div style={{ fontSize: 12 }}>(Seal)</div>
                </div>
            </div>
        </div>
    );
}

export default function CertificatePage() {
    const { id } = useParams();
    const { can } = useAuth();
    const state = useApi(`/documents/certificates/${id}`);
    const prints = useApi(can("documents.process", "documents.manage") ? `/documents/certificates/${id}/prints` : null);
    const [revoking, setRevoking] = useState(false);
    const print = async () => {
        await api.post(`/documents/certificates/${id}/print`, { action: "print" }).catch(() => {});
        window.print();
        prints.reload();
    };
    return (
        <>
            <PageHeader
                title="Certificate"
                back={
                    <Link to="/documents?tab=certificates" className="subtle">
                        ← Certificates
                    </Link>
                }
                actions={
                    state.data && (
                        <>
                            <CertStatus status={state.data.status} />
                            {state.data.can_revoke && (
                                <Button variant="danger" icon="x" onClick={() => setRevoking(true)}>
                                    Revoke
                                </Button>
                            )}
                            <Button variant="primary" icon="printer" onClick={print}>
                                Print
                            </Button>
                        </>
                    )
                }
            />
            <Async state={state}>
                {(c) => (
                    <div className="stack">
                        {c.status === "revoked" && (
                            <div className="alert">
                                Revoked on {fmtDate(c.revoked_at)}: {c.revoke_reason}
                            </div>
                        )}
                        <CertificateSheet cert={c} />
                        {prints.data && (
                            <Card title="Print history" flush>
                                <DataTable
                                    rows={prints.data}
                                    columns={[
                                        { key: "created_at", label: "When", render: (p) => fmtDateTime(p.created_at) },
                                        { key: "user_name", label: "By", render: (p) => `${p.user_name || "—"} (${p.email || ""})` },
                                        { key: "action", label: "Action" },
                                    ]}
                                />
                            </Card>
                        )}
                        {revoking && (
                            <RevokeModal
                                cert={c}
                                onClose={() => setRevoking(false)}
                                onDone={() => {
                                    setRevoking(false);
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
