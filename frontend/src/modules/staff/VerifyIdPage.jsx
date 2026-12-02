// Security: scan and verify a personal ID pass; gate log. Route: /id-card/verify
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import Icon from "../../components/Icon";
import ScannerSheet from "../../components/ScannerSheet";
import { Async, Badge, Button, Card, DataTable, Field, Input, PageHeader, Pagination } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";

function Result({ r }) {
    if (!r) return <p className="muted">Scan a pass or paste its code to verify the holder.</p>;
    const h = r.holder;
    return (
        <div className="stack">
            <div className={`alert ${r.valid ? "info" : "danger"}`}>
                <Icon name={r.valid ? "check" : "x"} />
                <strong>{r.valid ? "Valid ID" : "Not valid"}</strong>
                {r.reason && <span> — {r.reason}</span>}
            </div>
            {h && (
                <div className="row" style={{ alignItems: "center", gap: 16 }}>
                    <div className="avatar" style={{ width: 72, height: 72, fontSize: 26, borderRadius: "50%", display: "grid", placeItems: "center" }}>{h.initials}</div>
                    <div>
                        <h2 style={{ margin: 0 }}>{h.fullName}</h2>
                        <div className="muted">{h.designation || h.roleLabel}</div>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                            <Badge>{h.roleLabel || h.kind}</Badge>
                            <span className="mono">{h.idCode}</span>
                            {h.isActive ? <Badge tone="success">active</Badge> : <Badge tone="danger">inactive</Badge>}
                            {r.onLeaveToday && <Badge tone="warning">on approved leave today</Badge>}
                        </div>
                        <div className="subtle">
                            {[h.department, h.section].filter(Boolean).join(" · ")} {h.validUntil && `· valid until ${fmtDate(h.validUntil)}`}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function VerifyIdPage() {
    const [result, setResult] = useState(null);
    const [manual, setManual] = useState("");
    const [location, setLocation] = useState("Main gate");
    const [busy, setBusy] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [page, setPage] = useState(1);
    const log = useApi(`/idcard/verifications${qs({ page, pageSize: 15 })}`, { paged: true });
    const lastToken = useRef("");
    const locationRef = useRef(location);
    const reloadLog = log.reload;

    useEffect(() => {
        locationRef.current = location;
    }, [location]);

    const verify = useCallback(
        async (token) => {
            if (!token || token === lastToken.current) return;
            lastToken.current = token;
            setBusy(true);
            try {
                const r = await api.post("/idcard/verify", { token: token.trim(), location: locationRef.current || undefined });
                setResult(r);
                reloadLog();
                const h = r.holder;
                if (!r.valid) return { ok: false, title: "Not valid", message: [h?.fullName, r.reason].filter(Boolean).join(" — ") };
                return { ok: true, title: h.fullName, message: `${h.roleLabel} · ${h.idCode}${r.onLeaveToday ? " · on leave today" : ""}` };
            } catch (e) {
                setResult({ valid: false, reason: e.message });
                return { ok: false, title: "Not valid", message: e.message };
            } finally {
                setBusy(false);
                // Allow the same card to be scanned again after a moment.
                setTimeout(() => {
                    lastToken.current = "";
                }, 3000);
            }
        },
        [reloadLog]
    );

    return (
        <div className="stack">
            <PageHeader title="Verify ID" subtitle="Scan a student, faculty or staff ID pass. Every check is logged." />
            <div className="grid grid-2">
                <Card title="Scan">
                    <div className="stack">
                        <Button variant="primary" size="lg" icon="qr" onClick={() => setScanning(true)}>
                            Start scanning IDs
                        </Button>
                        <ScannerSheet
                            open={scanning}
                            continuous
                            title="Verify ID"
                            banner={location || undefined}
                            hint="Scan the QR on the ID card"
                            manualPlaceholder="SCMP1.…"
                            onDetected={(text) => {
                                lastToken.current = "";
                                return verify(text);
                            }}
                            onClose={() => setScanning(false)}
                        />
                        <Field label="Location"><Input value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
                        <Field label="Or paste the pass code">
                            <div className="row">
                                <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="SCMP1.…" />
                                <Button variant="primary" loading={busy} disabled={!manual.trim()} onClick={() => { lastToken.current = ""; verify(manual.trim()); }}>Verify</Button>
                            </div>
                        </Field>
                    </div>
                </Card>
                <Card title="Result">
                    <Result r={result} />
                </Card>
            </div>
            <Card title="Gate log" flush>
                <Async state={log}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                columns={[
                                    { key: "created_at", label: "Time", render: (r) => fmtDateTime(r.created_at) },
                                    { key: "subject_name", label: "Holder", render: (r) => r.subject_name || "—" },
                                    { key: "result", label: "Result", render: (r) => <Badge tone={r.result === "valid" ? "success" : r.result === "inactive" ? "warning" : "danger"}>{r.result}</Badge> },
                                    { key: "reason", label: "Reason", render: (r) => r.reason || "—" },
                                    { key: "location", label: "Location", render: (r) => r.location || "—" },
                                    { key: "verified_by_name", label: "Checked by" },
                                ]}
                            />
                            <Pagination meta={log.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
        </div>
    );
}
