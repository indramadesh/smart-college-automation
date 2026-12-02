// Leave management. Route: /leave  (?tab=my|approvals|calendar|children)
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import {
    Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, FileInput, Input, Modal, PageHeader, Pagination, Select, StatCard,
    StatusBadge, Tabs, Textarea,
} from "../../components/ui";
import { DAYS, fmtDate, fmtDateTime, fmtTime } from "../../utils/format";
import { STAGE_LABEL, addDays, mondayOf, parseIso, todayIso } from "./leaveUtils";

const range = (r) => (r.start_date === r.end_date ? fmtDate(r.start_date) : `${fmtDate(r.start_date)} – ${fmtDate(r.end_date)}`);
const stageText = (r) => (r.status === "pending" ? `awaiting ${STAGE_LABEL[r.current_stage] || r.current_stage}` : "");

function ApplyModal({ open, onClose, onDone, appliesTo }) {
    const toast = useToast();
    const types = useApi(open && appliesTo ? `/leave/types?appliesTo=${appliesTo}` : null);
    const [v, setV] = useState({ leaveTypeId: "", startDate: "", endDate: "", halfDay: false, halfDaySession: "morning", reason: "" });
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setV({ ...v, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
    const submit = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            form.append("leaveTypeId", v.leaveTypeId);
            form.append("startDate", v.startDate);
            form.append("endDate", v.halfDay ? v.startDate : v.endDate || v.startDate);
            form.append("halfDay", v.halfDay ? "true" : "false");
            if (v.halfDay) form.append("halfDaySession", v.halfDaySession);
            form.append("reason", v.reason);
            if (file) form.append("document", file);
            await api.upload("/leave/requests", form);
            toast.success("Leave request submitted");
            onDone();
        } catch (e) {
            toast.apiError(e, "Could not apply");
        } finally {
            setBusy(false);
        }
    };
    const activeTypes = (types.data || []).filter((t) => t.is_active);
    return (
        <Modal
            open={open}
            title="Apply for leave"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!v.leaveTypeId || !v.startDate || !v.reason.trim()} onClick={submit}>Submit</Button>
                </>
            }
        >
            <div className="form-grid">
                <Field label="Leave type" full>
                    <Select
                        value={v.leaveTypeId}
                        onChange={set("leaveTypeId")}
                        placeholder="Select…"
                        options={activeTypes.map((t) => ({ value: t.id, label: `${t.name}${t.annual_quota != null ? ` (${t.annual_quota}/year)` : ""}${t.requires_document ? " · document required" : ""}` }))}
                    />
                </Field>
                <Field label="From"><Input type="date" value={v.startDate} onChange={set("startDate")} /></Field>
                <Field label="To"><Input type="date" value={v.halfDay ? v.startDate : v.endDate} disabled={v.halfDay} onChange={set("endDate")} /></Field>
                <Field>
                    <label className="checkbox">
                        <input type="checkbox" checked={v.halfDay} onChange={set("halfDay")} /> <span>Half day</span>
                    </label>
                </Field>
                {v.halfDay && (
                    <Field label="Session">
                        <Select value={v.halfDaySession} onChange={set("halfDaySession")} options={[{ value: "morning", label: "Morning" }, { value: "afternoon", label: "Afternoon" }]} />
                    </Field>
                )}
                <Field label="Reason" full><Textarea rows={3} value={v.reason} onChange={set("reason")} /></Field>
                <Field label="Supporting document (optional)" full><FileInput accept=".pdf,.jpg,.jpeg,.png" onChange={setFile} /></Field>
            </div>
        </Modal>
    );
}

