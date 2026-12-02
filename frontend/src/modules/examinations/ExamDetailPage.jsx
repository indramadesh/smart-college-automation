// One exam: schedule (papers, rooms, invigilators) with clash checks, publishing, marks progress,
// hall-ticket eligibility, results and analysis.
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Tabs, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { STATUS, fmtMarks, gradeTone, typeLabel } from "./examUtils";

const emptyPaper = { subjectId: "", examDate: "", startTime: "10:00", endTime: "11:30", maxMarks: 25, passMarks: 10, notes: "", rooms: [] };

function PaperModal({ exam, paper, onClose, onSaved }) {
    const toast = useToast();
    const meta = useApi("/examinations/meta");
    const [f, setF] = useState(() =>
        paper
            ? { subjectId: paper.subject_id, examDate: paper.exam_date, startTime: paper.start_time, endTime: paper.end_time, maxMarks: Number(paper.max_marks), passMarks: Number(paper.pass_marks), notes: paper.notes || "", rooms: paper.rooms.map((r) => ({ classroomId: r.classroomId, invigilatorId: r.invigilatorId || "", sectionId: r.sectionId || "" })) }
            : emptyPaper
    );
    const [busy, setBusy] = useState(false);
    const [clashes, setClashes] = useState([]);
    const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
    const setRoom = (i, k, v) => setF((s) => ({ ...s, rooms: s.rooms.map((r, j) => (j === i ? { ...r, [k]: v } : r)) }));
    const courseIds = new Set((meta.data?.sections || []).filter((s) => exam.sections.some((x) => x.id === s.id)).map((s) => s.course_id));
    const used = new Set(exam.papers.map((p) => p.subject_id));
    const subjects = (meta.data?.subjects || []).filter((s) => courseIds.has(s.course_id) && (!exam.semester || s.semester === exam.semester) && (paper ? s.id === paper.subject_id : !used.has(s.id)));

    const save = async () => {
        setBusy(true);
        setClashes([]);
        const body = {
            subjectId: Number(f.subjectId), examDate: f.examDate, startTime: f.startTime, endTime: f.endTime,
            maxMarks: Number(f.maxMarks), passMarks: Number(f.passMarks), notes: f.notes || undefined,
            rooms: f.rooms.filter((r) => r.classroomId).map((r) => ({ classroomId: Number(r.classroomId), invigilatorId: r.invigilatorId ? Number(r.invigilatorId) : null, sectionId: r.sectionId ? Number(r.sectionId) : null })),
        };
        try {
            if (paper) await api.patch(`/examinations/papers/${paper.id}`, body);
            else await api.post(`/examinations/exams/${exam.id}/papers`, body);
            toast.success(paper ? "Paper updated" : "Paper added");
            onSaved();
        } catch (e) {
            if (e.code === "SCHEDULE_CLASH") setClashes(e.details?.map((d) => d.message) || [e.message]);
            else toast.apiError(e, "Could not save paper");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            wide
            title={paper ? `Edit ${paper.subject_code}` : "Add paper"}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.subjectId || !f.examDate} onClick={save}>
                        Save
                    </Button>
                </>
            }
        >
            <Async state={meta}>
                {(m) => (
                    <div className="stack">
                        {clashes.length > 0 && (
                            <div className="alert danger">
                                <Icon name="alert" size={18} />
                                <div>
                                    <strong>Schedule clash</strong>
                                    <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                                        {clashes.map((c) => (
                                            <li key={c}>{c}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        )}
                        <div className="form-grid">
                            <Field label="Subject">
                                <Select value={f.subjectId} onChange={set("subjectId")} disabled={!!paper} placeholder="Choose subject" options={subjects.map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
                            </Field>
                            <Field label="Date">
                                <Input type="date" value={f.examDate} onChange={set("examDate")} />
                            </Field>
                            <Field label="Start">
                                <Input type="time" value={f.startTime} onChange={set("startTime")} />
                            </Field>
                            <Field label="End">
                                <Input type="time" value={f.endTime} onChange={set("endTime")} />
                            </Field>
                            <Field label="Max marks">
                                <Input type="number" min="1" value={f.maxMarks} onChange={set("maxMarks")} />
                            </Field>
                            <Field label="Pass marks">
                                <Input type="number" min="0" value={f.passMarks} onChange={set("passMarks")} />
                            </Field>
                            <Field label="Notes" full>
                                <Input value={f.notes} onChange={set("notes")} placeholder="e.g. Bring scientific calculator" />
                            </Field>
                        </div>
                        <div>
                            <div className="row between mb-1">
                                <strong>Rooms &amp; invigilators</strong>
                                <Button size="sm" icon="plus" onClick={() => setF((s) => ({ ...s, rooms: [...s.rooms, { classroomId: "", invigilatorId: "", sectionId: "" }] }))}>
                                    Add room
                                </Button>
                            </div>
                            {!f.rooms.length && <p className="subtle">No rooms yet. Rooms and invigilators are checked for clashes with other papers.</p>}
                            {f.rooms.map((r, i) => (
                                <div key={i} className="row mb-1">
                                    <Select value={r.classroomId} onChange={(e) => setRoom(i, "classroomId", e.target.value)} placeholder="Room" options={m.classrooms.map((c) => ({ value: c.id, label: `${c.name} (${c.capacity})` }))} />
                                    <Select value={r.invigilatorId} onChange={(e) => setRoom(i, "invigilatorId", e.target.value)} placeholder="Invigilator" options={m.faculty.map((x) => ({ value: x.id, label: `${x.full_name} (${x.department_code})` }))} />
                                    <Select value={r.sectionId} onChange={(e) => setRoom(i, "sectionId", e.target.value)} placeholder="Any section" options={exam.sections.map((s) => ({ value: s.id, label: s.label }))} />
                                    <Button size="sm" variant="ghost" icon="trash" aria-label="Remove room" onClick={() => setF((s) => ({ ...s, rooms: s.rooms.filter((_, j) => j !== i) }))} />
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </Async>
        </Modal>
    );
}

function Schedule({ exam, reload }) {
    const toast = useToast();
    const [editing, setEditing] = useState(null); // paper | "new"
    const [del, setDel] = useState(null);
    const sectionLabel = (id) => exam.sections.find((s) => s.id === id)?.label || "";
    const editable = exam.canManage && exam.status !== "results_published";
    return (
        <Card
            title="Schedule"
            actions={
                editable && (
                    <Button size="sm" variant="primary" icon="plus" onClick={() => setEditing("new")}>
                        Add paper
                    </Button>
                )
            }
            flush
        >
            <DataTable
                rows={exam.papers}
                empty={<EmptyState icon="timetable" title="No papers yet" />}
                columns={[
                    { key: "exam_date", label: "Date", render: (p) => fmtDate(p.exam_date) },
                    { key: "time", label: "Time", render: (p) => `${p.start_time}–${p.end_time}` },
                    { key: "subject", label: "Paper", render: (p) => <><strong>{p.subject_code}</strong> {p.subject_name}</> },
                    { key: "marks", label: "Max / pass", render: (p) => `${fmtMarks(p.max_marks)} / ${fmtMarks(p.pass_marks)}` },
                    { key: "sections", label: "Sections", render: (p) => <span className="subtle">{(p.section_ids || []).map(sectionLabel).join(", ")}</span> },
                    {
                        key: "rooms",
                        label: "Rooms · invigilators",
                        render: (p) =>
                            p.rooms.length ? (
                                <div className="stack" style={{ gap: 2 }}>
                                    {p.rooms.map((r) => (
                                        <span key={r.id} className="subtle">
                                            <strong>{r.room}</strong> {r.sectionId ? `(${sectionLabel(r.sectionId)})` : ""} · {r.invigilator || "no invigilator"}
                                        </span>
                                    ))}
                                </div>
                            ) : (
                                <Badge tone="warning">No room</Badge>
                            ),
                    },
                    editable && {
                        key: "act",
                        label: "",
                        render: (p) => (
                            <div className="row" style={{ gap: 4 }}>
                                <Button size="sm" variant="ghost" icon="edit" aria-label="Edit" onClick={() => setEditing(p)} />
                                <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => setDel(p)} />
                            </div>
                        ),
                    },
                ].filter(Boolean)}
            />
            {editing && (
                <PaperModal
                    exam={exam}
                    paper={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        reload();
                    }}
                />
            )}
            <ConfirmDialog
                open={!!del}
                danger
                title="Delete paper"
                message={`Delete ${del?.subject_code} from this exam?`}
                confirmLabel="Delete"
                onClose={() => setDel(null)}
                onConfirm={async () => {
                    try {
                        await api.del(`/examinations/papers/${del.id}`);
                        reload();
                    } catch (e) {
                        toast.apiError(e, "Could not delete");
                    }
                }}
            />
        </Card>
    );
}

function MarksProgress({ exam }) {
    const navigate = useNavigate();
    const rows = exam.progress.map((r) => {
        const p = exam.papers.find((x) => x.id === r.paper_id);
        return { ...r, key: `${r.paper_id}-${r.section_id}`, subject: `${p?.subject_code} · ${p?.subject_name}`, section: exam.sections.find((s) => s.id === r.section_id)?.label };
    });
    return (
        <Card title="Marks entry progress" flush>
            <DataTable
                rows={rows}
                rowKey="key"
                onRowClick={(r) => navigate(`/examinations/papers/${r.paper_id}/sections/${r.section_id}`)}
                empty={<EmptyState icon="edit" title="No papers yet" />}
                columns={[
                    { key: "subject", label: "Paper" },
                    { key: "section", label: "Section" },
                    { key: "entered", label: "Entered", render: (r) => `${r.entered} / ${r.students}` },
                    { key: "submitted_at", label: "Status", render: (r) => (r.submitted_at ? <Badge tone="success">Locked {fmtDateTime(r.submitted_at)}</Badge> : <Badge tone="warning">Open</Badge>) },
                ]}
            />
        </Card>
    );
}

function Eligibility({ exam }) {
    const toast = useToast();
    const [sectionId, setSectionId] = useState("");
    const list = useApi(`/examinations/exams/${exam.id}/eligibility${qs({ sectionId })}`);
    const [ov, setOv] = useState(null);
    const [form, setForm] = useState({ eligible: "true", reason: "" });
    const save = async () => {
        try {
            await api.put(`/examinations/exams/${exam.id}/eligibility/${ov.id}`, { eligible: form.eligible === "clear" ? null : form.eligible === "true", reason: form.reason });
            toast.success("Eligibility updated");
            setOv(null);
            list.reload();
        } catch (e) {
            toast.apiError(e, "Could not update");
        }
    };
    return (
        <>
            <div className="toolbar">
                <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} placeholder="All sections" options={exam.sections.map((s) => ({ value: s.id, label: s.label }))} />
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            columns={[
                                { key: "student_code", label: "Student ID" },
                                { key: "full_name", label: "Name" },
                                { key: "section_label", label: "Section" },
                                { key: "short", label: "Attendance shortage", render: (r) => (r.shortSubjects.length ? <span className="subtle">{r.shortSubjects.join(", ")}</span> : "—") },
                                { key: "fee", label: "Fees", render: (r) => (r.feeCleared ? "Cleared" : <Badge tone="danger">Due</Badge>) },
                                { key: "eligible", label: "Eligible", render: (r) => <><Badge tone={r.eligible ? "success" : "danger"}>{r.eligible ? "Yes" : "No"}</Badge> {r.override && <span className="subtle" title={r.override.reason}>override</span>}</> },
                                {
                                    key: "act",
                                    label: "",
                                    render: (r) => (
                                        <div className="row" style={{ gap: 4 }}>
                                            <Link className="btn btn-sm" to={`/examinations/${exam.id}/hall-ticket?studentId=${r.id}`}>Hall ticket</Link>
                                            <Button size="sm" onClick={() => { setOv(r); setForm({ eligible: r.eligible ? "false" : "true", reason: "" }); }}>Override</Button>
                                        </div>
                                    ),
                                },
                            ]}
                        />
                    )}
                </Async>
            </Card>
            <Modal
                open={!!ov}
                title={`Eligibility override — ${ov?.full_name}`}
                onClose={() => setOv(null)}
                footer={
                    <>
                        <Button onClick={() => setOv(null)}>Cancel</Button>
                        <Button variant="primary" disabled={form.reason.trim().length < 5} onClick={save}>Save</Button>
                    </>
                }
            >
                <div className="stack">
                    <Field label="Decision">
                        <Select value={form.eligible} onChange={(e) => setForm({ ...form, eligible: e.target.value })} options={[{ value: "true", label: "Eligible (allow hall ticket)" }, { value: "false", label: "Not eligible (withhold)" }, { value: "clear", label: "Remove override (use computed rule)" }]} />
                    </Field>
                    <Field label="Reason (recorded in the audit log)">
                        <Textarea rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
                    </Field>
                </div>
            </Modal>
        </>
    );
}

function Results({ exam }) {
    const [sectionId, setSectionId] = useState("");
    const res = useApi(`/examinations/exams/${exam.id}/results${qs({ sectionId })}`);
    const codes = [...new Set((res.data || []).flatMap((r) => r.subjects.map((s) => s.subjectCode)))];
    return (
        <>
            <div className="toolbar">
                <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} placeholder="All sections" options={exam.sections.map((s) => ({ value: s.id, label: s.label }))} />
                <div className="grow" />
                <Button icon="download" onClick={() => download(`/examinations/exams/${exam.id}/results${qs({ sectionId, format: "csv" })}`, "results.csv")}>Export CSV</Button>
            </div>
            <Card flush>
                <Async state={res}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            columns={[
                                { key: "student_code", label: "Student", render: (r) => <><strong>{r.student_code}</strong> <span className="subtle">{r.full_name}</span></> },
                                ...codes.map((c) => ({
                                    key: c,
                                    label: c,
                                    render: (r) => {
                                        const s = r.subjects.find((x) => x.subjectCode === c);
                                        return s ? <span>{s.absent ? "AB" : fmtMarks(s.marks)} <Badge tone={gradeTone(s.grade)}>{s.grade || "—"}</Badge></span> : "—";
                                    },
                                })),
                                { key: "percent", label: "%", render: (r) => r.percent ?? "—" },
                                exam.type === "semester_end" && { key: "sgpa", label: "SGPA", render: (r) => r.sgpa ?? "—" },
                                { key: "result", label: "Result", render: (r) => <Badge tone={r.result === "pass" ? "success" : r.result === "fail" ? "danger" : ""}>{r.result}</Badge> },
                                { key: "sheet", label: "", render: (r) => <Link to={`/examinations/${exam.id}/results/${r.id}`}>Mark sheet</Link> },
                            ].filter(Boolean)}
                        />
                    )}
                </Async>
            </Card>
        </>
    );
}

