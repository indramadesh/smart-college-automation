// Staff "Scan & check": scan an ID pass to see who it is (and the details your role allows),
// or scan students in at the entry of a running event.
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import ScannerSheet from "../../components/ScannerSheet";
import { Async, Badge, Button, Card, EmptyState, Input, PageHeader, Progress, Tabs } from "../../components/ui";
import { fmtDateTime, fmtPct, fmtTime } from "../../utils/format";

const rupees = (p) => `₹${(Number(p || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function PersonCard({ r }) {
    if (!r) return null;
    if (!r.found) {
        return (
            <Card>
                <div className="center">
                    <div className="big-icon danger">
                        <Icon name="x" />
                    </div>
                    <h2>Not recognised</h2>
                    <p className="muted mt-1">{r.reason}</p>
                </div>
            </Card>
        );
    }
    const h = r.holder;
    const s = r.sections || {};
    return (
        <Card>
            <div className="stack">
                <div className="row" style={{ gap: 16, alignItems: "center" }}>
                    <div className="avatar" style={{ width: 64, height: 64, fontSize: 22 }}>
                        {h.initials}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <h2>{h.fullName}</h2>
                        <div className="muted">{h.roleLabel}</div>
                        <div className="mono subtle">{h.idCode}</div>
                    </div>
                    <Badge tone={r.active ? "success" : "danger"}>{r.active ? "Active" : "Inactive"}</Badge>
                </div>
                {r.onLeaveToday && (
                    <div className="alert warning">
                        <Icon name="leave" size={18} /> On approved leave today
                    </div>
                )}
                <dl className="kv">
                    {h.department && (
                        <>
                            <dt>Department</dt>
                            <dd>{h.department}</dd>
                        </>
                    )}
                    {h.section && (
                        <>
                            <dt>Class</dt>
                            <dd>{h.section}</dd>
                        </>
                    )}
                    {h.designation && (
                        <>
                            <dt>Designation</dt>
                            <dd>{h.designation}</dd>
                        </>
                    )}
                    {s.student && (
                        <>
                            <dt>Admission no.</dt>
                            <dd className="mono">{s.student.admissionNo}</dd>
                            <dt>Phone</dt>
                            <dd>{s.student.phone ? <a href={`tel:${s.student.phone}`}>{s.student.phone}</a> : "—"}</dd>
                            <dt>Guardian</dt>
                            <dd>
                                {s.student.guardian || "—"}
                                {s.student.guardianPhone && (
                                    <>
                                        {" · "}
                                        <a href={`tel:${s.student.guardianPhone}`}>{s.student.guardianPhone}</a>
                                    </>
                                )}
                            </dd>
                        </>
                    )}
                </dl>
                {(s.attendance || s.fees || s.library || s.credits) && (
                    <div className="grid grid-2">
                        {s.attendance && (
                            <div className="card card-body">
                                <div className="subtle">Attendance</div>
                                <h2>{fmtPct(s.attendance.percent)}</h2>
                                <Progress value={s.attendance.percent || 0} threshold={75} />
                                <div className="subtle mt-1">
                                    {s.attendance.attended}/{s.attendance.total} classes
                                </div>
                            </div>
                        )}
                        {s.fees && (
                            <div className="card card-body">
                                <div className="subtle">Fee dues</div>
                                <h2 style={{ color: s.fees.duePaise > 0 ? "var(--danger)" : "var(--success)" }}>{rupees(s.fees.duePaise)}</h2>
                                <div className="subtle">{s.fees.overdueInvoices ? `${s.fees.overdueInvoices} overdue invoice(s)` : "Nothing overdue"}</div>
                            </div>
                        )}
                        {s.library && (
                            <div className="card card-body">
                                <div className="subtle">Library</div>
                                <h2>{s.library.booksOut} book(s)</h2>
                                <div className="subtle">
                                    {s.library.overdue ? `${s.library.overdue} overdue · ` : ""}fines {rupees(s.library.unpaidFinesPaise)}
                                </div>
                            </div>
                        )}
                        {s.credits && (
                            <div className="card card-body">
                                <div className="subtle">College credits</div>
                                <h2>{Number(s.credits.total || 0)}</h2>
                            </div>
                        )}
                    </div>
                )}
                {s.student && h.studentId && (
                    <Link to={`/students/${h.studentId}`} className="btn">
                        <Icon name="user" /> Open full student profile
                    </Link>
                )}
            </div>
        </Card>
    );
}

function CheckPerson() {
    const [open, setOpen] = useState(false);
    const [person, setPerson] = useState(null);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);

    const lookup = useCallback(async (body) => {
        const r = await api.post("/idcard/lookup", body);
        setPerson(r);
        return r;
    }, []);
    const onDetected = useCallback(
        async (token) => {
            const r = await lookup({ token });
            return r.found ? { ok: true, title: r.holder.fullName, message: `${r.holder.roleLabel} · ${r.holder.idCode}` } : { ok: false, title: "Not recognised", message: r.reason };
        },
        [lookup]
    );

    return (
        <div className="stack">
            <Card>
                <div className="stack center" style={{ alignItems: "center" }}>
                    <button className="scan-hero" onClick={() => setOpen(true)} aria-label="Scan an ID pass">
                        <Icon name="qr" size={44} />
                    </button>
                    <p className="muted" style={{ maxWidth: 380 }}>
                        Scan the QR on a student's or staff member's ID card to see who they are and the details your role allows.
                    </p>
                    <Button variant="primary" size="lg" icon="camera" onClick={() => setOpen(true)}>
                        Scan ID
                    </Button>
                    <form
                        className="row"
                        style={{ width: "min(420px, 100%)" }}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            if (!code.trim()) return;
                            setBusy(true);
                            try {
                                // Accept a pasted / barcode-scanner pass code as well as a typed ID.
                                const v = code.trim();
                                await lookup(/^SCMP1\./i.test(v) ? { token: v } : { code: v });
                            } catch (err) {
                                setPerson({ found: false, reason: err.message });
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        <Input placeholder="Or type a student / staff ID (e.g. 2025CSE0001)" value={code} onChange={(e) => setCode(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                        <Button type="submit" loading={busy} disabled={!code.trim()}>
                            Find
                        </Button>
                    </form>
                </div>
            </Card>
            <PersonCard r={person} />
            <ScannerSheet open={open} title="Check ID" hint="Scan the QR on the ID card" manualPlaceholder="Pass code" onDetected={onDetected} onClose={() => setOpen(false)} />
        </div>
    );
}

function EventEntry() {
    const events = useApi("/events/checkin/today");
    const [eventId, setEventId] = useState(null);
    const [open, setOpen] = useState(false);
    const [log, setLog] = useState([]);
    const event = events.data?.find((e) => e.id === eventId);
    const { reload } = events;

    const onDetected = useCallback(
        async (pass) => {
            const at = new Date().toISOString();
            try {
                const r = await api.post(`/events/${eventId}/checkin`, { pass });
                setLog((l) => [{ ok: true, at, name: r.fullName, code: r.studentCode, again: r.alreadyCheckedIn }, ...l].slice(0, 50));
                return { ok: true, title: r.alreadyCheckedIn ? "Already checked in" : "Welcome!", message: `${r.fullName} · ${r.studentCode}` };
            } catch (e) {
                setLog((l) => [{ ok: false, at, name: e.message }, ...l].slice(0, 50));
                return { ok: false, title: "Not allowed in", message: e.message };
            }
        },
        [eventId]
    );

    return (
        <Async state={events} empty={<Card><EmptyState icon="event" title="No events running today">Published events appear here on the day they happen.</EmptyState></Card>}>
            {(rows) => (
                <div className="stack">
                    <Card title="Choose the event" flush>
                        <ul className="list">
                            {rows.map((e) => (
                                <li key={e.id} className={`list-item ${e.id === eventId ? "unread" : ""}`} style={{ cursor: "pointer" }} onClick={() => setEventId(e.id)}>
                                    <Icon name="event" size={20} />
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <strong>{e.title}</strong>
                                        <div className="subtle">
                                            {fmtDateTime(e.start_at)} – {fmtTime(new Date(e.end_at).toTimeString())}
                                            {e.venue ? ` · ${e.venue}` : ""}
                                        </div>
                                    </div>
                                    <Badge tone="primary">
                                        {e.checked_in}/{e.registered}
                                    </Badge>
                                </li>
                            ))}
                        </ul>
                    </Card>
                    {event && (
                        <Card>
                            <div className="stack center" style={{ alignItems: "center" }}>
                                <h2>{event.title}</h2>
                                <Button variant="primary" size="lg" icon="qr" onClick={() => setOpen(true)}>
                                    Start scanning entries
                                </Button>
                                <p className="subtle">Students show their ID card QR. The scanner stays open for the next person.</p>
                            </div>
                        </Card>
                    )}
                    {log.length > 0 && (
                        <Card title={`This session · ${log.filter((l) => l.ok && !l.again).length} checked in`} flush>
                            <ul className="list">
                                {log.map((l, i) => (
                                    <li key={i} className="list-item">
                                        <Icon name={l.ok ? "check" : "x"} size={18} />
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <strong>{l.name}</strong> {l.code && <span className="subtle mono">{l.code}</span>}
                                            {l.again && <span className="subtle"> · already checked in</span>}
                                        </div>
                                        <span className="subtle">{fmtTime(new Date(l.at).toTimeString())}</span>
                                    </li>
                                ))}
                            </ul>
                        </Card>
                    )}
                    <ScannerSheet
                        open={open && !!event}
                        continuous
                        title="Event entry"
                        banner={event?.title}
                        hint="Scan each student's ID card"
                        manualPlaceholder="Pass code"
                        onDetected={onDetected}
                        onClose={() => {
                            setOpen(false);
                            reload();
                        }}
                    />
                </div>
            )}
        </Async>
    );
}

export default function ScanCheckPage() {
    const { can, moduleEnabled } = useAuth();
    const tabs = [
        ...(can("idcard.lookup") && moduleEnabled("idcard") ? [{ value: "person", label: "Check a person" }] : []),
        ...(can("events.checkin", "events.manage") && moduleEnabled("events") ? [{ value: "event", label: "Event entry" }] : []),
    ];
    const [tab, setTab] = useState(tabs[0]?.value);
    return (
        <>
            <PageHeader title="Scan & check" subtitle="Scan ID cards to check people, or let students into an event" />
            {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
            {tab === "person" && <CheckPerson />}
            {tab === "event" && <EventEntry />}
            {!tabs.length && <EmptyState icon="lock" title="Nothing to scan">Ask the administrator for scanning access.</EmptyState>}
        </>
    );
}
