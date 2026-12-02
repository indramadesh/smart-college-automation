// Examinations home: adapts to the user — student/parent timetable + results, faculty marks entry and
// invigilation duties, exam list for staff, grade scale and hall-ticket verification for controllers.
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Tabs } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import QrScanner from "../library/QrScanner";
import { EXAM_TYPES, STATUS, fmtMarks, gradeTone, typeLabel } from "./examUtils";

/* ---------------- Student / parent ---------------- */
function ChildPicker({ value, onChange }) {
    const dash = useApi("/dashboard");
    const kids = dash.data?.children || [];
    if (kids.length < 2) return null;
    return (
        <div className="toolbar">
            <Select value={value} onChange={(e) => onChange(e.target.value)} options={kids.map((k) => ({ value: k.id, label: `${k.full_name} (${k.student_code})` }))} />
        </div>
    );
}

function MyExams() {
    const { user } = useAuth();
    const [childId, setChildId] = useState("");
    const sched = useApi(`/examinations/schedule/me${qs({ studentId: childId })}`);
    const results = useApi(`/examinations/results/me${qs({ studentId: childId })}`);
    const studentQ = childId ? `?studentId=${childId}` : "";
    return (
        <div className="stack">
            {!user.student && <ChildPicker value={childId} onChange={setChildId} />}
            <Async state={sched}>
                {(d) =>
                    !d.exams.length ? (
                        <Card>
                            <EmptyState icon="exam" title="No exams scheduled">Published exam timetables will appear here.</EmptyState>
                        </Card>
                    ) : (
                        d.exams
                            .filter((e) => e.status === "scheduled")
                            .map((e) => (
                                <Card
                                    key={e.id}
                                    title={
                                        <div className="row">
                                            <h2>{e.name}</h2>
                                            <Badge>{typeLabel(e.type)}</Badge>
                                        </div>
                                    }
                                    actions={
                                        <Link className="btn btn-sm" to={`/examinations/${e.id}/hall-ticket${studentQ}`}>
                                            <Icon name="idcard" /> Hall ticket
                                        </Link>
                                    }
                                    flush
                                >
                                    <DataTable
                                        rows={e.papers}
                                        columns={[
                                            { key: "exam_date", label: "Date", render: (p) => fmtDate(p.exam_date) },
                                            { key: "time", label: "Time", render: (p) => `${p.start_time}–${p.end_time}` },
                                            { key: "subject", label: "Subject", render: (p) => `${p.subject_code} · ${p.subject_name}` },
                                            { key: "rooms", label: "Room", render: (p) => p.rooms || "TBA" },
                                            { key: "max_marks", label: "Max", render: (p) => fmtMarks(p.max_marks) },
                                        ]}
                                    />
                                </Card>
                            ))
                    )
                }
            </Async>
            <Card title="Results" flush>
                <Async state={results}>
                    {(d) => (
                        <DataTable
                            rows={d.results}
                            rowKey="_"
                            empty={<EmptyState icon="award" title="No results yet">Results appear once the exam cell publishes them.</EmptyState>}
                            columns={[
                                { key: "exam", label: "Exam", render: (r) => <strong>{r.exam.name}</strong> },
                                { key: "published", label: "Published", render: (r) => fmtDate(r.exam.publishedAt) },
                                { key: "total", label: "Total", render: (r) => `${fmtMarks(r.total)} / ${fmtMarks(r.maxTotal)}` },
                                { key: "percent", label: "%", render: (r) => (r.percent ?? "—") },
                                { key: "sgpa", label: "SGPA", render: (r) => r.sgpa ?? "—" },
                                { key: "result", label: "Result", render: (r) => <Badge tone={r.result === "pass" ? "success" : r.result === "fail" ? "danger" : ""}>{r.result}</Badge> },
                                { key: "grades", label: "Grades", render: (r) => <div className="row" style={{ gap: 4 }}>{r.subjects.map((s) => <Badge key={s.paperId} tone={gradeTone(s.grade)}>{s.subjectCode}: {s.grade || "—"}</Badge>)}</div> },
                                { key: "sheet", label: "", render: (r) => <Link to={`/examinations/${r.exam.id}/results/${d.studentId}`}>Mark sheet</Link> },
                            ]}
                        />
                    )}
                </Async>
            </Card>
        </div>
    );
}

