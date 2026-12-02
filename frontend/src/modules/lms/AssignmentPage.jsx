import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download } from "../../services/api";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, FileInput, Input, Modal, PageHeader, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";

function SubmitCard({ a, onDone }) {
    const toast = useToast();
    const [text, setText] = useState("");
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const deadline = new Date(a.extendedUntil && new Date(a.extendedUntil) > new Date(a.due_at) ? a.extendedUntil : a.due_at);
    const late = new Date() > deadline;
    const graded = a.mySubmissions?.some((s) => s.marks != null);
    if (graded) return null;
    if (late && !a.allow_late) {
        return (
            <Card title="Submission">
                <div className="alert danger">The deadline has passed and late submissions are not accepted.</div>
            </Card>
        );
    }
    const submit = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            if (text) form.append("textAnswer", text);
            if (file) form.append("file", file);
            await api.upload(`/lms/assignments/${a.id}/submissions`, form);
            toast.success("Submitted", late ? "Marked as late." : "Your work has been submitted.");
            setText("");
            setFile(null);
            onDone();
        } catch (e) {
            toast.apiError(e, "Submission failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card title={a.mySubmissions?.length ? "Resubmit" : "Submit your work"}>
            <div className="stack">
                {late && <div className="alert warning">The deadline has passed — this will be recorded as a late submission.</div>}
                {a.extendedUntil && <div className="alert info">You have an extension until {fmtDateTime(a.extendedUntil)}.</div>}
                <Field label="Answer (optional)">
                    <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
                </Field>
                <Field label="File (optional)">
                    <FileInput onChange={setFile} />
                </Field>
                <div>
                    <Button variant="primary" icon="send" loading={busy} disabled={!text && !file} onClick={submit}>
                        Submit
                    </Button>
                </div>
                {a.mySubmissions?.length > 0 && <p className="subtle">Earlier versions are kept in your submission history.</p>}
            </div>
        </Card>
    );
}