function MyLeave() {
    const toast = useToast();
    const profile = useApi("/leave/profile");
    const balances = useApi("/leave/balances");
    const mine = useApi("/leave/my");
    const [applyOpen, setApplyOpen] = useState(false);
    const [cancelId, setCancelId] = useState(null);
    const [detailId, setDetailId] = useState(null);
    const [today] = useState(todayIso);
    if (profile.data === null && !profile.loading)
        return <EmptyState icon="leave" title="No leave profile">Your account is not linked to a student, faculty or staff record.</EmptyState>;
    return (
        <div className="stack">
            <div className="row" style={{ justifyContent: "flex-end" }}>
                <Button variant="primary" icon="plus" onClick={() => setApplyOpen(true)} disabled={!profile.data}>Apply for leave</Button>
            </div>
            <Async state={balances}>
                {(b) => (
                    <div className="grid grid-4">
                        {b.balances.map((t) => (
                            <StatCard
                                key={t.id}
                                icon="leave"
                                label={t.name}
                                value={t.remaining == null ? `${t.used} used` : `${t.remaining} left`}
                                hint={t.annual_quota == null ? `${t.pending} pending · no limit` : `of ${t.annual_quota} · ${t.used} used · ${t.pending} pending`}
                            />
                        ))}
                    </div>
                )}
            </Async>
            <Card title="My leave history" flush>
                <Async state={mine}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            empty={<EmptyState icon="leave" title="No leave requests yet" />}
                            onRowClick={(r) => setDetailId(r.id)}
                            columns={[
                                { key: "leave_type_name", label: "Type" },
                                { key: "dates", label: "Dates", render: (r) => `${range(r)}${r.half_day ? ` (${r.half_day_session})` : ""}` },
                                { key: "days", label: "Days" },
                                { key: "status", label: "Status", render: (r) => <><StatusBadge status={r.status} /> <span className="subtle">{stageText(r)}</span></> },
                                { key: "decision_remarks", label: "Remarks", render: (r) => r.decision_remarks || "—" },
                                {
                                    key: "actions",
                                    label: "",
                                    render: (r) =>
                                        r.status === "pending" || (r.status === "approved" && r.start_date > today) ? (
                                            <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setCancelId(r.id); }}>Cancel</Button>
                                        ) : null,
                                },
                            ]}
                        />
                    )}
                </Async>
            </Card>
            {applyOpen && (
                <ApplyModal
                    open
                    appliesTo={profile.data?.appliesTo}
                    onClose={() => setApplyOpen(false)}
                    onDone={() => {
                        setApplyOpen(false);
                        mine.reload();
                        balances.reload();
                    }}
                />
            )}
            <ConfirmDialog
                open={!!cancelId}
                title="Cancel leave request"
                message="Cancel this leave request? This cannot be undone."
                confirmLabel="Cancel leave"
                danger
                onClose={() => setCancelId(null)}
                onConfirm={async () => {
                    try {
                        await api.post(`/leave/requests/${cancelId}/cancel`);
                        toast.success("Leave cancelled");
                        mine.reload();
                        balances.reload();
                    } catch (e) {
                        toast.apiError(e, "Could not cancel");
                    }
                }}
            />
            {detailId && <RequestModal id={detailId} onClose={() => setDetailId(null)} />}
        </div>
    );
}