function Analysis({ exam }) {
    const [sectionId, setSectionId] = useState("");
    const an = useApi(`/examinations/exams/${exam.id}/analysis${qs({ sectionId })}`);
    return (
        <>
            <div className="toolbar">
                <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} placeholder="All sections" options={exam.sections.map((s) => ({ value: s.id, label: s.label }))} />
                <div className="grow" />
                <Button icon="download" onClick={() => download(`/examinations/exams/${exam.id}/analysis${qs({ sectionId, format: "csv" })}`, "analysis.csv")}>Export CSV</Button>
            </div>
            <Card flush>
                <Async state={an}>
                    {(rows) => (
                        <DataTable
                            rows={rows.map((r) => ({ ...r, key: `${r.paperId}-${r.sectionId}` }))}
                            rowKey="key"
                            columns={[
                                { key: "subjectCode", label: "Paper", render: (r) => <><strong>{r.subjectCode}</strong> <span className="subtle">{r.subjectName}</span></> },
                                { key: "sectionLabel", label: "Section" },
                                { key: "appeared", label: "Appeared", render: (r) => `${r.appeared} / ${r.students}${r.pending ? ` (${r.pending} pending)` : ""}` },
                                { key: "absent", label: "Absent" },
                                { key: "passPercent", label: "Pass %", render: (r) => (r.passPercent === null ? "—" : <Badge tone={r.passPercent >= 75 ? "success" : r.passPercent >= 50 ? "warning" : "danger"}>{r.passPercent}%</Badge>) },
                                { key: "average", label: "Average", render: (r) => `${fmtMarks(r.average)} / ${fmtMarks(r.maxMarks)}` },
                                { key: "highest", label: "Highest", render: (r) => fmtMarks(r.highest) },
                                { key: "top", label: "Top scorers", render: (r) => <span className="subtle">{r.topScorers.map((t) => `${t.fullName} (${fmtMarks(t.marks)})`).join(", ") || "—"}</span> },
                            ]}
                        />
                    )}
                </Async>
            </Card>
        </>
    );
}