/* ---------------- Faculty ---------------- */
function MarksEntryList() {
    const rows = useApi("/examinations/marks-entry");
    const navigate = useNavigate();
    return (
        <Card title="Marks entry" flush>
            <Async state={rows}>
                {(list) => (
                    <DataTable
                        rows={list}
                        rowKey="key"
                        onRowClick={(r) => navigate(`/examinations/papers/${r.paper_id}/sections/${r.section_id}`)}
                        empty={<EmptyState icon="edit" title="No papers to mark">Papers you teach appear here once an exam schedule is published.</EmptyState>}
                        columns={[
                            { key: "exam_name", label: "Exam" },
                            { key: "subject", label: "Paper", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                            { key: "section_label", label: "Section" },
                            { key: "exam_date", label: "Date", render: (r) => fmtDate(r.exam_date) },
                            { key: "faculty_name", label: "Faculty" },
                            { key: "progress", label: "Entered", render: (r) => `${r.entered} / ${r.students}` },
                            { key: "status", label: "Status", render: (r) => (r.submitted_at ? <Badge tone="success">Locked</Badge> : <Badge tone="warning">Open</Badge>) },
                        ]}
                    />
                )}
            </Async>
        </Card>
    );
}

function Invigilation() {
    const duties = useApi("/examinations/invigilation/me");
    return (
        <Card title="My invigilation duties" flush>
            <Async state={duties}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        empty={<EmptyState icon="clock" title="No invigilation duties" />}
                        columns={[
                            { key: "exam_date", label: "Date", render: (r) => fmtDate(r.exam_date) },
                            { key: "time", label: "Time", render: (r) => `${r.start_time}–${r.end_time}` },
                            { key: "room", label: "Room", render: (r) => <strong>{r.room}</strong> },
                            { key: "subject", label: "Paper", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                            { key: "section_label", label: "Section", render: (r) => r.section_label || "—" },
                            { key: "exam_name", label: "Exam" },
                        ]}
                    />
                )}
            </Async>
        </Card>
    );
}

/* ---------------- Staff: exam list ---------------- */
function CreateExamModal({ open, onClose, onCreated }) {
    const toast = useToast();
    const meta = useApi(open ? "/examinations/meta" : null);
    const [f, setF] = useState({ name: "", type: "internal_1", academicYearId: "", semester: "", sectionIds: [], description: "" });
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
    const yearId = f.academicYearId || meta.data?.academicYears.find((y) => y.is_current)?.id || "";
    const sections = (meta.data?.sections || []).filter((s) => String(s.academic_year_id) === String(yearId) && (!f.semester || String(s.semester) === String(f.semester)));
    const toggle = (sid) => setF((s) => ({ ...s, sectionIds: s.sectionIds.includes(sid) ? s.sectionIds.filter((x) => x !== sid) : [...s.sectionIds, sid] }));
    const save = async () => {
        setBusy(true);
        try {
            const exam = await api.post("/examinations/exams", {
                name: f.name, type: f.type, academicYearId: Number(yearId), semester: f.semester ? Number(f.semester) : undefined,
                description: f.description || undefined, sectionIds: f.sectionIds,
            });
            toast.success("Exam created", "Now add papers to the schedule.");
            onCreated(exam);
        } catch (e) {
            toast.apiError(e, "Could not create exam");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="New exam"
            onClose={onClose}
            wide
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.name || !f.sectionIds.length} onClick={save}>
                        Create
                    </Button>
                </>
            }
        >
            <Async state={meta}>
                {(m) => (
                    <div className="form-grid">
                        <Field label="Name">
                            <Input value={f.name} onChange={set("name")} placeholder="e.g. Internal Assessment 2" />
                        </Field>
                        <Field label="Type">
                            <Select value={f.type} onChange={set("type")} options={Object.entries(EXAM_TYPES).map(([value, label]) => ({ value, label }))} />
                        </Field>
                        <Field label="Academic year">
                            <Select value={yearId} onChange={set("academicYearId")} options={m.academicYears.map((y) => ({ value: y.id, label: y.name }))} />
                        </Field>
                        <Field label="Semester (filters sections)">
                            <Select value={f.semester} onChange={set("semester")} placeholder="Any" options={[...new Set(m.sections.map((s) => s.semester))].sort((a, b) => a - b).map((s) => ({ value: s, label: `Semester ${s}` }))} />
                        </Field>
                        <Field label="Sections sitting the exam" full>
                            <div className="row">
                                {sections.map((s) => (
                                    <label key={s.id} className="row" style={{ gap: 6 }}>
                                        <input type="checkbox" checked={f.sectionIds.includes(s.id)} onChange={() => toggle(s.id)} /> {s.label}
                                    </label>
                                ))}
                                {!sections.length && <span className="subtle">No sections for this selection</span>}
                            </div>
                        </Field>
                        <Field label="Description" full>
                            <Input value={f.description} onChange={set("description")} />
                        </Field>
                    </div>
                )}
            </Async>
        </Modal>
    );
}