function GradeModal({ row, max, onClose, onDone }) {
    const toast = useToast();
    const [marks, setMarks] = useState(row?.marks ?? "");
    const [feedback, setFeedback] = useState(row?.feedback ?? "");
    const [busy, setBusy] = useState(false);
    if (!row) return null;
    const save = async () => {
        setBusy(true);
        try {
            await api.patch(`/lms/submissions/${row.id}/grade`, { marks: Number(marks), feedback });
            toast.success("Grade saved", `${row.full_name}: ${marks}/${max}`);
            onDone();
            onClose();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`Grade — ${row.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={marks === ""} onClick={save}>
                        Save grade
                    </Button>
                </>
            }
        >
            <div className="stack">
                {row.text_answer && (
                    <Field label="Answer">
                        <div className="card card-body" style={{ whiteSpace: "pre-wrap", maxHeight: 240, overflowY: "auto" }}>
                            {row.text_answer}
                        </div>
                    </Field>
                )}
                {row.file_name && (
                    <Button icon="download" onClick={() => download(`/lms/submissions/${row.id}/download`, row.file_name).catch((e) => toast.apiError(e))}>
                        {row.file_name}
                    </Button>
                )}
                <Field label={`Marks (out of ${max})`}>
                    <Input type="number" min={0} max={max} step="0.5" value={marks} onChange={(e) => setMarks(e.target.value)} />
                </Field>
                <Field label="Feedback">
                    <Textarea value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                </Field>
            </div>
        </Modal>
    );
}

function ExtensionModal({ row, assignmentId, onClose, onDone }) {
    const toast = useToast();
    const [until, setUntil] = useState("");
    if (!row) return null;
    return (
        <Modal
            open
            title={`Extend deadline — ${row.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant="primary"
                        disabled={!until}
                        onClick={async () => {
                            try {
                                await api.put(`/lms/assignments/${assignmentId}/extensions`, { studentId: row.student_id, extendedUntil: new Date(until).toISOString() });
                                toast.success("Extension granted");
                                onDone();
                                onClose();
                            } catch (e) {
                                toast.apiError(e);
                            }
                        }}
                    >
                        Grant extension
                    </Button>
                </>
            }
        >
            <Field label="New deadline">
                <Input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
            </Field>
        </Modal>
    );
}

export default function AssignmentPage() {
    const { id } = useParams();
    const { user } = useAuth();
    const toast = useToast();
    const state = useApi(`/lms/assignments/${id}`);
    const [grading, setGrading] = useState(null);
    const [extending, setExtending] = useState(null);

    return (
        <Async state={state}>
            {(a) => (
                <>
                    <PageHeader
                        back={<Link to={`/lms/subjects/${a.subject_id}/${a.section_id}`} className="subtle">← {a.subject_code}</Link>}
                        title={a.title}
                        subtitle={`${a.subject_code} · ${a.subject_name} · due ${fmtDateTime(a.due_at)} · ${a.max_marks} marks${a.allow_late ? " · late allowed" : ""}`}
                    />
                    <div className="grid grid-2">
                        <Card title="Instructions">
                            <p style={{ whiteSpace: "pre-wrap" }}>{a.description || <span className="muted">No instructions provided.</span>}</p>
                            {a.has_file && (
                                <Button className="mt-2" icon="download" onClick={() => download(`/lms/assignments/${a.id}/attachment`, a.file_name).catch((e) => toast.apiError(e))}>
                                    {a.file_name}
                                </Button>
                            )}
                        </Card>
                        {user.student && <SubmitCard a={a} onDone={state.reload} />}
                        {a.mySubmissions && (
                            <Card title="My submissions" flush className={user.student ? "span-2" : ""}>
                                <DataTable
                                    rows={a.mySubmissions}
                                    empty={<EmptyState icon="file" title="Not submitted yet" />}
                                    columns={[
                                        { key: "version", label: "Version", render: (s) => `v${s.version}` },
                                        { key: "submitted_at", label: "Submitted", render: (s) => <>{fmtDateTime(s.submitted_at)} {s.is_late && <Badge tone="warning">late</Badge>}</> },
                                        { key: "file_name", label: "File", render: (s) => (s.file_name ? <Button size="sm" variant="ghost" icon="download" onClick={() => download(`/lms/submissions/${s.id}/download`, s.file_name)}>{s.file_name}</Button> : "—") },
                                        { key: "marks", label: "Marks", render: (s) => (s.marks != null ? <Badge tone="success">{s.marks} / {a.max_marks}</Badge> : <span className="subtle">not graded</span>) },
                                        { key: "feedback", label: "Feedback", render: (s) => s.feedback || "" },
                                    ]}
                                />
                            </Card>
                        )}
                        {a.canGrade && a.submissions && (
                            <Card title={`Submissions (${a.submissions.filter((s) => s.id).length} / ${a.submissions.length})`} flush className="span-2">
                                <DataTable
                                    rowKey="student_id"
                                    rows={a.submissions}
                                    columns={[
                                        { key: "student_code", label: "ID", render: (s) => <span className="mono subtle">{s.student_code}</span> },
                                        { key: "full_name", label: "Student" },
                                        {
                                            key: "submitted_at",
                                            label: "Submitted",
                                            render: (s) =>
                                                s.id ? (
                                                    <>
                                                        {fmtDateTime(s.submitted_at)} {s.version > 1 && <span className="subtle">v{s.version}</span>} {s.is_late && <Badge tone="warning">late</Badge>}
                                                    </>
                                                ) : (
                                                    <Badge tone="danger">missing</Badge>
                                                ),
                                        },
                                        { key: "marks", label: "Marks", render: (s) => (s.marks != null ? `${s.marks} / ${a.max_marks}` : "—") },
                                        {
                                            key: "act",
                                            label: "",
                                            className: "right",
                                            render: (s) => (
                                                <div className="row" style={{ justifyContent: "flex-end" }}>
                                                    {s.id ? (
                                                        <Button size="sm" variant={s.marks == null ? "primary" : ""} onClick={() => setGrading(s)}>
                                                            {s.marks == null ? "Grade" : "Edit grade"}
                                                        </Button>
                                                    ) : (
                                                        <Button size="sm" onClick={() => setExtending(s)}>
                                                            {s.extended_until ? `Extended to ${fmtDateTime(s.extended_until)}` : "Extend"}
                                                        </Button>
                                                    )}
                                                </div>
                                            ),
                                        },
                                    ]}
                                />
                            </Card>
                        )}
                    </div>
                    <GradeModal row={grading} max={a.max_marks} onClose={() => setGrading(null)} onDone={state.reload} />
                    <ExtensionModal row={extending} assignmentId={a.id} onClose={() => setExtending(null)} onDone={state.reload} />
                </>
            )}
        </Async>
    );
}
