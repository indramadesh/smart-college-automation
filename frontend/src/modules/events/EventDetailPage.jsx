// Event details: registration for students; publish / check-in / complete / remind / cancel for organisers.
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, Field, Modal, PageHeader, Select, StatusBadge, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import EventFormModal from "./EventFormModal";
import { POSITIONS, REG_STATUS, categoryLabel, fmtCredits } from "./eventsConstants";

function CompleteModal({ event, registrations, onClose, onDone }) {
    const toast = useToast();
    const attended = registrations.filter((r) => r.attended_at);
    const [winners, setWinners] = useState({ 1: "", 2: "", 3: "" });
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            const list = Object.entries(winners)
                .filter(([, sid]) => sid)
                .map(([position, sid]) => ({ studentId: Number(sid), position: Number(position) }));
            const r = await api.post(`/events/${event.id}/complete`, { winners: list.length ? list : undefined });
            toast.success("Event completed", `${r.studentsCredited} student(s) credited`);
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    const options = attended.map((r) => ({ value: r.student_id, label: `${r.full_name} (${r.student_code})` }));
    return (
        <Modal
            open
            title={`Complete: ${event.title}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="award" loading={busy} onClick={run}>
                        Complete & award credits
                    </Button>
                </>
            }
        >
            <div className="stack">
                <p>
                    <strong>{attended.length}</strong> student(s) checked in and will receive <strong>{fmtCredits(event.participation_credits)}</strong> participation credit(s) each. Credits go into the
                    permanent ledger; registration and winners cannot be changed afterwards.
                </p>
                {[1, 2, 3].map((p) => (
                    <Field key={p} label={`${POSITIONS[p]} place (+${fmtCredits(event[`winner_credits_${p}`])} credits)`}>
                        <Select value={winners[p]} onChange={(e) => setWinners((w) => ({ ...w, [p]: e.target.value }))} placeholder="— none —" options={options} />
                    </Field>
                ))}
            </div>
        </Modal>
    );
}

function CancelModal({ event, onClose, onDone }) {
    const toast = useToast();
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            await api.post(`/events/${event.id}/cancel`, { reason });
            toast.success("Event cancelled", "Registered students have been notified.");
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
            title={`Cancel: ${event.title}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Back</Button>
                    <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={run}>
                        Cancel event
                    </Button>
                </>
            }
        >
            <Field label="Reason (sent to registered students)">
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
        </Modal>
    );
}

function Registrations({ state }) {
    return (
        <Async state={state}>
            {(rows) => (
                <DataTable
                    rows={rows}
                    columns={[
                        { key: "full_name", label: "Student", render: (r) => <><strong>{r.full_name}</strong><div className="subtle">{r.student_code} · {r.section_label}</div></> },
                        { key: "status", label: "Status", render: (r) => <Badge tone={REG_STATUS[r.status]?.tone}>{REG_STATUS[r.status]?.label}</Badge> },
                        { key: "attended_at", label: "Checked in", render: (r) => (r.attended_at ? <>{fmtDateTime(r.attended_at)}<div className="subtle">{r.checkin_method === "self_qr" ? "scanned event QR" : `by ${r.checked_in_by_name || "—"}`}</div></> : "—") },
                        { key: "position", label: "Position", render: (r) => (r.position ? <Badge tone="warning">{POSITIONS[r.position]}</Badge> : "") },
                        { key: "credits", label: "Credits", render: (r) => (Number(r.credits) ? fmtCredits(r.credits) : "—") },
                    ]}
                    empty={<p className="subtle" style={{ padding: 16 }}>No registrations yet.</p>}
                />
            )}
        </Async>
    );
}

