// Staff quick wizard: add a new student (personal → academic → guardian → review). Route: /admissions/new-student
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Button, Card, Field, Input, Modal, PageHeader, Select, Textarea } from "../../components/ui";
import { emptyStudent, formToPayload } from "../students/studentFormUtils";

const STEPS = ["Personal", "Academic allocation", "Guardian", "Review"];

const REQUIRED = [
    ["fullName", "email", "dateOfBirth", "gender"],
    ["admissionNo", "departmentId", "courseId"],
    [],
    [],
];

export default function NewStudentWizard() {
    const toast = useToast();
    const navigate = useNavigate();
    const [step, setStep] = useState(0);
    const [v, setV] = useState({ ...emptyStudent });
    const [createParent, setCreateParent] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const depts = useApi("/academics/departments");
    const courses = useApi(v.departmentId ? `/academics/courses?departmentId=${v.departmentId}` : null);
    const sections = useApi(v.courseId ? `/academics/sections?courseId=${v.courseId}` : null);

    const set = (k) => (e) => {
        const next = { ...v, [k]: e.target.value };
        if (k === "departmentId") Object.assign(next, { courseId: "", sectionId: "" });
        if (k === "courseId") next.sectionId = "";
        setV(next);
    };
    const missing = REQUIRED[step].filter((k) => !v[k]);
    const nameOf = (list, id, f = "name") => (list.data || []).find((x) => String(x.id) === String(id))?.[f] || "—";

    const submit = async () => {
        setBusy(true);
        try {
            const r = await api.post("/students", formToPayload(v));
            let parent = null;
            if (createParent && v.guardianEmail && v.guardianName) {
                try {
                    parent = await api.post(`/students/${r.student.id}/guardians`, {
                        email: v.guardianEmail,
                        fullName: v.guardianName,
                        phone: v.guardianPhone,
                        relation: v.guardianRelation,
                    });
                } catch (e) {
                    parent = { error: e.message };
                }
            }
            setResult({ ...r, parent });
        } catch (e) {
            toast.apiError(e, "Could not create the student");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="stack">
            <PageHeader back={<Link to="/admissions" className="subtle">← Admissions</Link>} title="Add new student" subtitle="Create the student login and record in four steps" />
            <div className="steps">
                {STEPS.map((n, i) => (
                    <div key={n} className={`step ${step === i ? "active" : step > i ? "done" : ""}`}>
                        <span className="n">{step > i ? "✓" : i + 1}</span> {n}
                    </div>
                ))}
            </div>
            <Card>
                {step === 0 && (
                    <div className="form-grid">
                        <Field label="Full name"><Input value={v.fullName} onChange={set("fullName")} /></Field>
                        <Field label="Email (login)"><Input type="email" value={v.email} onChange={set("email")} /></Field>
                        <Field label="Phone"><Input value={v.phone} onChange={set("phone")} /></Field>
                        <Field label="Date of birth"><Input type="date" value={v.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
                        <Field label="Gender">
                            <Select value={v.gender} placeholder="Select…" onChange={set("gender")} options={["male", "female", "other"].map((g) => ({ value: g, label: g }))} />
                        </Field>
                        <Field label="Address" full><Textarea rows={2} value={v.address} onChange={set("address")} /></Field>
                    </div>
                )}
                {step === 1 && (
                    <div className="form-grid">
                        <Field label="Admission number"><Input value={v.admissionNo} onChange={set("admissionNo")} /></Field>
                        <Field label="Admission date"><Input type="date" value={v.admissionDate} onChange={set("admissionDate")} /></Field>
                        <Field label="Department">
                            <Select value={v.departmentId} placeholder="Select…" onChange={set("departmentId")} options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} />
                        </Field>
                        <Field label="Course">
                            <Select value={v.courseId} placeholder="Select…" onChange={set("courseId")} options={(courses.data || []).map((c) => ({ value: c.id, label: c.name }))} />
                        </Field>
                        <Field label="Section / class">
                            <Select value={v.sectionId} placeholder="Assign later" onChange={set("sectionId")} options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))} />
                        </Field>
                    </div>
                )}
                {step === 2 && (
                    <div className="form-grid">
                        <Field label="Guardian name"><Input value={v.guardianName} onChange={set("guardianName")} /></Field>
                        <Field label="Relation"><Input value={v.guardianRelation} onChange={set("guardianRelation")} placeholder="Father / Mother / …" /></Field>
                        <Field label="Guardian phone"><Input value={v.guardianPhone} onChange={set("guardianPhone")} /></Field>
                        <Field label="Guardian email"><Input type="email" value={v.guardianEmail} onChange={set("guardianEmail")} /></Field>
                        <Field full>
                            <label className="checkbox">
                                <input type="checkbox" checked={createParent} disabled={!v.guardianEmail || !v.guardianName} onChange={(e) => setCreateParent(e.target.checked)} />
                                <span>Create (or link) a parent login for this guardian</span>
                            </label>
                        </Field>
                    </div>
                )}
                {step === 3 && (
                    <dl className="kv">
                        <dt>Name</dt><dd>{v.fullName}</dd>
                        <dt>Email</dt><dd>{v.email}</dd>
                        <dt>Date of birth</dt><dd>{v.dateOfBirth} · {v.gender}</dd>
                        <dt>Admission no</dt><dd>{v.admissionNo}</dd>
                        <dt>Department</dt><dd>{nameOf(depts, v.departmentId)}</dd>
                        <dt>Course</dt><dd>{nameOf(courses, v.courseId)}</dd>
                        <dt>Section</dt><dd>{v.sectionId ? nameOf(sections, v.sectionId, "label") : "Assign later"}</dd>
                        <dt>Guardian</dt><dd>{v.guardianName || "—"} {v.guardianPhone && `· ${v.guardianPhone}`} {v.guardianEmail && `· ${v.guardianEmail}`}</dd>
                        <dt>Parent login</dt><dd>{createParent ? "Will be created / linked" : "No"}</dd>
                    </dl>
                )}
                {missing.length > 0 && <p className="subtle mt-1">Required: {missing.join(", ")}</p>}
                <div className="row mt-1" style={{ justifyContent: "space-between" }}>
                    <Button disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
                    {step < 3 ? (
                        <Button variant="primary" disabled={missing.length > 0} onClick={() => setStep(step + 1)}>Next</Button>
                    ) : (
                        <Button variant="primary" icon="check" loading={busy} onClick={submit}>Create student</Button>
                    )}
                </div>
            </Card>
            {result && (
                <Modal
                    open
                    title="Student created"
                    onClose={() => navigate(`/students/${result.student.id}`)}
                    footer={<Button variant="primary" onClick={() => navigate(`/students/${result.student.id}`)}>Open student</Button>}
                >
                    <div className="stack">
                        <p>Temporary passwords are shown only once and must be changed at first login.</p>
                        <dl className="kv">
                            <dt>Student ID</dt><dd className="mono">{result.student.student_code}</dd>
                            <dt>Email</dt><dd>{v.email}</dd>
                            <dt>Temporary password</dt><dd><code style={{ fontSize: 15 }}>{result.temporaryPassword || "(set manually)"}</code></dd>
                        </dl>
                        {result.parent?.error && <div className="alert warning">Parent login not created: {result.parent.error}</div>}
                        {result.parent && !result.parent.error && (
                            <dl className="kv">
                                <dt>Parent email</dt><dd>{v.guardianEmail}</dd>
                                <dt>Parent password</dt>
                                <dd>{result.parent.temporaryPassword ? <code style={{ fontSize: 15 }}>{result.parent.temporaryPassword}</code> : "Existing account linked"}</dd>
                            </dl>
                        )}
                    </div>
                </Modal>
            )}
        </div>
    );
}
