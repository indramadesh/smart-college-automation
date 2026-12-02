// Printable mark sheet for one student in one exam.
import { Link, useParams } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { Async, Badge, Button, PageHeader } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { STATUS, fmtMarks, gradeTone, typeLabel } from "./examUtils";

export default function MarkSheetPage() {
    const { id, studentId } = useParams();
    const state = useApi(`/examinations/exams/${id}/results/${studentId}`);
    return (
        <Async state={state}>
            {(r) => (
                <>
                    <PageHeader
                        back={<Link to="/examinations" className="subtle">← Examinations</Link>}
                        title="Mark sheet"
                        actions={
                            <>
                                {r.exam.status !== "results_published" && <Badge tone="warning">Preview — {STATUS[r.exam.status]?.label}</Badge>}
                                <Button variant="primary" icon="printer" onClick={() => window.print()}>
                                    Print
                                </Button>
                            </>
                        }
                    />
                    <div className="card printable" style={{ maxWidth: 820, margin: "0 auto" }}>
                        <div className="card-body stack">
                            <div style={{ borderBottom: "2px solid #111", paddingBottom: 10 }}>
                                <h2 style={{ margin: 0 }}>{r.institution}</h2>
                                <div>
                                    Statement of marks — <strong>{r.exam.name}</strong> ({typeLabel(r.exam.type)})
                                    {r.exam.publishedAt ? ` · published ${fmtDate(r.exam.publishedAt)}` : ""}
                                </div>
                            </div>
                            <dl className="kv">
                                <dt>Name</dt>
                                <dd>{r.student.fullName}</dd>
                                <dt>Student ID</dt>
                                <dd>{r.student.studentCode}</dd>
                                <dt>Programme</dt>
                                <dd>
                                    {r.student.course} · {r.student.section}
                                </dd>
                            </dl>
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Code</th>
                                        <th>Subject</th>
                                        <th>Credits</th>
                                        <th>Max</th>
                                        <th>Pass</th>
                                        <th>Marks</th>
                                        <th>Grade</th>
                                        <th>Points</th>
                                        <th>Result</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {r.subjects.map((s) => (
                                        <tr key={s.paperId}>
                                            <td>{s.subjectCode}</td>
                                            <td>{s.subjectName}</td>
                                            <td>{s.credits}</td>
                                            <td>{fmtMarks(s.maxMarks)}</td>
                                            <td>{fmtMarks(s.passMarks)}</td>
                                            <td>{s.absent ? "AB" : fmtMarks(s.marks)}</td>
                                            <td>
                                                <Badge tone={gradeTone(s.grade)}>{s.grade || "—"}</Badge>
                                            </td>
                                            <td>{s.gradePoint ?? "—"}</td>
                                            <td>{s.passed === null ? "Pending" : s.passed ? "Pass" : "Fail"}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            <dl className="kv">
                                <dt>Total</dt>
                                <dd>
                                    {fmtMarks(r.total)} / {fmtMarks(r.maxTotal)} ({r.percent ?? "—"}%)
                                </dd>
                                {r.sgpa !== null && (
                                    <>
                                        <dt>SGPA</dt>
                                        <dd>{r.sgpa}</dd>
                                    </>
                                )}
                                <dt>Result</dt>
                                <dd style={{ textTransform: "uppercase" }}>{r.result}</dd>
                            </dl>
                            <div className="row between subtle" style={{ marginTop: 30 }}>
                                <span>This is a computer-generated statement.</span>
                                <span>Controller of Examinations</span>
                            </div>
                        </div>
                    </div>
                </>
            )}
        </Async>
    );
}