function Substitutes({ id }) {
    const subs = useApi(`/leave/requests/${id}/substitutes`);
    return (
        <Async state={subs}>
            {(d) =>
                !d.items.length ? (
                    <p className="muted">No timetabled classes during this leave.</p>
                ) : (
                    <div className="table-wrap">
                        <table className="table">
                            <thead><tr><th>Date</th><th>Period</th><th>Class</th><th>Free faculty (same department)</th></tr></thead>
                            <tbody>
                                {d.items.map((it) => (
                                    <tr key={`${it.date}-${it.slot.id}`}>
                                        <td>{DAYS[it.dayOfWeek]} {fmtDate(it.date)}</td>
                                        <td>{it.slot.period_label} <span className="subtle">{fmtTime(it.slot.start_time)}–{fmtTime(it.slot.end_time)}</span></td>
                                        <td>{it.slot.subject_code} · {it.slot.section_label}{it.slot.classroom_name ? ` · ${it.slot.classroom_name}` : ""}</td>
                                        <td>{it.candidates.length ? it.candidates.map((c) => `${c.full_name} (${c.periods_that_day})`).join(", ") : <Badge tone="danger">none free</Badge>}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )
            }
        </Async>
    );
}

function RequestModal({ id, onClose, onDecided }) {
    const toast = useToast();
    const req = useApi(`/leave/requests/${id}`);
    const [remarks, setRemarks] = useState("");
    const [busy, setBusy] = useState("");
    const [showSubs, setShowSubs] = useState(false);
    const decide = async (action) => {
        setBusy(action);
        try {
            const r = await api.post(`/leave/requests/${id}/decision`, { action, ...(remarks ? { remarks } : {}) });
            toast.success(`Leave ${r.outcome}`, r.excusedRecords ? `${r.excusedRecords} attendance record(s) excused` : undefined);
            onDecided?.();
            onClose();
        } catch (e) {
            toast.apiError(e, "Could not save decision");
        } finally {
            setBusy("");
        }
    };
    const r = req.data;
    return (
        <Modal
            open
            wide
            title={r ? `Leave #${r.id} · ${r.applicant_name}` : "Leave request"}
            onClose={onClose}
            footer={
                r?.canAct ? (
                    <>
                        <Button variant="danger" loading={busy === "reject"} disabled={!!busy || remarks.trim().length < 3} title={remarks.trim().length < 3 ? "Write a reason in Remarks to reject" : undefined} onClick={() => decide("reject")}>Reject</Button>
                        <Button variant="primary" loading={busy === "approve"} disabled={!!busy} onClick={() => decide("approve")}>Approve</Button>
                    </>
                ) : (
                    <Button onClick={onClose}>Close</Button>
                )
            }
        >
            <Async state={req}>
                {(d) => (
                    <div className="stack">
                        <dl className="kv">
                            <dt>Applicant</dt><dd>{d.applicant_name} <span className="subtle">{d.applicant_code} · {d.applicant_kind}{d.section_label ? ` · ${d.section_label}` : ""}{d.department_code ? ` · ${d.department_code}` : ""}</span></dd>
                            <dt>Type</dt><dd>{d.leave_type_name}</dd>
                            <dt>Dates</dt><dd>{range(d)}{d.half_day ? ` (${d.half_day_session} half)` : ""} · {d.days} day(s)</dd>
                            <dt>Reason</dt><dd>{d.reason}</dd>
                            <dt>Status</dt><dd><StatusBadge status={d.status} /> <span className="subtle">{stageText(d)}</span></dd>
                            {d.has_document && (
                                <>
                                    <dt>Document</dt>
                                    <dd><Button size="sm" icon="download" onClick={() => download(`/leave/requests/${d.id}/document`, d.document_name || "document")}>{d.document_name}</Button></dd>
                                </>
                            )}
                        </dl>
                        <ul className="list">
                            {d.actions.map((a, i) => (
                                <li key={i} className="list-item">
                                    <span><strong>{a.action}</strong>{a.stage ? ` at ${STAGE_LABEL[a.stage] || a.stage}` : ""} · {a.acted_by_name || "—"} <span className="subtle">{fmtDateTime(a.created_at)}</span>{a.remarks ? ` — ${a.remarks}` : ""}</span>
                                </li>
                            ))}
                        </ul>
                        {d.applicant_kind === "faculty" && (
                            <div>
                                <Button size="sm" icon="users" onClick={() => setShowSubs(!showSubs)}>{showSubs ? "Hide" : "Show"} substitute suggestions</Button>
                                {showSubs && <div className="mt-1"><Substitutes id={d.id} /></div>}
                            </div>
                        )}
                        {d.canAct && (
                            <Field label="Remarks" hint="Required when rejecting">
                                <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                            </Field>
                        )}
                    </div>
                )}
            </Async>
        </Modal>
    );
}

function Approvals() {
    const list = useApi("/leave/approvals");
    const [openId, setOpenId] = useState(null);
    return (
        <Card title="Awaiting my approval" flush>
            <Async state={list}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        onRowClick={(r) => setOpenId(r.id)}
                        empty={<EmptyState icon="check" title="Nothing waiting for you" />}
                        columns={[
                            { key: "applicant_name", label: "Applicant", render: (r) => <>{r.applicant_name} <div className="subtle">{r.applicant_kind} · {r.applicant_code}</div></> },
                            { key: "leave_type_name", label: "Type" },
                            { key: "dates", label: "Dates", render: (r) => range(r) },
                            { key: "days", label: "Days" },
                            { key: "stage", label: "Stage", render: (r) => <Badge tone="warning">{STAGE_LABEL[r.current_stage]}</Badge> },
                            { key: "reason", label: "Reason", render: (r) => <span className="subtle">{r.reason.slice(0, 60)}</span> },
                        ]}
                    />
                )}
            </Async>
            {openId && <RequestModal id={openId} onClose={() => setOpenId(null)} onDecided={list.reload} />}
        </Card>
    );
}

function Calendar() {
    const [from, setFrom] = useState(() => mondayOf());
    const [includePending, setIncludePending] = useState(false);
    const to = addDays(from, 6);
    const cal = useApi(`/leave/calendar${qs({ from, to, includePending: includePending ? "true" : "" })}`);
    const [openId, setOpenId] = useState(null);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    return (
        <Card
            title={`Week of ${fmtDate(from)}`}
            actions={
                <>
                    <label className="checkbox"><input type="checkbox" checked={includePending} onChange={(e) => setIncludePending(e.target.checked)} /> <span>Include pending</span></label>
                    <Button size="sm" onClick={() => setFrom(addDays(from, -7))}>‹ Prev</Button>
                    <Button size="sm" onClick={() => setFrom(mondayOf())}>This week</Button>
                    <Button size="sm" onClick={() => setFrom(addDays(from, 7))}>Next ›</Button>
                </>
            }
        >
            <Async state={cal}>
                {(rows) => (
                    <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
                        {days.map((d) => {
                            const on = rows.filter((r) => r.start_date <= d && r.end_date >= d);
                            return (
                                <div key={d} className="card" style={{ padding: 10 }}>
                                    <strong>{DAYS[parseIso(d).getDay() === 0 ? 7 : parseIso(d).getDay()]}</strong> <span className="subtle">{fmtDate(d)}</span>
                                    <div className="stack mt-1" style={{ gap: 6 }}>
                                        {on.length ? (
                                            on.map((r) => (
                                                <button key={r.id} type="button" className="btn btn-sm btn-ghost" style={{ justifyContent: "flex-start", textAlign: "left" }} onClick={() => setOpenId(r.id)}>
                                                    <span>
                                                        {r.applicant_name}
                                                        <div className="subtle">{r.leave_type_name}{r.half_day ? " (½)" : ""}{r.status === "pending" ? " · pending" : ""}</div>
                                                    </span>
                                                </button>
                                            ))
                                        ) : (
                                            <span className="subtle">Nobody on leave</span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Async>
            {openId && <RequestModal id={openId} onClose={() => setOpenId(null)} />}
        </Card>
    );
}

function AllRequests() {
    const [status, setStatus] = useState("");
    const [page, setPage] = useState(1);
    const list = useApi(`/leave/requests${qs({ status, page, pageSize: 25 })}`, { paged: true });
    const [openId, setOpenId] = useState(null);
    return (
        <Card
            title="Leave requests"
            actions={<Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="All statuses" options={["pending", "approved", "rejected", "cancelled"].map((s) => ({ value: s, label: s }))} />}
            flush
        >
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            onRowClick={(r) => setOpenId(r.id)}
                            empty={<EmptyState icon="leave" title="No leave requests" />}
                            columns={[
                                { key: "applicant_name", label: "Applicant" },
                                { key: "leave_type_name", label: "Type" },
                                { key: "dates", label: "Dates", render: (r) => range(r) },
                                { key: "days", label: "Days" },
                                { key: "status", label: "Status", render: (r) => <><StatusBadge status={r.status} /> <span className="subtle">{stageText(r)}</span></> },
                            ]}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
            {openId && <RequestModal id={openId} onClose={() => setOpenId(null)} />}
        </Card>
    );
}

export default function LeavePage() {
    const { can } = useAuth();
    const [params, setParams] = useSearchParams();
    const tabs = [
        can("leave.apply") && { value: "my", label: "My leave" },
        can("leave.approve") && { value: "approvals", label: "Approvals" },
        can("leave.read_all", "leave.approve") && { value: "calendar", label: "Calendar" },
        can("leave.read_all", "leave.approve") && { value: "all", label: "All requests" },
        can("leave.read_children") && { value: "children", label: "My children" },
    ].filter(Boolean);
    const requested = params.get("tab");
    const tab = tabs.some((t) => t.value === requested) ? requested : tabs[0]?.value;
    return (
        <div className="stack">
            <PageHeader title="Leave" subtitle="Apply, track balances and approve leave" />
            {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
            {tab === "my" && <MyLeave />}
            {tab === "approvals" && <Approvals />}
            {tab === "calendar" && <Calendar />}
            {(tab === "all" || tab === "children") && <AllRequests />}
            {!tab && <EmptyState icon="leave" title="Leave is not available for your account" />}
        </div>
    );
}
