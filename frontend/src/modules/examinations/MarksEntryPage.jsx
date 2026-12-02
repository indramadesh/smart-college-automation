// Bulk marks grid for one paper + section (FR-EXAM-02). Lock on submit; controller corrections with reason (FR-EXAM-04).
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, Field, Input, Modal, PageHeader, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import { fmtMarks } from "./examUtils";

function CorrectionModal({ paper, student, onClose, onDone }) {
    const toast = useToast();
    const [marks, setMarks] = useState(student.marks ?? "");
    const [absent, setAbsent] = useState(!!student.is_absent);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            await api.post("/examinations/marks/correct", { paperId: paper.id, studentId: student.student_id, marks: absent ? null : Number(marks), absent, reason });
            toast.success("Mark corrected", "The change is recorded in the marks history and audit log.");
            onDone();
        } catch (e) {
            toast.apiError(e, "Correction failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`Correct mark — ${student.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={reason.trim().length < 5 || (!absent && marks === "")} onClick={save}>Save correction</Button>
                </>
            }
        >
            <div className="stack">
                <div className="row">
                    <Field label={`Marks (max ${fmtMarks(paper.maxMarks)})`}>
                        <Input type="number" min="0" max={paper.maxMarks} step="0.5" value={marks} disabled={absent} onChange={(e) => setMarks(e.target.value)} />
                    </Field>
                    <label className="row" style={{ gap: 6, marginTop: 18 }}>
                        <input type="checkbox" checked={absent} onChange={(e) => setAbsent(e.target.checked)} /> Absent
                    </label>
                </div>
                <Field label="Reason (required)">
                    <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Re-evaluation: totalling error on page 3" />
                </Field>
            </div>
        </Modal>
    );
}

function HistoryModal({ paperId, onClose }) {
    const hist = useApi(`/examinations/papers/${paperId}/history`);
    return (
        <Modal open wide title="Marks history" onClose={onClose}>
            <Async state={hist}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        columns={[
                            { key: "changed_at", label: "When", render: (h) => fmtDateTime(h.changed_at) },
                            { key: "student", label: "Student", render: (h) => `${h.student_code} · ${h.student_name}` },
                            { key: "change", label: "Change", render: (h) => `${h.old_absent ? "AB" : fmtMarks(h.old_marks)} → ${h.new_absent ? "AB" : fmtMarks(h.new_marks)}` },
                            { key: "kind", label: "Type", render: (h) => <Badge tone={h.kind === "correction" ? "warning" : ""}>{h.kind}</Badge> },
                            { key: "changed_by_name", label: "By" },
                            { key: "reason", label: "Reason", render: (h) => h.reason || "" },
                        ]}
                    />
                )}
            </Async>
        </Modal>
    );
}

