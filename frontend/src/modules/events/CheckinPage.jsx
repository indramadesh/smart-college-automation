// Coordinator check-in: scan a student's personal pass, type a student ID, or display the rotating event QR.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Button, Card, Input, PageHeader, Tabs } from "../../components/ui";
import { fmtTime } from "../../utils/format";
import QrScanner from "./QrScanner";

function RotatingQr({ eventId }) {
    const [qr, setQr] = useState(null);
    const [error, setError] = useState("");
    const [left, setLeft] = useState(0);
    const [full, setFull] = useState(false);
    useEffect(() => {
        let alive = true;
        let timer;
        const load = async () => {
            try {
                const d = await api.get(`/events/${eventId}/checkin-qr`);
                if (!alive) return;
                setQr(d);
                setLeft(d.secondsLeft);
                setError("");
                timer = setTimeout(load, d.secondsLeft * 1000 + 150);
            } catch (e) {
                if (!alive) return;
                setError(e.message);
                timer = setTimeout(load, 5000);
            }
        };
        load();
        const tick = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
        return () => {
            alive = false;
            clearTimeout(timer);
            clearInterval(tick);
        };
    }, [eventId]);
    if (error) return <p className="muted">{error}</p>;
    if (!qr) return null;
    const body = (
        <>
            <img src={qr.image} alt="Event check-in QR code" />
            <div className="countdown-ring">Refreshes in {left}s</div>
            <p className="subtle">Registered students scan this from Events → Scan event QR. Codes expire every {qr.rotateSeconds} seconds.</p>
        </>
    );
    return full ? (
        <div className="qr-fullscreen" onClick={() => setFull(false)}>
            {body}
            <Button onClick={() => setFull(false)}>Exit full screen</Button>
        </div>
    ) : (
        <div className="qr-stage">
            {body}
            <Button icon="maximize" onClick={() => setFull(true)}>
                Full screen
            </Button>
        </div>
    );
}

export default function CheckinPage() {
    const { id } = useParams();
    const event = useApi(`/events/${id}`);
    const [mode, setMode] = useState("scan");
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [log, setLog] = useState([]); // recent results, newest first

    const submit = useCallback(
        async (payload) => {
            setBusy(true);
            const at = new Date().toISOString();
            try {
                const r = await api.post(`/events/${id}/checkin`, payload);
                setLog((l) => [{ ok: true, at, text: `${r.fullName} (${r.studentCode})${r.alreadyCheckedIn ? " — already checked in" : " — checked in"}`, warn: r.alreadyCheckedIn }, ...l].slice(0, 30));
                return { ok: true, title: r.alreadyCheckedIn ? "Already checked in" : "Checked in", message: `${r.fullName} · ${r.studentCode}` };
            } catch (e) {
                setLog((l) => [{ ok: false, at, text: e.message }, ...l].slice(0, 30));
                return { ok: false, title: "Not allowed in", message: e.message };
            } finally {
                setBusy(false);
            }
        },
        [id]
    );
    const onScan = useCallback((text) => submit({ pass: text }), [submit]);

    return (
        <>
            <PageHeader
                title="Event check-in"
                subtitle={event.data?.title}
                back={
                    <Link to={`/events/${id}`} className="subtle">
                        ← Event
                    </Link>
                }
            />
            <Async state={event}>
                {(ev) =>
                    ev.status !== "published" ? (
                        <Card>
                            <p>Check-in is only possible while the event is published (current status: {ev.status}).</p>
                        </Card>
                    ) : (
                        <div className="grid grid-2" style={{ alignItems: "start" }}>
                            <Card>
                                <Tabs
                                    value={mode}
                                    onChange={setMode}
                                    tabs={[
                                        { value: "scan", label: "Scan student pass" },
                                        { value: "display", label: "Show event QR" },
                                    ]}
                                />
                                <div className="mt-1 stack">
                                    {mode === "scan" ? (
                                        <>
                                            <QrScanner onScan={onScan} active={mode === "scan"} continuous title="Event entry" hint="Scan each student's ID pass" label="Start scanning entries" />
                                            <form
                                                className="row"
                                                onSubmit={(e) => {
                                                    e.preventDefault();
                                                    if (!code.trim()) return;
                                                    submit({ studentCode: code.trim() });
                                                    setCode("");
                                                }}
                                            >
                                                <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Or type student ID, e.g. 2025CSE0001" style={{ flex: 1 }} aria-label="Student ID" />
                                                <Button type="submit" variant="primary" loading={busy} disabled={!code.trim()}>
                                                    Check in
                                                </Button>
                                            </form>
                                        </>
                                    ) : (
                                        <RotatingQr eventId={id} />
                                    )}
                                </div>
                            </Card>
                            <Card title={`Recent (${ev.attended_count} checked in before this page opened)`} flush>
                                {log.length ? (
                                    <ul className="list">
                                        {log.map((l, i) => (
                                            <li key={`${l.at}-${i}`} className="list-item">
                                                <Icon name={l.ok ? (l.warn ? "alert" : "check") : "x"} size={18} />
                                                <div style={{ flex: 1 }}>
                                                    <div>{l.text}</div>
                                                    <div className="subtle">{fmtTime(new Date(l.at).toTimeString())}</div>
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="subtle" style={{ padding: 16 }}>
                                        Scan results appear here. Only registered students (not waitlisted) can be checked in.
                                    </p>
                                )}
                            </Card>
                        </div>
                    )
                }
            </Async>
        </>
    );
}
