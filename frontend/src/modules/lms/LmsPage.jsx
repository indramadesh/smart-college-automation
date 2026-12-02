import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useApi } from "../../hooks/useApi";
import Icon from "../../components/Icon";
import { Async, Badge, Card, EmptyState, PageHeader } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";

export default function LmsPage() {
    const { user } = useAuth();
    const subjects = useApi("/lms/subjects");
    const upcoming = useApi(user.student ? "/lms/assignments" : null);
    return (
        <>
            <PageHeader title="Learning" subtitle={user.faculty ? "Share materials, set assignments and grade submissions" : "Course materials and assignments for your subjects"} />
            {upcoming.data?.filter((a) => !a.my_submitted_at && new Date(a.extended_until || a.due_at) > new Date()).length > 0 && (
                <Card title="Due soon" className="mb-2" flush>
                    <ul className="list">
                        {upcoming.data
                            .filter((a) => !a.my_submitted_at && new Date(a.extended_until || a.due_at) > new Date())
                            .slice(0, 5)
                            .map((a) => (
                                <li key={a.id} className="list-item">
                                    <Icon name="clock" size={18} />
                                    <div style={{ flex: 1 }}>
                                        <Link to={`/lms/assignments/${a.id}`}>
                                            <strong>{a.title}</strong>
                                        </Link>
                                        <div className="subtle">
                                            {a.subject_code} · due {fmtDateTime(a.extended_until || a.due_at)}
                                        </div>
                                    </div>
                                    <Badge tone="warning">Not submitted</Badge>
                                </li>
                            ))}
                    </ul>
                </Card>
            )}
            <Async state={subjects} empty={<Card><EmptyState icon="lms" title="No subjects yet">Subjects appear here once they are allocated to your class.</EmptyState></Card>}>
                {(rows) => (
                    <div className="grid grid-3">
                        {rows.map((s) => (
                            <Link key={s.allocation_id} to={`/lms/subjects/${s.subject_id}/${s.section_id}`} className="card" style={{ color: "inherit", textDecoration: "none" }}>
                                <div className="card-body stack" style={{ gap: 8 }}>
                                    <div className="row between">
                                        <Badge tone="primary">{s.subject_code}</Badge>
                                        <span className="subtle">{s.section_label}</span>
                                    </div>
                                    <h3>{s.subject_name}</h3>
                                    <span className="muted">{s.faculty_name}</span>
                                    <div className="row subtle">
                                        <span>
                                            <Icon name="file" size={14} /> {s.material_count} materials
                                        </span>
                                        <span>
                                            <Icon name="edit" size={14} /> {s.assignment_count} assignments
                                        </span>
                                    </div>
                                </div>
                            </Link>
                        ))}
                    </div>
                )}
            </Async>
        </>
    );
}
