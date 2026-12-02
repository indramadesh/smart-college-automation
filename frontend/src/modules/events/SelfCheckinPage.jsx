// Student self check-in: scan the rotating QR displayed by the event coordinator.
import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Button, Card, Input, PageHeader } from "../../components/ui";
import QrScanner from "./QrScanner";

export default function SelfCheckinPage() {
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const [manual, setManual] = useState("");
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);

    const submit = useCallback(async (qr) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError("");
        try {
            const r = await api.post("/events/self-checkin", { qr });
            setResult(r);
            return { ok: true, title: r.alreadyCheckedIn ? "Already checked in" : "You're checked in", message: r.fullName || "" };
        } catch (e) {
            setError(e.message);
            return { ok: false, title: "Check-in failed", message: e.message };
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }, []);

    return (
        <>
            <PageHeader
                title="Event check-in"
                subtitle="Scan the QR code shown at the venue"
                back={
                    <Link to="/events?tab=mine" className="subtle">
                        ← My events
                    </Link>
                }
            />
            <Card>
                {result ? (
                    <div className="empty">
                        <Icon name="check" />
                        <h3>{result.alreadyCheckedIn ? "You were already checked in" : "Checked in!"}</h3>
                        <p>Credits are added to your transcript when the organiser completes the event.</p>
                        <div className="row" style={{ justifyContent: "center" }}>
                            <Button onClick={() => setResult(null)}>Scan another</Button>
                            <Link to="/events?tab=mine" className="btn btn-primary">
                                My events
                            </Link>
                        </div>
                    </div>
                ) : (
                    <div className="stack">
                        <QrScanner onScan={submit} active={!result} title="Event check-in" hint="Scan the QR code shown at the event" label="Scan event QR" />
                        {error && <div className="alert">{error}</div>}
                        <form
                            className="row"
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (manual.trim()) submit(manual.trim());
                            }}
                        >
                            <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Or paste the code (SCE1.…)" style={{ flex: 1 }} aria-label="Check-in code" />
                            <Button type="submit" variant="primary" loading={busy} disabled={!manual.trim()}>
                                Check in
                            </Button>
                        </form>
                        <p className="subtle">Only students registered for the event can check in. Waitlisted? You can't check in until a seat opens.</p>
                    </div>
                )}
            </Card>
        </>
    );
}