function ExamList() {
    const { can } = useAuth();
    const navigate = useNavigate();
    const [status, setStatus] = useState("");
    const [creating, setCreating] = useState(false);
    const exams = useApi(`/examinations/exams${qs({ status })}`);
    return (
        <>
            <div className="toolbar">
                <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="All statuses" options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
                <div className="grow" />
                {can("exam.manage") && (
                    <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                        New exam
                    </Button>
                )}
            </div>
            <Card flush>
                <Async state={exams}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            onRowClick={(r) => navigate(`/examinations/${r.id}`)}
                            empty={<EmptyState icon="exam" title="No exams yet" />}
                            columns={[
                                { key: "name", label: "Exam", render: (r) => <strong>{r.name}</strong> },
                                { key: "type", label: "Type", render: (r) => typeLabel(r.type) },
                                { key: "sections", label: "Sections", render: (r) => <span className="subtle">{r.sections}</span> },
                                { key: "dates", label: "Dates", render: (r) => (r.first_date ? `${fmtDate(r.first_date)} – ${fmtDate(r.last_date)}` : "—") },
                                { key: "paper_count", label: "Papers" },
                                { key: "status", label: "Status", render: (r) => <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge> },
                            ]}
                        />
                    )}
                </Async>
            </Card>
            <CreateExamModal
                open={creating}
                onClose={() => setCreating(false)}
                onCreated={(e) => {
                    setCreating(false);
                    navigate(`/examinations/${e.id}`);
                }}
            />
        </>
    );
}

