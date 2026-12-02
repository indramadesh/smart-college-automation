// Librarian desk: scan a member's library pass (or type a card number), then issue / return / renew books
// by accession number and collect or waive fines. Gate mode logs entry/exit and shows today's footfall.
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, StatCard, Tabs, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime, roleLabel } from "../../utils/format";
import QrScanner from "./QrScanner";
import { FINE_TONES, rupees } from "./libUtils";

const looksLikePass = (text) => text.startsWith("SCMP1.");

function WaiveModal({ fine, onClose, onDone }) {
    const toast = useToast();
    const [reason, setReason] = useState("");
    const save = async () => {
        try {
            await api.post(`/library/fines/${fine.id}/waive`, { reason });
            toast.success("Fine waived");
            onDone();
        } catch (e) {
            toast.apiError(e, "Could not waive");
        }
    };
    return (
        <Modal
            open
            title={`Waive ${rupees(fine.amount_paise)} fine`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" disabled={reason.trim().length < 5} onClick={save}>Waive</Button>
                </>
            }
        >
            <Field label="Reason (recorded in the audit log)">
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
        </Modal>
    );
}

function Member({ member, refresh }) {
    const toast = useToast();
    const [acc, setAcc] = useState("");
    const [busy, setBusy] = useState(false);
    const [waive, setWaive] = useState(null);
    const accRef = useRef(null);
    const { user, card, policy, loans, fines, reservations } = member;
    const issue = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            const r = await api.post("/library/loans", { userId: user.id, accessionNo: acc.trim() });
            toast.success("Issued", `${r.title} · due ${fmtDate(r.due_date)}`);
            setAcc("");
            refresh();
        } catch (err) {
            toast.apiError(err, "Cannot issue");
        } finally {
            setBusy(false);
            accRef.current?.focus();
        }
    };
    const ret = async (l) => {
        try {
            const r = await api.post("/library/loans/return", { accessionNo: l.accession_no });
            toast.success("Returned", r.finePaise ? `${r.daysOverdue} days late — fine ${rupees(r.finePaise)}` : r.heldForReservation ? "Copy held for the next reservation" : "On time");
            refresh();
        } catch (err) {
            toast.apiError(err, "Cannot return");
        }
    };
    const renew = async (l) => {
        try {
            const r = await api.post(`/library/loans/${l.id}/renew`);
            toast.success("Renewed", `Due ${fmtDate(r.due_date)}`);
            refresh();
        } catch (err) {
            toast.apiError(err, "Cannot renew");
        }
    };
    const collect = async (f) => {
        try {
            await api.post(`/library/fines/${f.id}/pay`, { method: "cash" });
            toast.success("Cash collected", rupees(f.amount_paise));
            refresh();
        } catch (err) {
            toast.apiError(err, "Could not record payment");
        }
    };
    const usable = card.status === "active";
    return (
        <div className="stack">
            <Card>
                <div className="row between">
                    <div>
                        <h2 style={{ margin: 0 }}>{user.full_name}</h2>
                        <div className="subtle">
                            {user.email} · {roleLabel(user.roles)}{user.student_code ? ` · ${user.student_code}` : ""}
                        </div>
                    </div>
                    <div className="row">
                        <Badge tone="primary">{card.card_no}</Badge>
                        <Badge tone={usable ? "success" : "danger"}>{card.status}</Badge>
                        <span className="subtle">valid until {fmtDate(card.valid_until)}</span>
                    </div>
                </div>
                {!usable && <div className="alert danger mt-1"><Icon name="alert" size={18} /> Card suspended{card.status_reason ? `: ${card.status_reason}` : ""}</div>}
                {member.unpaidFinePaise > 0 && <div className="alert warning mt-1"><Icon name="rupee" size={18} /> Unpaid fines {rupees(member.unpaidFinePaise)}</div>}
                {reservations.some((r) => r.status === "ready") && (
                    <div className="alert info mt-1">
                        <Icon name="book" size={18} /> Ready to collect: {reservations.filter((r) => r.status === "ready").map((r) => `${r.title} (${r.accession_no})`).join(", ")}
                    </div>
                )}
                <form className="row mt-2" onSubmit={issue}>
                    <input ref={accRef} className="input" autoFocus placeholder="Accession no. to issue" value={acc} onChange={(e) => setAcc(e.target.value)} style={{ maxWidth: 260 }} />
                    <Button type="submit" variant="primary" icon="book" loading={busy} disabled={!acc.trim() || !usable}>
                        Issue
                    </Button>
                    <span className="subtle">
                        {loans.length} / {policy.max_books} books · {policy.loan_days} days loan
                    </span>
                </form>
            </Card>
            <Card title="Current loans" flush>
                <DataTable
                    rows={loans}
                    empty={<EmptyState icon="book" title="No books issued" />}
                    columns={[
                        { key: "title", label: "Book", render: (l) => <><strong>{l.title}</strong><div className="subtle">{l.accession_no}</div></> },
                        { key: "due_date", label: "Due", render: (l) => (l.days_overdue > 0 ? <Badge tone="danger">{fmtDate(l.due_date)} · {l.days_overdue}d late · {rupees(l.accrued_fine_paise)}</Badge> : fmtDate(l.due_date)) },
                        { key: "renew_count", label: "Renewals", render: (l) => `${l.renew_count} / ${policy.max_renewals}` },
                        {
                            key: "act",
                            label: "",
                            render: (l) => (
                                <div className="row" style={{ gap: 4 }}>
                                    <Button size="sm" variant="primary" onClick={() => ret(l)}>Return</Button>
                                    <Button size="sm" onClick={() => renew(l)}>Renew</Button>
                                </div>
                            ),
                        },
                    ]}
                />
            </Card>
            <Card title="Fines" flush>
                <DataTable
                    rows={fines}
                    empty={<EmptyState icon="rupee" title="No fines" />}
                    columns={[
                        { key: "created_at", label: "Date", render: (f) => fmtDate(f.created_at) },
                        { key: "title", label: "For", render: (f) => `${f.title || f.kind}${f.days_overdue ? ` · ${f.days_overdue}d late` : ""}` },
                        { key: "amount", label: "Amount", render: (f) => rupees(f.amount_paise) },
                        { key: "status", label: "Status", render: (f) => <Badge tone={FINE_TONES[f.status]}>{f.status}</Badge> },
                        {
                            key: "act",
                            label: "",
                            render: (f) =>
                                f.status === "unpaid" && (
                                    <div className="row" style={{ gap: 4 }}>
                                        <Button size="sm" variant="primary" icon="rupee" onClick={() => collect(f)}>Collect cash</Button>
                                        <Button size="sm" onClick={() => setWaive(f)}>Waive</Button>
                                    </div>
                                ),
                        },
                    ]}
                />
            </Card>
            {waive && <WaiveModal fine={waive} onClose={() => setWaive(null)} onDone={() => { setWaive(null); refresh(); }} />}
        </div>
    );
}

