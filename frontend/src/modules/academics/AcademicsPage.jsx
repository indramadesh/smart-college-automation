// Departments, academic years, courses, sections, subjects and faculty allocations.
import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Tabs } from "../../components/ui";
import { fmtDate } from "../../utils/format";

/**
 * Generic list + create/edit for one entity.
 * fields: [{ key, label, type?: 'text'|'number'|'date'|'select', options?, required? }]
 */
function EntityTab({ title, path, columns, fields, toPayload = (f) => f, fromRow, canEdit, extraActions, filters, onChanged }) {
    const toast = useToast();
    const list = useApi(`${path}${qs(filters)}`);
    const [modal, setModal] = useState(null);
    const [form, setForm] = useState({});
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState(null);

    const open = (row) => {
        setForm(row ? fromRow(row) : Object.fromEntries(fields.map((f) => [f.key, f.default ?? ""])));
        setModal(row ? { id: row.id } : { id: null });
    };
    const save = async () => {
        setBusy(true);
        try {
            const payload = toPayload(form);
            if (modal.id) await api.patch(`${path}/${modal.id}`, payload);
            else await api.post(path, payload);
            toast.success(`${title} saved`);
            setModal(null);
            list.reload();
            onChanged?.();
        } catch (e) {
            toast.apiError(e, "Save failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Card
                title={title}
                flush
                actions={canEdit && <Button size="sm" variant="primary" icon="plus" onClick={() => open(null)}>Add</Button>}
            >
                <Async state={list}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            empty={<EmptyState title={`No ${title.toLowerCase()} yet`} />}
                            columns={[
                                ...columns,
                                ...(canEdit
                                    ? [
                                          {
                                              key: "_act",
                                              label: "",
                                              className: "right",
                                              render: (r) => (
                                                  <div className="row" style={{ justifyContent: "flex-end" }}>
                                                      {extraActions?.(r, list.reload)}
                                                      <Button size="sm" variant="ghost" icon="edit" aria-label="Edit" onClick={() => open(r)} />
                                                      <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => setDeleting(r)} />
                                                  </div>
                                              ),
                                          },
                                      ]
                                    : []),
                            ]}
                        />
                    )}
                </Async>
            </Card>
            <Modal
                open={!!modal}
                title={`${modal?.id ? "Edit" : "Add"} ${title.replace(/s$/, "").toLowerCase()}`}
                onClose={() => setModal(null)}
                footer={
                    <>
                        <Button onClick={() => setModal(null)}>Cancel</Button>
                        <Button variant="primary" loading={busy} disabled={fields.some((f) => f.required && !form[f.key])} onClick={save}>
                            Save
                        </Button>
                    </>
                }
            >
                <div className="form-grid">
                    {fields.map((f) => (
                        <Field key={f.key} label={f.label} hint={f.hint} full={f.full}>
                            {f.type === "select" ? (
                                <Select value={form[f.key] ?? ""} placeholder={f.placeholder ?? "Select…"} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} options={f.options || []} />
                            ) : (
                                <Input type={f.type || "text"} value={form[f.key] ?? ""} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                            )}
                        </Field>
                    ))}
                </div>
            </Modal>
            <ConfirmDialog
                open={!!deleting}
                danger
                title="Delete?"
                message="This cannot be undone. Items that are still in use (e.g. courses with students) cannot be deleted."
                confirmLabel="Delete"
                onClose={() => setDeleting(null)}
                onConfirm={async () => {
                    try {
                        await api.del(`${path}/${deleting.id}`);
                        list.reload();
                        onChanged?.();
            onChanged?.();
                    } catch (e) {
                        toast.apiError(e, "Cannot delete");
                    }
                }}
            />
        </>
    );
}

const num = (v) => (v === "" || v == null ? undefined : Number(v));

