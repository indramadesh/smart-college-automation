// Printable hall ticket with a signed verification QR. Ineligible subjects are flagged.
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, PageHeader } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { fmtMarks, typeLabel } from "./examUtils";

export default function HallTicketPage() {
    const { id } = useParams();
    const [params] = useSearchParams();
    const state = useApi(`/examinations/exams/${id}/hall-ticket${qs({ studentId: params.get("studentId") })}`);
    return (
        <Async state={state}>
            {(t) => (
                <>
                    <PageHeader
                        back={<Link to="/examinations" className="subtle">← Examinations</Link>}
                        title="Hall ticket"
                        actions={
                            <Button variant="primary" icon="printer" disabled={!t.eligibility.eligible} onClick={() => window.print()}>
                                Print
                            </Button>
                        }
                    />
                    {!t.eligibility.eligible && (
                        <div className="alert danger mb-2">
                            <Icon name="alert" size={18} />
                            <span>
                                The hall ticket is withheld.
                                {t.eligibility.override ? ` ${t.eligibility.override.reason}` : ""}
                                {!t.eligibility.feeCleared ? " Fee dues are pending." : ""}
                                {t.papers.some((p) => !p.eligible) ? ` Attendance below ${t.eligibility.threshold}% in: ${t.papers.filter((p) => !p.eligible).map((p) => p.subject_code).join(", ")}.` : ""} Contact the exam cell.
                            </span>
                        </div>
                    )}
                    <div className="card printable" style={{ maxWidth: 820, margin: "0 auto" }}>
                        <div className="card-body stack">
                            <div className="row between" style={{ borderBottom: "2px solid #111", paddingBottom: 10 }}>
                                <div>
                                    <h2 style={{ margin: 0 }}>{t.institution}</h2>
                                    <div>
                                        Hall ticket — <strong>{t.exam.name}</strong> ({typeLabel(t.exam.type)})
                                    </div>
                                </div>
                                <img src={t.qr} alt="Verification QR" width={110} height={110} />
                            </div>
                            <div className="row" style={{ alignItems: "flex-start", gap: 20 }}>
                                <div style={{ width: 100, height: 120, border: "1px dashed #999", display: "flex", alignItems: "center", justifyContent: "center", color: "#777", fontSize: 12, textAlign: "center" }}>
                                    Affix photo
                                </div>
                                <dl className="kv" style={{ flex: 1 }}>
                                    <dt>Name</dt>
                                    <dd>{t.student.fullName}</dd>
                                    <dt>Student ID</dt>
                                    <dd>{t.student.studentCode}</dd>
                                    <dt>Admission no.</dt>
                                    <dd>{t.student.admissionNo}</dd>
                                    <dt>Programme</dt>
                                    <dd>
                                        {t.student.course} · {t.student.section}
                                    </dd>
                                    <dt>Department</dt>
                                    <dd>{t.student.department}</dd>
                                </dl>
                            </div>
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Date</th>
                                        <th>Time</th>
                                        <th>Subject</th>
                                        <th>Room</th>
                                        <th>Max</th>
                                        <th>Status</th>
                                        <th>Invigilator sign</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {t.papers.map((p) => (
                                        <tr key={p.id}>
                                            <td>{fmtDate(p.exam_date)}</td>
                                            <td>
                                                {p.start_time}–{p.end_time}
                                            </td>
                                            <td>
                                                {p.subject_code} · {p.subject_name}
                                            </td>
                                            <td>{p.rooms || "TBA"}</td>
                                            <td>{fmtMarks(p.max_marks)}</td>
                                            <td>{p.eligible ? "Eligible" : <Badge tone="danger">Attendance {p.attendancePercent}%</Badge>}</td>
                                            <td style={{ minWidth: 90 }} />
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            <div className="row between subtle" style={{ marginTop: 30 }}>
                                <span>Verification code: {t.code}</span>
                                <span>Controller of Examinations</span>
                            </div>
                            <p className="subtle">
                                Carry this hall ticket and your college ID card to every exam. Electronic devices are not allowed in the exam hall.
                            </p>
                        </div>
                    </div>
                </>
            )}
        </Async>
    );
}
