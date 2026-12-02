// Digital ID card with rotating QR pass. Route: /id-card
import { useEffect, useState } from "react";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Badge, Button, PageHeader } from "../../components/ui";
import { fmtDate } from "../../utils/format";

function RotatingPass() {
    const [pass, setPass] = useState(null);
    const [error, setError] = useState("");
    const [left, setLeft] = useState(null);

    useEffect(() => {
        let alive = true;
        let refreshAt = 0;
        const load = () =>
            api
                .get("/idcard/me/pass")
                .then((p) => {
                    if (!alive) return;
                    setPass(p);
                    setError("");
                    refreshAt = Date.now() + (p.refreshSeconds || 60) * 1000;
                })
                .catch((e) => alive && setError(e.message));
        load();
        const timer = setInterval(() => {
            const remaining = Math.max(0, Math.round((refreshAt - Date.now()) / 1000));
            setLeft(remaining);
            if (refreshAt && remaining <= 0) {
                refreshAt = Date.now() + 10000; // avoid duplicate loads while waiting
                load();
            }
        }, 1000);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, []);

    if (error) return <p className="subtle">{error}</p>;
    if (!pass) return <span className="spinner" />;
    return (
        <div style={{ textAlign: "center" }}>
            <img src={pass.image} alt="Personal QR pass" width={180} height={180} style={{ background: "#fff", padding: 6, borderRadius: 8 }} />
            <div className="subtle">{left != null ? `Refreshes in ${left}s` : "Live pass"} · library & event pass</div>
        </div>
    );
}

export default function IdCardPage() {
    const card = useApi("/idcard/me");
    return (
        <div className="stack">
            <PageHeader
                title="My ID card"
                subtitle="Show this card at the gate, library or events. The QR changes every minute."
                actions={<Button icon="printer" onClick={() => window.print()}>Print</Button>}
            />
            <Async state={card}>
                {(c) => (
                    <div className="printable" style={{ maxWidth: 420, margin: "0 auto", width: "100%" }}>
                        <div className="card" style={{ overflow: "hidden" }}>
                            <div style={{ background: "var(--primary, #2563eb)", color: "#fff", padding: "12px 16px" }}>
                                <strong style={{ fontSize: 16 }}>{c.institutionName}</strong>
                                <div style={{ fontSize: 12, opacity: 0.85 }}>Identity card {c.academicYear ? `· ${c.academicYear}` : ""}</div>
                            </div>
                            <div className="card-body stack" style={{ alignItems: "center", textAlign: "center" }}>
                                <div className="avatar" style={{ width: 84, height: 84, fontSize: 30, borderRadius: "50%", display: "grid", placeItems: "center" }}>{c.initials}</div>
                                <div>
                                    <h2 style={{ margin: 0 }}>{c.fullName}</h2>
                                    <div className="muted">{c.designation || c.roleLabel}</div>
                                    {!c.isActive && <Badge tone="danger">inactive</Badge>}
                                </div>
                                <dl className="kv" style={{ textAlign: "left", width: "100%" }}>
                                    <dt>ID</dt><dd className="mono">{c.idCode}</dd>
                                    <dt>Role</dt><dd>{c.roleLabel || c.kind}</dd>
                                    {c.department && (<><dt>Department</dt><dd>{c.department}</dd></>)}
                                    {c.section && (<><dt>Class</dt><dd>{c.section}</dd></>)}
                                    {c.bloodGroup && (<><dt>Blood group</dt><dd>{c.bloodGroup}</dd></>)}
                                    {c.emergencyContact && (<><dt>Emergency</dt><dd>{c.emergencyContact.name} · {c.emergencyContact.phone}</dd></>)}
                                    <dt>Valid until</dt><dd>{fmtDate(c.validUntil)}</dd>
                                </dl>
                                <RotatingPass />
                            </div>
                        </div>
                    </div>
                )}
            </Async>
        </div>
    );
}