function AllocationsTab({ canEdit }) {
    const toast = useToast();
    const sections = useApi("/academics/sections");
    const [sectionId, setSectionId] = useState("");
    const section = sections.data?.find((s) => String(s.id) === sectionId);
    const subjects = useApi(section ? `/academics/subjects${qs({ courseId: section.course_id, semester: section.semester })}` : null);
    const allocs = useApi(sectionId ? `/academics/allocations?sectionId=${sectionId}` : null);
    const faculty = useApi("/faculty?pageSize=200");

    const assign = async (subjectId, facultyId) => {
        try {
            if (!facultyId) {
                const a = allocs.data.find((x) => x.subject_id === subjectId);
                if (a) await api.del(`/academics/allocations/${a.id}`);
            } else {
                await api.put("/academics/allocations", { subjectId, sectionId: Number(sectionId), facultyId: Number(facultyId) });
            }
            toast.success("Allocation saved");
            allocs.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <>
            <div className="toolbar">
                <Select value={sectionId} placeholder="Select section…" onChange={(e) => setSectionId(e.target.value)} options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))} />
            </div>
            {!section ? (
                <Card><EmptyState icon="academics" title="Choose a section to assign faculty to its subjects" /></Card>
            ) : (
                <Card title={`Subjects for ${section.label}`} flush>
                    <Async state={subjects}>
                        {(subs) => (
                            <DataTable
                                rows={subs}
                                empty={<EmptyState title="No subjects defined for this course and semester" />}
                                columns={[
                                    { key: "code", label: "Code", render: (s) => <span className="mono">{s.code}</span> },
                                    { key: "name", label: "Subject", render: (s) => <>{s.name} {s.type === "lab" && <Badge tone="info">lab</Badge>}</> },
                                    { key: "hours_per_week", label: "Hours/week" },
                                    {
                                        key: "faculty",
                                        label: "Faculty",
                                        render: (s) => {
                                            const a = allocs.data?.find((x) => x.subject_id === s.id);
                                            return canEdit ? (
                                                <Select
                                                    value={a ? String(a.faculty_id) : ""}
                                                    placeholder="Not assigned"
                                                    onChange={(e) => assign(s.id, e.target.value)}
                                                    options={(faculty.data || []).map((f) => ({ value: f.id, label: `${f.full_name} (${f.department_code})` }))}
                                                />
                                            ) : (
                                                a?.faculty_name || <span className="subtle">Not assigned</span>
                                            );
                                        },
                                    },
                                ]}
                            />
                        )}
                    </Async>
                </Card>
            )}
        </>
    );
}