/* ---------------- Grade scale ---------------- */
function GradeScale() {
    const { can } = useAuth();
    const toast = useToast();
    const scale = useApi("/examinations/grade-scale");
    const [edit, setEdit] = useState(null);
    const save = async () => {
        try {
            const rows = await api.put("/examinations/grade-scale", {
                grades: edit.map((g) => ({ grade: g.grade, minPercent: Number(g.min_percent), gradePoint: Number(g.grade_point), isPass: !!g.is_pass })),
            });
            scale.setData(rows);
            setEdit(null);
            toast.success("Grade scale saved");
        } catch (e) {
            toast.apiError(e, "Could not save");
        }
    };
    const upd = (i, k, v) => setEdit((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
    return (
        <Card
            title="Grade scale"
            actions={
                can("exam.manage") &&
                (edit ? (
                    <>
                        <Button size="sm" onClick={() => setEdit([...edit, { grade: "", min_percent: "", grade_point: "", is_pass: true }])}>Add grade</Button>
                        <Button size="sm" onClick={() => setEdit(null)}>Cancel</Button>
                        <Button size="sm" variant="primary" onClick={save}>Save</Button>
                    </>
                ) : (
                    <Button size="sm" icon="edit" onClick={() => setEdit(scale.data)}>Edit</Button>
                ))
            }
            flush
        >
            <Async state={scale}>
                {(rows) =>
                    edit ? (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr><th>Grade</th><th>Min %</th><th>Grade point</th><th>Pass</th><th /></tr>
                                </thead>
                                <tbody>
                                    {edit.map((g, i) => (
                                        <tr key={i}>
                                            <td><Input value={g.grade} onChange={(e) => upd(i, "grade", e.target.value)} style={{ width: 80 }} /></td>
                                            <td><Input type="number" value={g.min_percent} onChange={(e) => upd(i, "min_percent", e.target.value)} style={{ width: 100 }} /></td>
                                            <td><Input type="number" value={g.grade_point} onChange={(e) => upd(i, "grade_point", e.target.value)} style={{ width: 100 }} /></td>
                                            <td><input type="checkbox" checked={!!g.is_pass} onChange={(e) => upd(i, "is_pass", e.target.checked)} /></td>
                                            <td><Button size="sm" variant="ghost" icon="trash" onClick={() => setEdit(edit.filter((_, j) => j !== i))} /></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <DataTable
                            rows={rows}
                            rowKey="grade"
                            columns={[
                                { key: "grade", label: "Grade", render: (g) => <Badge tone={gradeTone(g.grade)}>{g.grade}</Badge> },
                                { key: "min_percent", label: "From %", render: (g) => Number(g.min_percent) },
                                { key: "grade_point", label: "Grade point", render: (g) => Number(g.grade_point) },
                                { key: "is_pass", label: "Result", render: (g) => (g.is_pass ? "Pass" : "Fail") },
                            ]}
                        />
                    )
                }
            </Async>
            <p className="subtle" style={{ padding: "10px 14px" }}>
                A paper is passed when marks ≥ its pass marks. SGPA = Σ(credits × grade point) / Σ credits, for semester-end exams. Absent = AB (0 points).
            </p>
        </Card>
    );
}

/* ---------------- Hall ticket verification ---------------- */
function VerifyHallTicket() {
    const toast = useToast();
    const [result, setResult] = useState(null);
    const [busy, setBusy] = useState(false);
    const check = async (code) => {
        setBusy(true);
        try {
            const r = await api.get(`/examinations/hall-tickets/verify${qs({ code })}`);
            setResult({ ok: true, at: new Date(), ...r });
            const who = r.student ? `${r.student.fullName} · ${r.student.studentCode}` : "";
            return r.eligible === false
                ? { ok: false, title: "Not eligible", message: `${who} — attendance shortage in ${(r.ineligibleSubjects || []).join(", ")}` }
                : { ok: true, title: "Valid hall ticket", message: who };
        } catch (e) {
            setResult({ ok: false, at: new Date(), message: e.message });
            toast.apiError(e, "Invalid hall ticket");
            return { ok: false, title: "Invalid hall ticket", message: e.message };
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="grid grid-2">
            <Card title="Scan hall ticket">
                <QrScanner onScan={check} busy={busy} placeholder="SCMH1.…" manualLabel="Verify" continuous title="Exam hall entry" hint="Scan the student's hall ticket" />
            </Card>
            <Card title="Result">
                {!result ? (
                    <EmptyState icon="qr" title="Scan a hall ticket QR" />
                ) : result.ok ? (
                    <div className="stack">
                        <div className={`alert ${result.eligible ? "success" : "danger"}`}>
                            <Icon name={result.eligible ? "check" : "alert"} size={18} />
                            {result.eligible ? "Valid hall ticket — eligible" : `Valid ticket, but NOT eligible${result.ineligibleSubjects.length ? ` (${result.ineligibleSubjects.join(", ")})` : ""}`}
                        </div>
                        <dl className="kv">
                            <dt>Student</dt>
                            <dd>{result.student.fullName}</dd>
                            <dt>Student ID</dt>
                            <dd>{result.student.studentCode}</dd>
                            <dt>Section</dt>
                            <dd>{result.student.section}</dd>
                            <dt>Exam</dt>
                            <dd>{result.exam.name}</dd>
                            <dt>Checked</dt>
                            <dd>{fmtDateTime(result.at)}</dd>
                        </dl>
                    </div>
                ) : (
                    <div className="alert danger">
                        <Icon name="alert" size={18} /> {result.message}
                    </div>
                )}
            </Card>
        </div>
    );
}

export default function ExamsPage() {
    const { user, can } = useAuth();
    const selfService = can("exam.read") && (!!user.student || user.roles.includes("parent"));
    const staff = can("exam.manage", "exam.analysis", "exam.marks_entry");
    const tabs = [
        selfService && { value: "mine", label: user.student ? "My exams" : "Exams & results" },
        can("exam.marks_entry") && { value: "marks", label: "Marks entry" },
        can("exam.marks_entry") && { value: "duty", label: "Invigilation" },
        staff && { value: "exams", label: "All exams" },
        can("exam.manage", "exam.marks_entry") && { value: "verify", label: "Verify hall ticket" },
        staff && { value: "grades", label: "Grade scale" },
    ].filter(Boolean);
    const [tab, setTab] = useState(tabs[0]?.value);
    const current = tabs.some((t) => t.value === tab) ? tab : tabs[0]?.value;
    return (
        <>
            <PageHeader title="Examinations" subtitle={selfService ? "Exam timetable, hall tickets and results" : "Schedules, marks, results and analysis"} />
            {tabs.length > 1 && <Tabs tabs={tabs} value={current} onChange={setTab} />}
            <div className="mt-2">
                {current === "mine" && <MyExams />}
                {current === "marks" && <MarksEntryList />}
                {current === "duty" && <Invigilation />}
                {current === "exams" && <ExamList />}
                {current === "verify" && <VerifyHallTicket />}
                {current === "grades" && <GradeScale />}
                {!current && <EmptyState icon="lock" title="Nothing to show" />}
            </div>
        </>
    );
}
