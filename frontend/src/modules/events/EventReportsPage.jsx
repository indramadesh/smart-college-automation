// Event participation statistics and credits by department, with CSV export.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { download, qs } from "../../services/api";
import { Async, Button, Card, DataTable, Field, Input, PageHeader, Select, StatCard, StatusBadge } from "../../components/ui";
import { fmtDate, fmtPct } from "../../utils/format";
import { categoryLabel, fmtCredits } from "./eventsConstants";

export default function EventReportsPage() {
    const toast = useToast();
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [departmentId, setDepartmentId] = useState("");
    const depts = useApi("/events/departments");
    const filter = qs({ from, to, departmentId });
    const participation = useApi(`/events/reports/participation${filter}`);
    const credits = useApi(`/events/reports/credits-by-department${filter}`);
    const exportCsv = (path, name) => download(`${path}${qs({ from, to, departmentId, format: "csv" })}`, name).catch((e) => toast.apiError(e, "Export failed"));
    return (
        <>
            <PageHeader
                title="Event reports"
                back={
                    <Link to="/events" className="subtle">
                        ← Events
                    </Link>
                }
            />
            <Card>
                <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
                    <Field label="From">
                        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                    </Field>
                    <Field label="To">
                        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                    </Field>
                    <Field label="Department">
                        <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} placeholder="All" options={(depts.data || []).map((d) => ({ value: d.id, label: d.code }))} />
                    </Field>
                </div>
            </Card>
            <Async state={participation}>
                {(p) => (
                    <div className="stack mt-1">
                        <div className="grid grid-4">
                            <StatCard icon="event" label="Events" value={p.totals.events} />
                            <StatCard icon="users" label="Registrations" value={p.totals.registered} />
                            <StatCard icon="check" label="Attendances" value={p.totals.attended} hint={p.totals.registered ? `${fmtPct((p.totals.attended / p.totals.registered) * 100)} turnout` : null} />
                            <StatCard icon="award" label="Credits awarded" value={fmtCredits(p.totals.credits)} />
                        </div>
                        <Card title="Participation by event" flush actions={<Button size="sm" icon="download" onClick={() => exportCsv("/events/reports/participation", "event-participation.csv")}>CSV</Button>}>
                            <DataTable
                                rows={p.events}
                                columns={[
                                    { key: "title", label: "Event", render: (e) => <Link to={`/events/${e.id}`}>{e.title}</Link> },
                                    { key: "category", label: "Category", render: (e) => categoryLabel(e.category) },
                                    { key: "start_at", label: "Date", render: (e) => fmtDate(e.start_at) },
                                    { key: "status", label: "Status", render: (e) => <StatusBadge status={e.status} /> },
                                    { key: "registered", label: "Registered", className: "right" },
                                    { key: "attended", label: "Attended", className: "right" },
                                    { key: "attendance_percent", label: "Turnout", className: "right", render: (e) => fmtPct(e.attendance_percent) },
                                    { key: "credits_awarded", label: "Credits", className: "right", render: (e) => fmtCredits(e.credits_awarded) },
                                ]}
                            />
                        </Card>
                    </div>
                )}
            </Async>
            <div className="mt-1">
                <Async state={credits}>
                    {(c) => (
                        <Card title={`Credits by department (requirement: ${c.required})`} flush actions={<Button size="sm" icon="download" onClick={() => exportCsv("/events/reports/credits-by-department", "credits-by-department.csv")}>CSV</Button>}>
                            <DataTable
                                rowKey="department_id"
                                rows={c.departments}
                                columns={[
                                    { key: "code", label: "Department", render: (d) => <><strong>{d.code}</strong> <span className="subtle">{d.name}</span></> },
                                    { key: "students", label: "Active students", className: "right" },
                                    { key: "students_with_credits", label: "With credits", className: "right" },
                                    { key: "total_credits", label: "Total", className: "right", render: (d) => fmtCredits(d.total_credits) },
                                    { key: "avg_credits", label: "Average", className: "right", render: (d) => fmtCredits(d.avg_credits) },
                                    { key: "met_requirement", label: "Met requirement", className: "right" },
                                ]}
                            />
                        </Card>
                    )}
                </Async>
            </div>
        </>
    );
}