export default function AcademicsPage() {
    const { can } = useAuth();
    const toast = useToast();
    const edit = can("academics.manage");
    const [tab, setTab] = useState("departments");
    const depts = useApi("/academics/departments");
    const courses = useApi("/academics/courses");
    const years = useApi("/academics/academic-years");
    const facultyList = useApi(edit ? "/faculty?pageSize=200" : null);
    // After any create/edit/delete, refresh the dropdown sources used by the other tabs.
    const refreshRefs = () => {
        depts.reload();
        courses.reload();
        years.reload();
    };
    const deptOpts = (depts.data || []).map((d) => ({ value: d.id, label: d.name }));
    const courseOpts = (courses.data || []).map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
    const yearOpts = (years.data || []).map((y) => ({ value: y.id, label: y.name }));

    return (
        <>
            <PageHeader title="Departments & courses" subtitle="Academic structure shared by every module" />
            <Tabs
                value={tab}
                onChange={setTab}
                tabs={[
                    { value: "departments", label: "Departments" },
                    { value: "years", label: "Academic years" },
                    { value: "courses", label: "Courses" },
                    { value: "sections", label: "Sections" },
                    { value: "subjects", label: "Subjects" },
                    { value: "allocations", label: "Faculty allocation" },
                ]}
            />
            {tab === "departments" && (
                <EntityTab
                    onChanged={refreshRefs}
                    title="Departments"
                    path="/academics/departments"
                    canEdit={edit}
                    columns={[
                        { key: "code", label: "Code", render: (r) => <Badge tone="primary">{r.code}</Badge> },
                        { key: "name", label: "Name" },
                        { key: "hod_name", label: "HOD" },
                        { key: "student_count", label: "Students" },
                        { key: "faculty_count", label: "Faculty" },
                        { key: "course_count", label: "Courses" },
                    ]}
                    fields={[
                        { key: "name", label: "Name", required: true, full: true },
                        { key: "code", label: "Code", required: true, hint: "Short code, e.g. CSE" },
                        {
                            key: "hodUserId",
                            label: "Head of department",
                            type: "select",
                            placeholder: "No HOD yet",
                            options: (facultyList.data || []).map((f) => ({ value: f.user_id, label: `${f.full_name} (${f.department_code})` })),
                            hint: "Leave requests from this department go to the HOD",
                        },
                    ]}
                    fromRow={(r) => ({ name: r.name, code: r.code, hodUserId: r.hod_user_id ? String(r.hod_user_id) : "" })}
                    toPayload={(f) => ({ name: f.name, code: f.code, hodUserId: f.hodUserId ? Number(f.hodUserId) : null })}
                />
            )}
            {tab === "years" && (
                <EntityTab
                    onChanged={refreshRefs}
                    title="Academic years"
                    path="/academics/academic-years"
                    canEdit={edit}
                    columns={[
                        { key: "name", label: "Year", render: (r) => <>{r.name} {r.is_current && <Badge tone="success">current</Badge>}</> },
                        { key: "start_date", label: "Starts", render: (r) => fmtDate(r.start_date) },
                        { key: "end_date", label: "Ends", render: (r) => fmtDate(r.end_date) },
                    ]}
                    fields={[
                        { key: "name", label: "Name", required: true, hint: "e.g. 2027-28" },
                        { key: "startDate", label: "Start date", type: "date", required: true },
                        { key: "endDate", label: "End date", type: "date", required: true },
                    ]}
                    fromRow={(r) => ({ name: r.name, startDate: r.start_date, endDate: r.end_date })}
                    extraActions={(r, reload) =>
                        !r.is_current && (
                            <Button size="sm" onClick={() => api.post(`/academics/academic-years/${r.id}/set-current`).then(reload).catch((e) => toast.apiError(e))}>
                                Set current
                            </Button>
                        )
                    }
                />
            )}
            {tab === "courses" && (
                <EntityTab
                    onChanged={refreshRefs}
                    title="Courses"
                    path="/academics/courses"
                    canEdit={edit}
                    columns={[
                        { key: "code", label: "Code", render: (r) => <span className="mono">{r.code}</span> },
                        { key: "name", label: "Name" },
                        { key: "department_code", label: "Dept" },
                        { key: "duration_semesters", label: "Semesters" },
                    ]}
                    fields={[
                        { key: "name", label: "Name", required: true, full: true },
                        { key: "code", label: "Code", required: true },
                        { key: "departmentId", label: "Department", type: "select", options: deptOpts, required: true },
                        { key: "durationSemesters", label: "Semesters", type: "number", default: 8 },
                    ]}
                    toPayload={(f) => ({ ...f, departmentId: num(f.departmentId), durationSemesters: num(f.durationSemesters) })}
                    fromRow={(r) => ({ name: r.name, code: r.code, departmentId: String(r.department_id), durationSemesters: r.duration_semesters })}
                />
            )}
            {tab === "sections" && (
                <EntityTab
                    onChanged={refreshRefs}
                    title="Sections"
                    path="/academics/sections"
                    canEdit={edit}
                    columns={[
                        { key: "label", label: "Section", render: (r) => <strong>{r.label}</strong> },
                        { key: "course_name", label: "Course" },
                        { key: "academic_year_name", label: "Year" },
                        { key: "semester", label: "Semester" },
                        { key: "student_count", label: "Students" },
                    ]}
                    fields={[
                        { key: "courseId", label: "Course", type: "select", options: courseOpts, required: true, full: true },
                        { key: "academicYearId", label: "Academic year", type: "select", options: yearOpts, required: true },
                        { key: "semester", label: "Semester", type: "number", required: true },
                        { key: "name", label: "Section name", required: true, hint: "e.g. A" },
                    ]}
                    toPayload={(f) => ({ ...f, courseId: num(f.courseId), academicYearId: num(f.academicYearId), semester: num(f.semester) })}
                    fromRow={(r) => ({ courseId: String(r.course_id), academicYearId: String(r.academic_year_id), semester: r.semester, name: r.name })}
                />
            )}
            {tab === "subjects" && (
                <EntityTab
                    onChanged={refreshRefs}
                    title="Subjects"
                    path="/academics/subjects"
                    canEdit={edit}
                    columns={[
                        { key: "code", label: "Code", render: (r) => <span className="mono">{r.code}</span> },
                        { key: "name", label: "Name", render: (r) => <>{r.name} {r.type === "lab" && <Badge tone="info">lab</Badge>}</> },
                        { key: "course_code", label: "Course" },
                        { key: "semester", label: "Sem" },
                        { key: "credits", label: "Credits" },
                        { key: "hours_per_week", label: "Hours/wk" },
                    ]}
                    fields={[
                        { key: "name", label: "Name", required: true, full: true },
                        { key: "code", label: "Code", required: true },
                        { key: "courseId", label: "Course", type: "select", options: courseOpts, required: true },
                        { key: "semester", label: "Semester", type: "number", required: true },
                        { key: "type", label: "Type", type: "select", options: [{ value: "theory", label: "Theory" }, { value: "lab", label: "Lab" }], default: "theory", placeholder: undefined },
                        { key: "credits", label: "Credits", type: "number", default: 3 },
                        { key: "hoursPerWeek", label: "Hours per week", type: "number", default: 3, hint: "Labs are scheduled as double periods" },
                    ]}
                    toPayload={(f) => ({ ...f, courseId: num(f.courseId), semester: num(f.semester), credits: num(f.credits), hoursPerWeek: num(f.hoursPerWeek) })}
                    fromRow={(r) => ({ name: r.name, code: r.code, courseId: String(r.course_id), semester: r.semester, type: r.type, credits: r.credits, hoursPerWeek: r.hours_per_week })}
                />
            )}
            {tab === "allocations" && <AllocationsTab canEdit={edit} />}
        </>
    );
}
