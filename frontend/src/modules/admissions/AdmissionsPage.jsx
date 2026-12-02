// Admissions workspace. Route: /admissions
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import { Async, Badge, Button, Card, DataTable, EmptyState, Input, PageHeader, Pagination, Select, StatCard, StatusBadge, Tabs } from "../../components/ui";
import { fmtDate } from "../../utils/format";

const STATUSES = ["submitted", "under_review", "shortlisted", "approved", "waitlisted", "rejected", "enrolled"];

function Applications({ courses }) {
    const navigate = useNavigate();
    const [filters, setFilters] = useState({ status: "", courseId: "", search: "" });
    const [page, setPage] = useState(1);
    const q = qs({ ...filters, page, pageSize: 25 });
    const list = useApi(`/admissions/applications${q}`, { paged: true });
    const setF = (k) => (e) => {
        setFilters({ ...filters, [k]: e.target.value });
        setPage(1);
    };
    return (
        <Card
            title="Applications"
            actions={<Button size="sm" icon="download" onClick={() => download(`/admissions/applications${qs({ ...filters, format: "csv" })}`, "applications.csv")}>Export CSV</Button>}
            flush
        >
            <div className="toolbar" style={{ padding: "12px 12px 0" }}>
                <Input placeholder="Search name, email, application no…" value={filters.search} onChange={setF("search")} />
                <Select value={filters.status} onChange={setF("status")} placeholder="All statuses" options={STATUSES.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))} />
                <Select value={filters.courseId} onChange={setF("courseId")} placeholder="All courses" options={courses.map((c) => ({ value: c.course_id, label: c.code }))} />
            </div>
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            onRowClick={(r) => navigate(`/admissions/applications/${r.id}`)}
                            empty={<EmptyState icon="inbox" title="No applications" />}
                            columns={[
                                { key: "application_no", label: "Application", render: (r) => <span className="mono">{r.application_no}</span> },
                                { key: "full_name", label: "Name" },
                                { key: "course_code", label: "Course" },
                                { key: "marks_percent", label: "Marks %" },
                                { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                { key: "created_at", label: "Submitted", render: (r) => fmtDate(r.created_at) },
                            ]}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
        </Card>
    );
}

function Merit({ courses }) {
    const [courseId, setCourseId] = useState("");
    const merit = useApi(courseId ? `/admissions/merit?courseId=${courseId}` : null);
    return (
        <Card
            title="Merit list"
            actions={
                <>
                    <Select value={courseId} onChange={(e) => setCourseId(e.target.value)} placeholder="Select course…" options={courses.map((c) => ({ value: c.course_id, label: `${c.code} — ${c.name}` }))} />
                    <Button size="sm" icon="download" disabled={!courseId} onClick={() => download(`/admissions/merit?courseId=${courseId}&format=csv`, "merit-list.csv")}>CSV</Button>
                </>
            }
            flush
        >
            {!courseId ? (
                <EmptyState icon="award" title="Choose a course to see its merit list" />
            ) : (
                <Async state={merit}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            columns={[
                                { key: "rank", label: "Rank" },
                                { key: "application_no", label: "Application", render: (r) => <Link to={`/admissions/applications/${r.id}`} className="mono">{r.application_no}</Link> },
                                { key: "full_name", label: "Name" },
                                { key: "marks_percent", label: "Marks %" },
                                { key: "previous_board", label: "Board" },
                                { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                            ]}
                        />
                    )}
                </Async>
            )}
        </Card>
    );
}

function SettingRow({ row, canManage, onSaved }) {
    const toast = useToast();
    const [v, setV] = useState({ isOpen: row.is_open, intakeCapacity: row.intake_capacity ?? "", lastDate: row.last_date || "" });
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            await api.put(`/admissions/settings/${row.course_id}`, {
                isOpen: v.isOpen,
                intakeCapacity: v.intakeCapacity === "" ? null : Number(v.intakeCapacity),
                lastDate: v.lastDate || null,
            });
            toast.success("Intake settings saved", row.code);
            onSaved();
        } catch (e) {
            toast.apiError(e, "Could not save");
        } finally {
            setBusy(false);
        }
    };
    return (
        <tr>
            <td>
                <strong>{row.code}</strong>
                <div className="subtle">{row.name} · {row.department_name}</div>
            </td>
            <td>
                <label className="row" style={{ gap: 6 }}>
                    <input type="checkbox" disabled={!canManage} checked={v.isOpen} onChange={(e) => setV({ ...v, isOpen: e.target.checked })} />
                    {v.isOpen ? <Badge tone="success">open</Badge> : <Badge>closed</Badge>}
                </label>
            </td>
            <td><Input type="number" min="1" disabled={!canManage} value={v.intakeCapacity} onChange={(e) => setV({ ...v, intakeCapacity: e.target.value })} style={{ width: 100 }} /></td>
            <td><Input type="date" disabled={!canManage} value={v.lastDate} onChange={(e) => setV({ ...v, lastDate: e.target.value })} /></td>
            <td>{row.applications} / {row.enrolled}</td>
            <td>{canManage && <Button size="sm" variant="primary" loading={busy} onClick={save}>Save</Button>}</td>
        </tr>
    );
}

function Settings({ state, canManage }) {
    return (
        <Card title="Intake settings" flush>
            <Async state={state}>
                {(rows) => (
                    <div className="table-wrap">
                        <table className="table">
                            <thead>
                                <tr><th>Course</th><th>Admissions</th><th>Capacity</th><th>Last date</th><th>Applied / enrolled</th><th /></tr>
                            </thead>
                            <tbody>
                                {rows.map((r) => (
                                    <SettingRow key={`${r.course_id}-${r.updated_at || ""}`} row={r} canManage={canManage} onSaved={state.reload} />
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Async>
        </Card>
    );
}

export default function AdmissionsPage() {
    const { can } = useAuth();
    const [tab, setTab] = useState("applications");
    const stats = useApi("/admissions/stats");
    const settings = useApi("/admissions/settings");
    const courses = settings.data || [];
    const s = stats.data || {};
    return (
        <div className="stack">
            <PageHeader
                title="Admissions"
                subtitle="Online applications, merit lists and enrollment"
                actions={
                    <>
                        <a className="btn" href="/apply" target="_blank" rel="noreferrer">Public form</a>
                        {can("students.manage") && <Link className="btn btn-primary" to="/admissions/new-student">Add new student</Link>}
                    </>
                }
            />
            <div className="grid grid-4">
                <StatCard icon="inbox" label="Total applications" value={s.total} />
                <StatCard icon="clock" label="Awaiting review" value={(s.submitted || 0) + (s.under_review || 0)} tone="warning" />
                <StatCard icon="check" label="Approved" value={s.approved} tone="success" />
                <StatCard icon="students" label="Enrolled" value={s.enrolled} tone="info" />
            </div>
            <Tabs
                value={tab}
                onChange={setTab}
                tabs={[
                    { value: "applications", label: "Applications" },
                    { value: "merit", label: "Merit list" },
                    { value: "settings", label: "Intake settings" },
                ]}
            />
            {tab === "applications" && <Applications courses={courses} />}
            {tab === "merit" && <Merit courses={courses} />}
            {tab === "settings" && <Settings state={settings} canManage={can("admissions.manage")} />}
        </div>
    );
}