export default function ExamDetailPage() {
    const { id } = useParams();
    const { can } = useAuth();
    const toast = useToast();
    const exam = useApi(`/examinations/exams/${id}`);
    const [tab, setTab] = useState("schedule");
    const [confirm, setConfirm] = useState(null);
    const [clashes, setClashes] = useState(null);

    const act = async (path, msg) => {
        try {
            await api.post(path);
            toast.success(msg);
            exam.reload();
        } catch (e) {
            if (e.details?.length) setClashes(e.details.map((d) => d.message));
            toast.apiError(e, "Action failed");
        }
    };
    const checkClashes = async () => {
        try {
            const r = await api.get(`/examinations/exams/${id}/clashes`);
            setClashes(r.clashes);
            if (!r.clashes.length) toast.success("No clashes found");
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <Async state={exam}>
            {(e) => {
                const staff = can("exam.manage", "exam.analysis", "exam.marks_entry");
                const tabs = [
                    { value: "schedule", label: "Schedule" },
                    staff && e.status !== "draft" && { value: "marks", label: "Marks" },
                    e.canManage && e.status !== "draft" && { value: "eligibility", label: "Eligibility & hall tickets" },
                    can("exam.manage", "exam.analysis") && e.status !== "draft" && { value: "results", label: "Results" },
                    can("exam.manage", "exam.analysis") && e.status !== "draft" && { value: "analysis", label: "Analysis" },
                ].filter(Boolean);
                const current = tabs.some((t) => t.value === tab) ? tab : "schedule";
                return (
                    <>
                        <PageHeader
                            back={<Link to="/examinations" className="subtle">← Examinations</Link>}
                            title={e.name}
                            subtitle={`${typeLabel(e.type)} · ${e.sections.map((s) => s.label).join(", ")}${e.description ? ` · ${e.description}` : ""}`}
                            actions={
                                <>
                                    <Badge tone={STATUS[e.status]?.tone}>{STATUS[e.status]?.label}</Badge>
                                    {e.canManage && e.status === "draft" && (
                                        <>
                                            <Button icon="refresh" onClick={checkClashes}>Check clashes</Button>
                                            <Button variant="primary" icon="send" onClick={() => setConfirm({ path: `/examinations/exams/${id}/publish-schedule`, title: "Publish schedule", message: "Students, parents, invigilators and subject faculty will be notified. Marks entry opens after publishing.", done: "Schedule published" })}>
                                                Publish schedule
                                            </Button>
                                        </>
                                    )}
                                    {e.canManage && e.status === "scheduled" && (
                                        <Button variant="primary" icon="award" onClick={() => setConfirm({ path: `/examinations/exams/${id}/publish-results`, title: "Publish results", message: "All marks must be submitted. Students and parents will be able to see results and will be notified.", done: "Results published" })}>
                                            Publish results
                                        </Button>
                                    )}
                                </>
                            }
                        />
                        {clashes && clashes.length > 0 && (
                            <div className="alert danger mb-2">
                                <Icon name="alert" size={18} />
                                <div style={{ flex: 1 }}>
                                    <strong>Problems found</strong>
                                    <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                                        {clashes.map((c) => <li key={c}>{c}</li>)}
                                    </ul>
                                </div>
                                <Button size="sm" variant="ghost" icon="x" aria-label="Dismiss" onClick={() => setClashes(null)} />
                            </div>
                        )}
                        {tabs.length > 1 && <Tabs tabs={tabs} value={current} onChange={setTab} />}
                        <div className="mt-2">
                            {current === "schedule" && <Schedule exam={e} reload={exam.reload} />}
                            {current === "marks" && <MarksProgress exam={e} />}
                            {current === "eligibility" && <Eligibility exam={e} />}
                            {current === "results" && <Results exam={e} />}
                            {current === "analysis" && <Analysis exam={e} />}
                        </div>
                        <ConfirmDialog
                            open={!!confirm}
                            title={confirm?.title}
                            message={confirm?.message}
                            confirmLabel="Publish"
                            onClose={() => setConfirm(null)}
                            onConfirm={() => act(confirm.path, confirm.done)}
                        />
                    </>
                );
            }}
        </Async>
    );
}
