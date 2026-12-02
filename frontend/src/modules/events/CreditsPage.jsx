// College credit transcript (student / parent / staff lookup) with printable view, manual awards and reversals.
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Async, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Progress, Select, StatCard, Textarea } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { CATEGORIES, SOURCE_LABELS, categoryLabel, fmtCredits } from "./eventsConstants";

function AwardModal({ student, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState({ credits: "1", category: "other", reason: "" });
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            await api.post("/events/credits", { studentId: student.id, credits: Number(f.credits), category: f.category, reason: f.reason });
            toast.success("Credits awarded");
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
            title={`Award credits — ${student.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={f.reason.trim().length < 5 || !(Number(f.credits) > 0)} onClick={run}>
                        Award
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Credits" hint="Multiples of 0.25, up to 50">
                    <Input type="number" min="0.25" max="50" step="0.25" value={f.credits} onChange={(e) => setF({ ...f, credits: e.target.value })} />
                </Field>
                <Field label="Category">
                    <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={CATEGORIES} />
                </Field>
                <Field label="Reason (recorded in the audit log)">
                    <Textarea rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
                </Field>
            </div>
        </Modal>
    );
}

function RevokeModal({ entry, onClose, onDone }) {
    const toast = useToast();
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            await api.post(`/events/credits/${entry.id}/revoke`, { reason });
            toast.success("Reversal entry added");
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
            title="Revoke credits"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="danger" loading={busy} disabled={reason.trim().length < 5} onClick={run}>
                        Add reversal
                    </Button>
                </>
            }
        >
            <div className="stack">
                <p>
                    A reversal of <strong>−{fmtCredits(entry.credits)}</strong> credits will be added for “{entry.reason}”. The original entry stays in the ledger.
                </p>
                <Field label="Reason">
                    <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
            </div>
        </Modal>
    );
}

function Transcript({ data, onAward, onRevoke }) {
    const s = data.student;
    return (
        <div className="stack">
            <div className="grid grid-3">
                <StatCard icon="award" label="Total credits" value={fmtCredits(data.total)} tone={data.total >= data.required ? "success" : ""} />
                <StatCard icon="layers" label="Required" value={data.required} hint={data.total >= data.required ? "Requirement met" : `${fmtCredits(Math.max(0, data.required - data.total))} to go`} />
                <StatCard icon="event" label="Credit entries" value={data.entries.filter((e) => e.source !== "reversal").length} />
            </div>
            <div className="printable card">
                <div className="card-body stack">
                    <div style={{ textAlign: "center" }}>
                        <h2 style={{ margin: 0 }}>College Credit Transcript</h2>
                        <div>
                            {s.full_name} · {s.student_code} · {s.section_label || s.course_name} · {s.department_name}
                        </div>
                    </div>
                    <div>
                        <div className="row between">
                            <strong>Progress toward {data.required} credits</strong>
                            <span>{data.progressPercent}%</span>
                        </div>
                        <Progress value={data.progressPercent} threshold={100} />
                    </div>
                    {data.byCategory.length > 0 && (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Category</th>
                                        <th className="right">Credits</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.byCategory.map((c) => (
                                        <tr key={c.category}>
                                            <td>{categoryLabel(c.category)}</td>
                                            <td className="right">{fmtCredits(c.credits)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {data.entries.length ? (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Date</th>
                                        <th>Activity</th>
                                        <th>Category</th>
                                        <th>Type</th>
                                        <th className="right">Credits</th>
                                        {data.canManage && <th />}
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.entries.map((e) => (
                                        <tr key={e.id} style={e.reversed ? { textDecoration: "line-through", opacity: 0.6 } : undefined}>
                                            <td>{fmtDate(e.event_date || e.created_at)}</td>
                                            <td>
                                                {e.event_id ? <Link to={`/events/${e.event_id}`}>{e.event_title}</Link> : e.reason}
                                                {e.event_id && e.source !== "event_participation" && <div className="subtle">{e.reason}</div>}
                                            </td>
                                            <td>{categoryLabel(e.category)}</td>
                                            <td>
                                                <Badge tone={e.source === "reversal" ? "danger" : e.source === "event_position" ? "warning" : ""}>{SOURCE_LABELS[e.source]}</Badge>
                                            </td>
                                            <td className="right">{Number(e.credits) > 0 ? "+" : ""}{fmtCredits(e.credits)}</td>
                                            {data.canManage && (
                                                <td className="right">
                                                    {e.source !== "reversal" && !e.reversed && (
                                                        <Button size="sm" variant="ghost" onClick={() => onRevoke(e)}>
                                                            Revoke
                                                        </Button>
                                                    )}
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <EmptyState icon="award" title="No credits yet">Attend events to earn college credits.</EmptyState>
                    )}
                    <div className="subtle">Generated {fmtDate(data.generatedAt)}. Entries are permanent; corrections appear as reversal entries.</div>
                </div>
            </div>
            <div className="row">
                <Button icon="printer" onClick={() => window.print()}>
                    Print transcript
                </Button>
                {data.canManage && (
                    <Button variant="primary" icon="plus" onClick={onAward}>
                        Award credits
                    </Button>
                )}
            </div>
        </div>
    );
}

export default function CreditsPage() {
    const { user, can } = useAuth();
    const [params, setParams] = useSearchParams();
    const isSelf = !!user.student;
    const isStaff = can("events.credits_manage", "events.reports", "events.manage") && !isSelf;
    const children = useApi(!isSelf && !isStaff ? "/events/my-students" : null);
    const [lookup, setLookup] = useState(params.get("code") || "");
    const studentId = params.get("studentId") || "";
    const studentCode = params.get("code") || "";
    const ready = isSelf || studentId || studentCode || (children.data && children.data.length > 0);
    const transcript = useApi(ready ? `/events/credits/transcript${qs({ studentId, studentCode })}` : null);
    const [modal, setModal] = useState(null);
    const data = transcript.data;

    return (
        <>
            <PageHeader
                title={isSelf ? "My college credits" : "College credits"}
                subtitle="Credits earned from events, competitions and approved activities"
                back={
                    <Link to="/events" className="subtle">
                        ← Events
                    </Link>
                }
            />
            {children.data?.length > 1 && (
                <div className="row mb-2">
                    <Select value={studentId || String(children.data[0].id)} onChange={(e) => setParams({ studentId: e.target.value })} options={children.data.map((c) => ({ value: c.id, label: c.full_name }))} />
                </div>
            )}
            {isStaff && (
                <form
                    className="row"
                    style={{ marginBottom: 16 }}
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (lookup.trim()) setParams({ code: lookup.trim() });
                    }}
                >
                    <Input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="Student ID, e.g. 2025CSE0001" style={{ maxWidth: 280 }} aria-label="Student ID" />
                    <Button type="submit" variant="primary" icon="search">
                        Show transcript
                    </Button>
                </form>
            )}
            {children.data && !children.data.length && <Card><EmptyState icon="users" title="No linked student" /></Card>}
            {ready ? (
                <Async state={transcript}>
                    {() => (
                        <Transcript
                            data={data}
                            onAward={() => setModal({ type: "award" })}
                            onRevoke={(entry) => setModal({ type: "revoke", entry })}
                        />
                    )}
                </Async>
            ) : (
                isStaff && <Card><EmptyState icon="search" title="Look up a student">Enter a student ID to view their credit transcript.</EmptyState></Card>
            )}
            {modal?.type === "award" && data && <AwardModal student={data.student} onClose={() => setModal(null)} onDone={() => { setModal(null); transcript.reload(); }} />}
            {modal?.type === "revoke" && <RevokeModal entry={modal.entry} onClose={() => setModal(null)} onDone={() => { setModal(null); transcript.reload(); }} />}
        </>
    );
}
