// Lab staff: my labs and their timetable. Route: /staff/my-labs
import { useApi } from "../../hooks/useApi";
import { Async, Card, DataTable, EmptyState, PageHeader } from "../../components/ui";
import { DAYS, fmtTime } from "../../utils/format";

export default function MyLabsPage() {
    const me = useApi("/staff/me");
    return (
        <div className="stack">
            <PageHeader title="My labs" subtitle="Lab classrooms assigned to you and the classes timetabled in them" />
            <Async state={me}>
                {(s) => (
                    <>
                        <Card title={`${s.full_name} · ${s.employee_code}`}>
                            {s.labs.length ? (
                                <div className="row" style={{ flexWrap: "wrap" }}>
                                    {s.labs.map((l) => (
                                        <span key={l.id} className="badge info">{l.name}{l.building ? ` · ${l.building}` : ""}</span>
                                    ))}
                                </div>
                            ) : (
                                <p className="muted">No labs assigned yet. Ask the administrator to assign your labs.</p>
                            )}
                        </Card>
                        <Card title="Lab timetable" flush>
                            <DataTable
                                rows={s.labTimetable}
                                empty={<EmptyState icon="timetable" title="No classes scheduled in your labs" />}
                                columns={[
                                    { key: "day_of_week", label: "Day", render: (r) => DAYS[r.day_of_week] },
                                    { key: "period_label", label: "Period", render: (r) => <>{r.period_label} <span className="subtle">{fmtTime(r.start_time)}–{fmtTime(r.end_time)}</span></> },
                                    { key: "classroom_name", label: "Lab" },
                                    { key: "subject", label: "Subject", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                                    { key: "section_label", label: "Section" },
                                    { key: "faculty_name", label: "Faculty" },
                                ]}
                            />
                        </Card>
                    </>
                )}
            </Async>
        </div>
    );
}
