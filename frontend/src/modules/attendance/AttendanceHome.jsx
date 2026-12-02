import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Donut, PercentBars } from "../../components/Charts";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, StatusBadge, Tabs } from "../../components/ui";
import { fmtDateTime, fmtPct } from "../../utils/format";

/* ---------------- Student / parent view ---------------- */
function MyAttendance() {
    const { user, can } = useAuth();
    const [childId, setChildId] = useState("");
    const summary = useApi(`/attendance/me/summary${qs({ studentId: childId })}`);
    const history = useApi(`/attendance/me/history${qs({ studentId: childId })}`);
    const [historyLimit, setHistoryLimit] = useState(20);
    const active = useApi(can("attendance.mark") ? "/attendance/active" : null);
    const isStudent = !!user.student;

    return (
        <>
            <PageHeader
                title={isStudent ? "My attendance" : "Attendance"}
                subtitle={isStudent ? "Scan the QR code in class, then verify your face." : "Your child's attendance across subjects"}
                actions={
                    isStudent && (
                        <>
                            <Link to="/attendance/face" className="btn">
                                <Icon name="face" /> Face registration
                            </Link>
                            <Link to="/attendance/scan" className="btn btn-primary">
                                <Icon name="qr" /> Mark attendance
                            </Link>
                        </>
                    )
                }
            />
            {!isStudent && <ChildPicker value={childId} onChange={setChildId} />}
            {active.data?.length > 0 && (
                <div className="stack mb-2">
                    {active.data.map((s) => (
                        <div key={s.id} className={`alert ${s.marked ? "success" : "info"}`}>
                            <Icon name={s.marked ? "check" : "qr"} size={18} />
                            <span style={{ flex: 1 }}>
                                <strong>{s.subject_code}</strong> attendance is open ({s.faculty_name}) — closes {fmtDateTime(s.expires_at)}.
                            </span>
                            {s.marked ? <Badge tone="success">Marked</Badge> : <Link to="/attendance/scan" className="btn btn-sm btn-primary">Mark now</Link>}
                        </div>
                    ))}
                </div>
            )}
            <Async state={summary}>
                {(s) => (
                    <div className="stack">
                        {s.overall.shortage && (
                            <div className="alert danger">
                                <Icon name="alert" size={18} /> Overall attendance {fmtPct(s.overall.percent)} is below the required {s.threshold}%.
                            </div>
                        )}
                        <div className="grid grid-3">
                            <Card title="Overall">
                                <div className="row" style={{ gap: 20 }}>
                                    <Donut percent={s.overall.percent} threshold={s.threshold} />
                                    <div>
                                        <div>
                                            <strong>{s.overall.attended}</strong> / {s.overall.total} classes
                                        </div>
                                        <div className="subtle">Required {s.threshold}%</div>
                                    </div>
                                </div>
                            </Card>
                            <Card title="By subject" className="span-2">
                                {s.subjects.length ? (
                                    <PercentBars threshold={s.threshold} items={s.subjects.map((x) => ({ label: x.subject_code, percent: x.percent, hint: `${x.subject_name}: ${x.attended}/${x.total}` }))} />
                                ) : (
                                    <EmptyState title="No attendance recorded yet" />
                                )}
                            </Card>
                        </div>
                        <Card title="History" flush>
                            <Async state={history}>
                                {(rows) => (
                                    <>
                                    <DataTable
                                        rows={rows.slice(0, historyLimit)}
                                        empty={<EmptyState title="No records yet" />}
                                        columns={[
                                            { key: "started_at", label: "Date", render: (r) => fmtDateTime(r.started_at) },
                                            { key: "subject_code", label: "Subject", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                                            { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                            { key: "method", label: "Method", render: (r) => <span className="subtle">{r.method.replace("_", " + ").replace("auto + absent", "not marked")}</span> },
                                            { key: "correction_reason", label: "Note", render: (r) => r.correction_reason || "" },
                                        ]}
                                    />
                                    {rows.length > historyLimit && (
                                        <div className="pagination">
                                            <span>
                                                Showing {historyLimit} of {rows.length}
                                            </span>
                                            <Button size="sm" onClick={() => setHistoryLimit((n) => n + 20)}>
                                                Show more
                                            </Button>
                                        </div>
                                    )}
                                    </>
                                )}
                            </Async>
                        </Card>
                    </div>
                )}
            </Async>
        </>
    );
}

function ChildPicker({ value, onChange }) {
    const dash = useApi("/dashboard");
    const kids = dash.data?.children || [];
    if (kids.length < 2) return null;
    return (
        <div className="toolbar">
            <Select value={value} onChange={(e) => onChange(e.target.value)} options={kids.map((k) => ({ value: k.id, label: `${k.full_name} (${k.student_code})` }))} />
        </div>
    );
}

/* ---------------- Faculty / admin view ---------------- */
function StartSessionModal({ open, onClose }) {
    const { user } = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const allocs = useApi(open ? `/academics/allocations${qs({ facultyId: user.faculty?.id })}` : null);
    const [form, setForm] = useState({ allocationId: "", durationMinutes: 15, requireFace: true, topic: "" });
    const [busy, setBusy] = useState(false);

    const start = async () => {
        setBusy(true);
        try {
            const s = await api.post("/attendance/sessions", {
                allocationId: Number(form.allocationId),
                durationMinutes: Number(form.durationMinutes),
                requireFace: form.requireFace,
                topic: form.topic || undefined,
            });
            navigate(`/attendance/sessions/${s.id}`);
        } catch (err) {
            toast.apiError(err, "Could not start session");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            title="Start attendance session"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="qr" disabled={!form.allocationId} loading={busy} onClick={start}>
                        Start & show QR
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Class and subject">
                    <Select
                        value={form.allocationId}
                        placeholder={allocs.loading ? "Loading…" : "Select…"}
                        onChange={(e) => setForm({ ...form, allocationId: e.target.value })}
                        options={(allocs.data || []).map((a) => ({ value: a.id, label: `${a.section_label} · ${a.subject_code} ${a.subject_name}` }))}
                    />
                </Field>
                <div className="form-grid">
                    <Field label="Open for (minutes)">
                        <Input type="number" min={1} max={180} value={form.durationMinutes} onChange={(e) => setForm({ ...form, durationMinutes: e.target.value })} />
                    </Field>
                    <Field label="Topic (optional)">
                        <Input value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="e.g. Binary trees" />
                    </Field>
                </div>
                <label className="checkbox">
                    <input type="checkbox" checked={form.requireFace} onChange={(e) => setForm({ ...form, requireFace: e.target.checked })} />
                    <span>
                        Require face verification <span className="subtle">(recommended — prevents proxy attendance)</span>
                    </span>
                </label>
            </div>
        </Modal>
    );
}

function SessionsView() {
    const { can } = useAuth();
    const [status, setStatus] = useState("");
    const [page, setPage] = useState(1);
    const [startOpen, setStartOpen] = useState(false);
    const navigate = useNavigate();
    const sessions = useApi(`/attendance/sessions${qs({ status, page, pageSize: 15 })}`, { paged: true });
    return (
        <>
            <PageHeader
                title="Attendance"
                subtitle="Start a session, project the rotating QR code, and watch attendance arrive live."
                actions={
                    <>
                        {can("attendance.read_all") && (
                            <Link to="/attendance/reports" className="btn">
                                <Icon name="chart" /> Reports
                            </Link>
                        )}
                        {can("attendance.session_manage") && (
                            <Button variant="primary" icon="plus" onClick={() => setStartOpen(true)}>
                                Start session
                            </Button>
                        )}
                    </>
                }
            />
            <Card flush>
                <div style={{ padding: "12px 14px 0" }}>
                    <Tabs
                        value={status}
                        onChange={(v) => {
                            setStatus(v);
                            setPage(1);
                        }}
                        tabs={[
                            { value: "", label: "All sessions" },
                            { value: "active", label: "Active" },
                            { value: "closed", label: "Closed" },
                        ]}
                    />
                </div>
                <Async state={sessions}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={(r) => navigate(`/attendance/sessions/${r.id}`)}
                                empty={<EmptyState icon="qr" title="No sessions yet" action={can("attendance.session_manage") && <Button variant="primary" onClick={() => setStartOpen(true)}>Start your first session</Button>} />}
                                columns={[
                                    { key: "started_at", label: "Started", render: (r) => fmtDateTime(r.started_at) },
                                    { key: "subject_code", label: "Subject", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                                    { key: "section_label", label: "Section" },
                                    { key: "faculty_name", label: "Faculty" },
                                    { key: "present", label: "Present", render: (r) => `${r.present} / ${r.enrolled}` },
                                    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                ]}
                            />
                            <Pagination meta={sessions.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <StartSessionModal open={startOpen} onClose={() => setStartOpen(false)} />
        </>
    );
}

export default function AttendanceHome() {
    const { can } = useAuth();
    if (can("attendance.session_manage", "attendance.read_all")) return <SessionsView />;
    return <MyAttendance />;
}