export default function EventDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const toast = useToast();
    const state = useApi(`/events/${id}`);
    const e = state.data;
    const regs = useApi(e?.can_manage ? `/events/${id}/registrations` : null);
    const [modal, setModal] = useState(null);
    const [busy, setBusy] = useState(false);

    const run = async (fn, success) => {
        setBusy(true);
        try {
            const r = await fn();
            if (success) toast.success(...[].concat(success(r)));
            state.reload();
            regs.reload();
        } catch (err) {
            toast.apiError(err);
        } finally {
            setBusy(false);
        }
    };

    const studentActions = (ev) => {
        if (!ev.is_student) return null;
        const my = ev.my;
        const active = my && my.status !== "cancelled";
        return (
            <>
                {!active && ev.registration_open && ev.eligible && (
                    <Button variant="primary" icon="check" loading={busy} onClick={() => run(() => api.post(`/events/${id}/register`), (r) => (r.status === "registered" ? ["Registered", "See you there!"] : ["Added to waitlist", "You'll be moved in automatically if a seat opens."]))}>
                        Register
                    </Button>
                )}
                {active && !my.attended_at && ev.registration_open && (
                    <Button variant="danger" loading={busy} onClick={() => setModal("unregister")}>
                        {my.status === "waitlisted" ? "Leave waitlist" : "Unregister"}
                    </Button>
                )}
                {my?.attended_at && ev.status === "completed" && (
                    <Button
                        icon="certificate"
                        loading={busy}
                        onClick={async () => {
                            setBusy(true);
                            try {
                                const c = await api.post(`/events/${id}/certificate`);
                                navigate(`/documents/certificates/${c.id}`);
                            } catch (err) {
                                toast.apiError(err);
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        Participation certificate
                    </Button>
                )}
            </>
        );
    };

    const managerActions = (ev) =>
        ev.can_manage && (
            <>
                {["draft", "published"].includes(ev.status) && <Button icon="edit" onClick={() => setModal("edit")}>Edit</Button>}
                {ev.status === "draft" && (
                    <Button variant="primary" icon="send" loading={busy} onClick={() => run(() => api.post(`/events/${id}/publish`), () => ["Published", "The audience has been notified."])}>
                        Publish
                    </Button>
                )}
                {ev.status === "published" && (
                    <>
                        <Button variant="primary" icon="qr" onClick={() => navigate(`/events/${id}/checkin`)}>
                            Check-in
                        </Button>
                        <Button icon="bell" loading={busy} onClick={() => run(() => api.post(`/events/${id}/remind`, {}), (r) => ["Reminder sent", `${r.recipients} registered student(s)`])}>
                            Remind
                        </Button>
                        <Button icon="award" onClick={() => setModal("complete")}>
                            Complete
                        </Button>
                    </>
                )}
                {["draft", "published"].includes(ev.status) && <Button variant="ghost" icon="x" onClick={() => setModal("cancel")}>Cancel event</Button>}
            </>
        );

    return (
        <>
            <PageHeader
                title={e?.title || "Event"}
                back={
                    <Link to="/events" className="subtle">
                        ← Events
                    </Link>
                }
                actions={e && <>{studentActions(e)}{managerActions(e)}</>}
            />
            <Async state={state}>
                {(ev) => (
                    <div className="stack">
                        {ev.status === "cancelled" && <div className="alert">This event was cancelled{ev.cancelled_reason ? `: ${ev.cancelled_reason}` : ""}.</div>}
                        {ev.is_student && ev.my && ev.my.status !== "cancelled" && (
                            <div className="alert">
                                <Icon name={ev.my.attended_at ? "check" : "clock"} />{" "}
                                {ev.my.attended_at
                                    ? `You attended this event${ev.my.position ? ` and placed ${POSITIONS[ev.my.position]}` : ""}.${Number(ev.my_credits) ? ` Credits earned: ${fmtCredits(ev.my_credits)}.` : ev.status === "completed" ? "" : " Credits are awarded when the organiser completes the event."}`
                                    : ev.my.status === "waitlisted"
                                      ? `You are #${ev.my.waitlist_position} on the waitlist.`
                                      : "You are registered. Show your event pass (Events → My events) or scan the event QR at the venue to check in."}
                            </div>
                        )}
                        {ev.is_student && !ev.eligible && ev.status === "published" && <div className="alert">This event is open only to {ev.audience === "department" ? ev.audience_department_code : ev.audience_course_code} students.</div>}
                        <div className="grid grid-2">
                            <Card title="Details">
                                <div className="kv">
                                    <span>Status</span>
                                    <span>
                                        <StatusBadge status={ev.status} />
                                    </span>
                                    <span>Category</span>
                                    <span>{categoryLabel(ev.category)}</span>
                                    <span>Organizer</span>
                                    <span>
                                        {ev.organizer}
                                        {ev.department_code && ` (${ev.department_code})`}
                                    </span>
                                    <span>Coordinator</span>
                                    <span>{ev.coordinator_name || "—"}</span>
                                    <span>When</span>
                                    <span>
                                        {fmtDateTime(ev.start_at)} – {fmtDateTime(ev.end_at)}
                                    </span>
                                    <span>Venue</span>
                                    <span>{ev.venue || "—"}</span>
                                    <span>Registration closes</span>
                                    <span>{fmtDateTime(ev.registration_deadline)}</span>
                                    <span>Open to</span>
                                    <span>{ev.audience === "all" ? "All students" : ev.audience === "department" ? `${ev.audience_department_code} department` : `${ev.audience_course_code} course`}</span>
                                    <span>Seats</span>
                                    <span>
                                        {ev.registered_count}
                                        {ev.capacity ? ` / ${ev.capacity}` : " (no limit)"}
                                        {ev.waitlist_count > 0 && ` · ${ev.waitlist_count} on waitlist`}
                                    </span>
                                </div>
                            </Card>
                            <Card title="College credits">
                                <div className="kv">
                                    <span>Participation</span>
                                    <span>{fmtCredits(ev.participation_credits)}</span>
                                    {[1, 2, 3].map((p) =>
                                        Number(ev[`winner_credits_${p}`]) > 0 ? (
                                            <span key={p} style={{ display: "contents" }}>
                                                <span>{POSITIONS[p]} place</span>
                                                <span>+{fmtCredits(ev[`winner_credits_${p}`])}</span>
                                            </span>
                                        ) : null
                                    )}
                                    {ev.status === "completed" && (
                                        <>
                                            <span>Attended</span>
                                            <span>{ev.attended_count}</span>
                                        </>
                                    )}
                                </div>
                                {ev.description && <p style={{ whiteSpace: "pre-wrap", marginTop: 12 }}>{ev.description}</p>}
                            </Card>
                        </div>
                        {ev.can_manage && (
                            <Card title="Registrations" flush>
                                <Registrations state={regs} />
                            </Card>
                        )}
                        {modal === "edit" && <EventFormModal event={ev} onClose={() => setModal(null)} onSaved={() => { setModal(null); state.reload(); regs.reload(); }} />}
                        {modal === "complete" && <CompleteModal event={ev} registrations={regs.data || []} onClose={() => setModal(null)} onDone={() => { setModal(null); state.reload(); regs.reload(); }} />}
                        {modal === "cancel" && <CancelModal event={ev} onClose={() => setModal(null)} onDone={() => { setModal(null); state.reload(); }} />}
                        <ConfirmDialog
                            open={modal === "unregister"}
                            title="Unregister?"
                            message="Your seat will go to the next student on the waitlist."
                            confirmLabel="Unregister"
                            danger
                            onClose={() => setModal(null)}
                            onConfirm={() => run(() => api.del(`/events/${id}/register`), () => ["Unregistered"])}
                        />
                    </div>
                )}
            </Async>
        </>
    );
}