function Grid({ data, reload }) {
    const toast = useToast();
    const { paper } = data;
    // Local edits keyed by student id: { marks: string, absent: bool }
    const [edits, setEdits] = useState({});
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const [correcting, setCorrecting] = useState(null);
    const [history, setHistory] = useState(false);
    const val = (s) => edits[s.student_id] ?? { marks: s.marks ?? "", absent: !!s.is_absent };
    const setVal = (s, patch) => setEdits((e) => ({ ...e, [s.student_id]: { ...val(s), ...patch } }));
    const invalid = (v) => !v.absent && v.marks !== "" && (Number(v.marks) < 0 || Number(v.marks) > paper.maxMarks || Number.isNaN(Number(v.marks)));
    const dirty = Object.keys(edits).length > 0;
    const anyInvalid = data.students.some((s) => invalid(val(s)));
    const filled = data.students.filter((s) => {
        const v = val(s);
        return v.absent || v.marks !== "";
    }).length;

    const save = async () => {
        setBusy(true);
        try {
            const entries = Object.entries(edits).map(([sid, v]) => ({ studentId: Number(sid), absent: v.absent, marks: v.absent || v.marks === "" ? null : Number(v.marks) }));
            const r = await api.put(`/examinations/papers/${paper.id}/sections/${data.sectionId}/marks`, { entries });
            toast.success("Marks saved", `${r.saved} change(s)`);
            setEdits({});
            reload();
        } catch (e) {
            toast.apiError(e, "Could not save marks");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            {data.locked ? (
                <div className="alert success mb-2">
                    <Icon name="lock" size={18} /> Marks were submitted and locked {fmtDateTime(data.lock.submitted_at)}{data.lock.submitted_by ? ` by ${data.lock.submitted_by}` : ""}.
                    {data.canCorrect ? " Use Correct on a row to change a mark (a reason is required)." : " Contact the exam controller for corrections."}
                </div>
            ) : (
                !data.canEdit && <div className="alert info mb-2"><Icon name="alert" size={18} /> Marks entry is not open for you on this paper.</div>
            )}
            <Card
                title={`${filled} / ${data.students.length} entered`}
                actions={
                    <>
                        {data.canCorrect && <Button size="sm" icon="clock" onClick={() => setHistory(true)}>History</Button>}
                        {data.canEdit && (
                            <>
                                <Button size="sm" disabled={!dirty || anyInvalid} loading={busy} variant="primary" onClick={save}>Save</Button>
                                <Button size="sm" icon="lock" disabled={dirty || filled < data.students.length} onClick={() => setConfirm(true)}>Submit &amp; lock</Button>
                            </>
                        )}
                    </>
                }
                flush
            >
                <div className="table-wrap">
                    <table className="table">
                        <thead>
                            <tr>
                                <th>Student ID</th>
                                <th>Name</th>
                                <th>Marks / {fmtMarks(paper.maxMarks)}</th>
                                <th>Absent</th>
                                <th>Result</th>
                                {data.canCorrect && data.locked && <th />}
                            </tr>
                        </thead>
                        <tbody>
                            {data.students.map((s) => {
                                const v = val(s);
                                const bad = invalid(v);
                                return (
                                    <tr key={s.student_id}>
                                        <td>{s.student_code}</td>
                                        <td>{s.full_name}</td>
                                        <td>
                                            {data.canEdit ? (
                                                <Input
                                                    type="number"
                                                    min="0"
                                                    max={paper.maxMarks}
                                                    step="0.5"
                                                    value={v.absent ? "" : v.marks}
                                                    disabled={v.absent}
                                                    className={bad ? "input invalid" : "input"}
                                                    style={{ width: 110 }}
                                                    aria-label={`Marks for ${s.full_name}`}
                                                    onChange={(e) => setVal(s, { marks: e.target.value })}
                                                />
                                            ) : v.absent ? "AB" : fmtMarks(s.marks)}
                                            {bad && <div className="subtle" style={{ color: "var(--danger)" }}>0 – {fmtMarks(paper.maxMarks)}</div>}
                                        </td>
                                        <td>
                                            <input type="checkbox" checked={v.absent} disabled={!data.canEdit} aria-label={`Absent ${s.full_name}`} onChange={(e) => setVal(s, { absent: e.target.checked })} />
                                        </td>
                                        <td>
                                            {v.absent ? <Badge tone="danger">AB</Badge> : v.marks === "" ? "—" : Number(v.marks) >= paper.passMarks ? <Badge tone="success">Pass</Badge> : <Badge tone="danger">Fail</Badge>}
                                        </td>
                                        {data.canCorrect && data.locked && (
                                            <td>
                                                <Button size="sm" onClick={() => setCorrecting(s)}>Correct</Button>
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </Card>
            <ConfirmDialog
                open={confirm}
                title="Submit and lock marks"
                message="After submitting you can no longer change these marks. Corrections need the exam controller and are audited."
                confirmLabel="Submit"
                onClose={() => setConfirm(false)}
                onConfirm={async () => {
                    try {
                        await api.post(`/examinations/papers/${paper.id}/sections/${data.sectionId}/submit`);
                        toast.success("Marks submitted and locked");
                        reload();
                    } catch (e) {
                        toast.apiError(e, "Could not submit");
                    }
                }}
            />
            {correcting && <CorrectionModal paper={paper} student={correcting} onClose={() => setCorrecting(null)} onDone={() => { setCorrecting(null); reload(); }} />}
            {history && <HistoryModal paperId={paper.id} onClose={() => setHistory(false)} />}
        </>
    );
}

export default function MarksEntryPage() {
    const { paperId, sectionId } = useParams();
    const state = useApi(`/examinations/papers/${paperId}/sections/${sectionId}/marks`);
    return (
        <Async state={state}>
            {(d) => (
                <>
                    <PageHeader
                        back={<Link to={`/examinations/${d.paper.examId}`} className="subtle">← {d.paper.examName}</Link>}
                        title={`${d.paper.subjectCode} · ${d.paper.subjectName}`}
                        subtitle={`${d.paper.sectionLabel} · max ${fmtMarks(d.paper.maxMarks)}, pass ${fmtMarks(d.paper.passMarks)}`}
                    />
                    {/* key resets local edits after each reload */}
                    <Grid key={`${d.locked}-${d.students.map((s) => `${s.marks}${s.is_absent}`).join()}`} data={{ ...d, sectionId: Number(sectionId) }} reload={state.reload} />
                </>
            )}
        </Async>
    );
}