function Desk() {
    const toast = useToast();
    const [member, setMember] = useState(null);
    const [busy, setBusy] = useState(false);
    const [quick, setQuick] = useState("");

    const identify = async (body) => {
        setBusy(true);
        try {
            const m = await api.post("/library/desk/identify", body);
            setMember(m);
            return { ok: true, title: "Member found", message: m?.user?.fullName || m?.user?.full_name || "" };
        } catch (e) {
            toast.apiError(e, "Member not identified");
            return { ok: false, title: "Member not identified", message: e.message };
        } finally {
            setBusy(false);
        }
    };
    const onScan = (text) => identify(looksLikePass(text) ? { token: text } : { cardNo: text });
    // After the first scan, refresh by user id (the pass token is short-lived).
    const refresh = () => member && identify({ userId: member.user.id });

    const quickReturn = async (e) => {
        e.preventDefault();
        try {
            const r = await api.post("/library/loans/return", { accessionNo: quick.trim() });
            toast.success("Returned", r.finePaise ? `${r.daysOverdue} days late — fine ${rupees(r.finePaise)}` : r.heldForReservation ? "Copy held for the next reservation" : "On time");
            setQuick("");
            if (member && member.user.id === r.userId) refresh();
        } catch (err) {
            toast.apiError(err, "Cannot return");
        }
    };

    return (
        <div className="grid grid-3">
            <div className="stack">
                <Card title="Identify member">
                    <QrScanner onScan={onScan} busy={busy} placeholder="Pass code or card number (LIB…)" manualLabel="Find" title="Identify member" hint="Scan the member's library pass" />
                </Card>
                <Card title="Quick return">
                    <form className="row" onSubmit={quickReturn}>
                        <Input placeholder="Accession no." value={quick} onChange={(e) => setQuick(e.target.value)} style={{ flex: 1 }} />
                        <Button type="submit" disabled={!quick.trim()}>Return</Button>
                    </form>
                    <p className="subtle mt-1">Returns work without scanning the member. Overdue fines are assessed automatically (₹2/day by default).</p>
                </Card>
            </div>
            <div className="span-2">{member ? <Member member={member} refresh={refresh} /> : <Card><EmptyState icon="qr" title="Scan a library pass">Or type the member's card number.</EmptyState></Card>}</div>
        </div>
    );
}

function Gate() {
    const toast = useToast();
    const today = useApi("/library/gate/today");
    const [last, setLast] = useState(null);
    const [busy, setBusy] = useState(false);
    const scan = async (text, direction) => {
        setBusy(true);
        try {
            const r = await api.post("/library/gate/scan", { ...(looksLikePass(text) ? { token: text } : { cardNo: text }), direction });
            setLast({ ok: true, ...r });
            today.reload();
            return { ok: true, title: r.direction === "out" ? "Exit logged" : "Entry logged", message: r.member?.fullName || r.fullName || "" };
        } catch (e) {
            setLast({ ok: false, message: e.message });
            toast.apiError(e, "Entry refused");
            return { ok: false, title: "Entry refused", message: e.message };
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="grid grid-3">
            <div className="stack">
                <Card title="Gate scanner">
                    <QrScanner onScan={(t) => scan(t)} busy={busy} placeholder="Pass code or card number" manualLabel="Log" continuous title="Library gate" hint="Scan each library pass" />
                    <p className="subtle mt-1">Direction toggles automatically (in → out) for each member per day.</p>
                </Card>
                {last && (
                    <div className={`alert ${last.ok ? (last.direction === "in" ? "success" : "info") : "danger"}`}>
                        <Icon name={last.ok ? "check" : "alert"} size={18} />
                        {last.ok ? `${last.fullName} — ${last.direction === "in" ? "entered" : "left"} at ${fmtDateTime(last.scanned_at)}` : last.message}
                    </div>
                )}
            </div>
            <div className="span-2">
                <Async state={today}>
                    {(t) => (
                        <div className="stack">
                            <div className="grid grid-3">
                                <StatCard icon="users" label="Footfall today" value={t.footfall} />
                                <StatCard icon="building" label="Inside now" value={t.inside} />
                                <StatCard icon="logout" label="Exits" value={t.exits} />
                            </div>
                            <Card title="Recent scans" flush>
                                <DataTable
                                    rows={t.recent}
                                    empty={<EmptyState icon="qr" title="No scans today" />}
                                    columns={[
                                        { key: "scanned_at", label: "Time", render: (r) => fmtDateTime(r.scanned_at) },
                                        { key: "full_name", label: "Member" },
                                        { key: "card_no", label: "Card" },
                                        { key: "direction", label: "", render: (r) => <Badge tone={r.direction === "in" ? "success" : ""}>{r.direction}</Badge> },
                                    ]}
                                />
                            </Card>
                        </div>
                    )}
                </Async>
            </div>
        </div>
    );
}

export default function LibraryDeskPage() {
    const [tab, setTab] = useState("desk");
    return (
        <>
            <PageHeader
                back={<Link to="/library" className="subtle">← Library</Link>}
                title="Library desk"
                actions={<Link to="/library/manage" className="btn"><Icon name="settings" /> Manage</Link>}
            />
            <Tabs tabs={[{ value: "desk", label: "Issue / return" }, { value: "gate", label: "Gate entry/exit" }]} value={tab} onChange={setTab} />
            <div className="mt-2">{tab === "desk" ? <Desk /> : <Gate />}</div>
        </>
    );
}
