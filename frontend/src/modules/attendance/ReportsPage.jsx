import { useState } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { download, qs } from "../../services/api";
import { Async, Badge, Button, Card, DataTable, EmptyState, Input, PageHeader, Select, Tabs } from "../../components/ui";
import { fmtPct } from "../../utils/format";

function SectionReport() {
    const toast = useToast();
    const sections = useApi("/academics/sections");
    const [f, setF] = useState({ sectionId: "", subjectId: "", from: "", to: "" });
    const subjects = useApi(f.sectionId ? `/academics/allocations?sectionId=${f.sectionId}` : null);
    const report = useApi(f.sectionId ? `/attendance/reports/section${qs(f)}` : null);

    return (
        <>
            <div className="toolbar">
                <Select
                    value={f.sectionId}
                    placeholder="Select section…"
                    onChange={(e) => setF({ ...f, sectionId: e.target.value, subjectId: "" })}
                    options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))}
                />
                <Select
                    value={f.subjectId}
                    placeholder="All subjects"
                    onChange={(e) => setF({ ...f, subjectId: e.target.value })}
                    options={(subjects.data || []).map((a) => ({ value: a.subject_id, label: `${a.subject_code} ${a.subject_name}` }))}
                />
                <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From date" />
                <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To date" />
                <Button
                    icon="download"
                    disabled={!f.sectionId}
                    onClick={() => download(`/attendance/reports/section${qs({ ...f, format: "csv" })}`, "attendance.csv").catch((e) => toast.apiError(e))}
                >
                    Export CSV
                </Button>
            </div>
            {!f.sectionId ? (
                <Card>
                    <EmptyState icon="chart" title="Choose a section to see its attendance report" />
                </Card>
            ) : (
                <Async state={report}>
                    {(r) => (
                        <Card title={`${r.students.length} students · ${r.sessionsHeld} sessions held · threshold ${r.threshold}%`} flush>
                            <DataTable
                                rowKey="student_id"
                                rows={r.students}
                                empty={<EmptyState title="No attendance recorded for this selection" />}
                                columns={[
                                    { key: "student_code", label: "ID", render: (s) => <span className="mono subtle">{s.student_code}</span> },
                                    { key: "full_name", label: "Student", render: (s) => <Link to={`/students/${s.student_id}`}>{s.full_name}</Link> },
                                    ...r.subjects.map((code) => ({
                                        key: code,
                                        label: code,
                                        className: "right",
                                        render: (s) => {
                                            const v = s.subjects[code]?.percent;
                                            return <span style={{ color: v != null && v < r.threshold ? "var(--danger)" : undefined }}>{fmtPct(v)}</span>;
                                        },
                                    })),
                                    { key: "percent", label: "Overall", className: "right", render: (s) => <Badge tone={s.shortage ? "danger" : "success"}>{fmtPct(s.percent)}</Badge> },
                                ]}
                            />
                        </Card>
                    )}
                </Async>
            )}
        </>
    );
}

function ShortageReport() {
    const toast = useToast();
    const depts = useApi("/academics/departments");
    const [f, setF] = useState({ departmentId: "", threshold: "" });
    const report = useApi(`/attendance/reports/shortage${qs(f)}`);
    return (
        <>
            <div className="toolbar">
                <Select value={f.departmentId} placeholder="All departments" onChange={(e) => setF({ ...f, departmentId: e.target.value })} options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} />
                <Input type="number" min={0} max={100} placeholder="Threshold % (default)" value={f.threshold} onChange={(e) => setF({ ...f, threshold: e.target.value })} />
                <Button icon="download" onClick={() => download(`/attendance/reports/shortage${qs({ ...f, format: "csv" })}`, "shortage.csv").catch((e) => toast.apiError(e))}>
                    Export CSV
                </Button>
            </div>
            <Async state={report}>
                {(r) => (
                    <Card title={`${r.students.length} student(s) below ${r.threshold}%`} flush>
                        <DataTable
                            rowKey="student_id"
                            rows={r.students}
                            empty={<EmptyState icon="check" title="No students below the threshold" />}
                            columns={[
                                { key: "student_code", label: "ID", render: (s) => <span className="mono subtle">{s.student_code}</span> },
                                { key: "full_name", label: "Student", render: (s) => <Link to={`/students/${s.student_id}`}>{s.full_name}</Link> },
                                { key: "department_code", label: "Dept" },
                                { key: "section_label", label: "Section" },
                                { key: "attended", label: "Attended", render: (s) => `${s.attended} / ${s.total}` },
                                { key: "percent", label: "%", render: (s) => <Badge tone="danger">{fmtPct(s.percent)}</Badge> },
                            ]}
                        />
                    </Card>
                )}
            </Async>
        </>
    );
}

export default function ReportsPage() {
    const [tab, setTab] = useState("section");
    return (
        <>
            <PageHeader title="Attendance reports" subtitle="Section-wise percentages, shortage lists and CSV exports" back={<Link to="/attendance" className="subtle">← Attendance</Link>} />
            <Tabs value={tab} onChange={setTab} tabs={[{ value: "section", label: "Section report" }, { value: "shortage", label: "Shortage list" }]} />
            {tab === "section" ? <SectionReport /> : <ShortageReport />}
        </>
    );
}
