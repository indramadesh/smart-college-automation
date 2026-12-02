import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useApi } from "../../hooks/useApi";
import { Donut, PercentBars, TrendChart } from "../../components/Charts";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, PageHeader, StatCard, StatusBadge } from "../../components/ui";
import { firstName, fmtDate, fmtDateTime, fmtPct, fmtTime } from "../../utils/format";

const greeting = () => {
    const h = new Date().getHours();
    return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

function TodayClasses({ slots, showSection, showFaculty }) {
    if (!slots?.length) return <EmptyState icon="timetable" title="No classes today" />;
    return (
        <ul className="list">
            {slots.map((s) => (
                <li key={s.id} className="list-item">
                    <div className="mono subtle" style={{ width: 92 }}>
                        {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                    </div>
                    <div style={{ flex: 1 }}>
                        <strong>
                            {s.subject_code} · {s.subject_name}
                        </strong>
                        <div className="subtle">
                            {[showSection && s.section_label, showFaculty && s.faculty_name, s.classroom_name].filter(Boolean).join(" · ")}
                        </div>
                    </div>
                </li>
            ))}
        </ul>
    );
}

function InstitutionView({ d }) {
    return (
        <div className="stack">
            <div className="grid grid-4">
                <StatCard icon="students" label="Active students" value={d.totals.students} />
                <StatCard icon="faculty" label="Faculty" value={d.totals.faculty} />
                <StatCard icon="attendance" tone={d.today.percent != null && d.today.percent < d.threshold ? "warning" : "success"} label="Attendance today" value={fmtPct(d.today.percent)} hint={`${d.today.sessions} session(s)`} />
                <StatCard icon="alert" tone={d.shortageCount ? "danger" : "success"} label={`Below ${d.threshold}% attendance`} value={d.shortageCount} />
            </div>
            <div className="grid grid-3">
                <Card title="Attendance trend · last 14 days" className="span-2">
                    <TrendChart points={d.attendanceTrend} threshold={d.threshold} />
                </Card>
                <Card title="By department · 30 days">
                    {d.attendanceByDepartment.length ? (
                        <PercentBars threshold={d.threshold} items={d.attendanceByDepartment.map((x) => ({ label: x.code, percent: x.percent, hint: `${x.name} · ${x.sessions} sessions` }))} />
                    ) : (
                        <EmptyState title="No departments" />
                    )}
                </Card>
            </div>
            <div className="grid grid-2">
                <Card title="Live attendance sessions" flush>
                    <DataTable
                        rows={d.activeSessions}
                        empty={<EmptyState icon="qr" title="No session is running right now" />}
                        columns={[
                            { key: "subject_code", label: "Subject" },
                            { key: "section_label", label: "Section" },
                            { key: "faculty_name", label: "Faculty" },
                            { key: "present", label: "Present", render: (r) => `${r.present}/${r.enrolled}` },
                        ]}
                    />
                </Card>
                <Card
                    title="Attendance shortage"
                    flush
                    actions={
                        <Link to="/attendance/reports" className="btn btn-sm">
                            Full report
                        </Link>
                    }
                >
                    <DataTable
                        rowKey="student_id"
                        rows={d.shortageTop}
                        empty={<EmptyState icon="check" title="No students below the threshold" />}
                        columns={[
                            { key: "full_name", label: "Student", render: (r) => <Link to={`/students/${r.student_id}`}>{r.full_name}</Link> },
                            { key: "section_label", label: "Section" },
                            { key: "percent", label: "Attendance", render: (r) => <Badge tone="danger">{fmtPct(r.percent)}</Badge> },
                        ]}
                    />
                </Card>
            </div>
        </div>
    );
}

function FacultyView({ d }) {
    return (
        <div className="stack">
            <div className="grid grid-4">
                <StatCard icon="lms" label="Subjects taught" value={d.allocations.length} />
                <StatCard icon="timetable" label="Classes today" value={d.todaysClasses.length} />
                <StatCard icon="file" tone={d.pendingEvaluations ? "warning" : "success"} label="Submissions to grade" value={d.pendingEvaluations} />
                <div className="card stat">
                    <Link to="/attendance" className="btn btn-primary btn-block btn-lg">
                        <Icon name="qr" /> Start attendance
                    </Link>
                </div>
            </div>
            <div className="grid grid-2">
                <Card title="Today's classes" flush>
                    <TodayClasses slots={d.todaysClasses} showSection />
                </Card>
                <Card title="Recent attendance sessions" flush>
                    <DataTable
                        rows={d.recentSessions}
                        empty={<EmptyState icon="qr" title="No sessions yet" />}
                        columns={[
                            { key: "started_at", label: "When", render: (r) => <Link to={`/attendance/sessions/${r.id}`}>{fmtDateTime(r.started_at)}</Link> },
                            { key: "subject_code", label: "Subject" },
                            { key: "section_label", label: "Section" },
                            { key: "present", label: "Present", render: (r) => `${r.present}/${r.enrolled}` },
                            { key: "status", label: "", render: (r) => <StatusBadge status={r.status} /> },
                        ]}
                    />
                </Card>
            </div>
        </div>
    );
}

function StudentView({ d, name }) {
    const a = d.attendance;
    return (
        <div className="stack">
            {a.overall.shortage && (
                <div className="alert danger">
                    <Icon name="alert" size={18} /> {name ? `${name}'s` : "Your"} overall attendance is {fmtPct(a.overall.percent)}, below the required {a.threshold}%.
                </div>
            )}
            <div className="grid grid-3">
                <Card title="Attendance">
                    <div className="row" style={{ gap: 20 }}>
                        <Donut percent={a.overall.percent} threshold={a.threshold} />
                        <div className="stack" style={{ gap: 4 }}>
                            <span>
                                <strong>{a.overall.attended}</strong> of {a.overall.total} classes attended
                            </span>
                            <span className="subtle">Required: {a.threshold}%</span>
                            {!name && (
                                <Link to="/attendance/scan" className="btn btn-primary btn-sm mt-1">
                                    <Icon name="qr" /> Mark attendance
                                </Link>
                            )}
                        </div>
                    </div>
                </Card>
                <Card title="Subject-wise" className="span-2">
                    {a.subjects.length ? (
                        <PercentBars threshold={a.threshold} items={a.subjects.map((s) => ({ label: s.subject_code, percent: s.percent, hint: s.subject_name }))} />
                    ) : (
                        <EmptyState title="No attendance recorded yet" />
                    )}
                </Card>
            </div>
            <div className="grid grid-3">
                <Card title="Today's classes" flush>
                    <TodayClasses slots={d.todaysClasses} showFaculty />
                </Card>
                <Card title="Upcoming assignments" flush>
                    {d.upcomingAssignments.length ? (
                        <ul className="list">
                            {d.upcomingAssignments.map((x) => (
                                <li key={x.id} className="list-item">
                                    <div style={{ flex: 1 }}>
                                        <Link to={`/lms/assignments/${x.id}`}>
                                            <strong>{x.title}</strong>
                                        </Link>
                                        <div className="subtle">
                                            {x.subject_code} · due {fmtDateTime(x.due_at)}
                                        </div>
                                    </div>
                                    {x.submitted ? <Badge tone="success">Submitted</Badge> : <Badge tone="warning">Pending</Badge>}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <EmptyState icon="check" title="Nothing due" />
                    )}
                </Card>
                <Card title="New materials" flush>
                    {d.recentMaterials.length ? (
                        <ul className="list">
                            {d.recentMaterials.map((m) => (
                                <li key={m.id} className="list-item">
                                    <Icon name="file" size={18} />
                                    <div style={{ flex: 1 }}>
                                        <strong>{m.title}</strong>
                                        <div className="subtle">
                                            {m.subject_code} · {fmtDate(m.created_at)}
                                        </div>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <EmptyState icon="lms" title="No materials yet" />
                    )}
                </Card>
            </div>
        </div>
    );
}

/** Is a work item "all clear"? (zero count or ₹0) */
const isClear = (w) => w.value === 0 || w.value === "0" || w.value === "₹0";

/**
 * "Your work": the person's own duties, calm by default.
 * Items that need action come first as cards; today's numbers follow; all-clear items shrink to chips.
 */
function WorkPanel({ items }) {
    if (!items?.length) return null;
    const attention = items.filter((w) => !isClear(w) && (w.tone === "warning" || w.tone === "danger"));
    const info = items.filter((w) => !isClear(w) && !attention.includes(w));
    const clear = items.filter(isClear);
    const WorkCard = ({ w }) => (
        <Link to={w.link} className={`work-card ${w.tone || ""}`}>
            <div className="icon">
                <Icon name={w.icon} />
            </div>
            <div style={{ minWidth: 0 }}>
                <div className="value">{w.value}</div>
                <div className="title">{w.title}</div>
                {w.hint && <div className="hint">{w.hint}</div>}
            </div>
            <Icon name="chevronRight" className="go" size={18} />
        </Link>
    );
    return (
        <section className="stack" style={{ gap: 14 }} aria-label="Your work">
            {attention.length > 0 && (
                <div>
                    <div className="section-title">
                        <h2>Needs your attention</h2>
                        <Badge tone="warning">{attention.length}</Badge>
                    </div>
                    <div className="work-grid">
                        {attention.map((w) => (
                            <WorkCard key={w.key} w={w} />
                        ))}
                    </div>
                </div>
            )}
            {info.length > 0 && (
                <div>
                    <div className="section-title">
                        <h2>{attention.length ? "Today" : "Your work"}</h2>
                    </div>
                    <div className="work-grid">
                        {info.map((w) => (
                            <WorkCard key={w.key} w={w} />
                        ))}
                    </div>
                </div>
            )}
            {clear.length > 0 && (
                <div className="chips" aria-label="All clear">
                    {!attention.length && !info.length && <span className="muted">All clear —</span>}
                    {clear.map((w) => (
                        <Link key={w.key} to={w.link} className="chip">
                            <Icon name="check" /> {w.title}: <strong>{w.value}</strong>
                        </Link>
                    ))}
                </div>
            )}
        </section>
    );
}

export default function DashboardPage() {
    const { user } = useAuth();
    const state = useApi("/dashboard");
    return (
        <>
            <PageHeader
                title={`${greeting()}, ${firstName(user.fullName)}`}
                subtitle={[new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" }), ...(user.duties || [])].join(" · ")}
                actions={<Button icon="refresh" onClick={state.reload} aria-label="Refresh" />}
            />
            <Async state={state}>
                {(d) => (
                    <div className="stack" style={{ gap: 28 }}>
                        {user.student && !user.student.faceRegistered && (
                            <div className="alert warning">
                                <Icon name="face" size={18} />
                                <span>
                                    Register your face once to mark attendance. <Link to="/attendance/face">Register now →</Link>
                                </span>
                            </div>
                        )}
                        <WorkPanel items={d.work} />
                        {d.institution && <InstitutionView d={d.institution} />}
                        {d.faculty && <FacultyView d={d.faculty} />}
                        {d.student && <StudentView d={d.student} />}
                        {d.children?.map((c) => (
                            <div key={c.id} className="stack">
                                <h2>
                                    {c.full_name} <span className="subtle mono">{c.student_code}</span>
                                </h2>
                                <StudentView d={c} name={c.full_name.split(" ")[0]} />
                            </div>
                        ))}
                        {!d.work?.length && !d.institution && !d.faculty && !d.student && !d.children?.length && (
                            <Card>
                                <EmptyState icon="dashboard" title="Welcome">
                                    Your tools are in the menu. Ask the administrator if you need access to something else.
                                </EmptyState>
                            </Card>
                        )}
                    </div>
                )}
            </Async>
        </>
    );
}
