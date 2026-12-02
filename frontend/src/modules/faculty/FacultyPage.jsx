import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import CredentialsNotice from "../../components/CredentialsNotice";
import {
    Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Progress, Select, StatusBadge,
} from "../../components/ui";

const empty = { fullName: "", email: "", phone: "", departmentId: "", designation: "", qualification: "", joinedOn: "", maxWeeklyHours: 18, status: "active", isHod: false };

function FacultyForm({ value, onChange, editing }) {
    const depts = useApi("/academics/departments");
    const set = (k) => (e) => onChange({ ...value, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
    return (
        <div className="form-grid">
            <Field label="Full name"><Input value={value.fullName} onChange={set("fullName")} /></Field>
            <Field label="Email (login)"><Input type="email" value={value.email} onChange={set("email")} /></Field>
            <Field label="Department">
                <Select value={value.departmentId} placeholder="Select…" onChange={set("departmentId")} options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} />
            </Field>
            <Field label="Designation"><Input value={value.designation} onChange={set("designation")} placeholder="Assistant Professor" /></Field>
            <Field label="Qualification"><Input value={value.qualification} onChange={set("qualification")} placeholder="M.Tech, Ph.D" /></Field>
            <Field label="Phone"><Input value={value.phone} onChange={set("phone")} /></Field>
            <Field label="Joined on"><Input type="date" value={value.joinedOn} onChange={set("joinedOn")} /></Field>
            <Field label="Max teaching periods / week" hint="Used for workload limits in the timetable">
                <Input type="number" min={1} max={60} value={value.maxWeeklyHours} onChange={set("maxWeeklyHours")} />
            </Field>
            {editing ? (
                <Field label="Status">
                    <Select value={value.status} onChange={set("status")} options={["active", "on_leave", "inactive"].map((s) => ({ value: s, label: s.replace("_", " ") }))} />
                </Field>
            ) : (
                <label className="checkbox">
                    <input type="checkbox" checked={value.isHod} onChange={set("isHod")} /> Head of this department
                </label>
            )}
        </div>
    );
}

function WorkloadModal({ faculty, onClose }) {
    const w = useApi(faculty ? `/faculty/${faculty.id}/workload` : null);
    if (!faculty) return null;
    return (
        <Modal open wide title={`Workload — ${faculty.full_name}`} onClose={onClose}>
            <Async state={w}>
                {(d) => (
                    <div className="stack">
                        <div className="grid grid-3">
                            <div><div className="subtle">Scheduled periods / week</div><h2>{d.scheduledPeriods} / {d.maxWeeklyHours}</h2></div>
                            <div><div className="subtle">Allocated hours</div><h2>{d.allocatedHours}</h2></div>
                            <div><div className="subtle">Utilization</div><h2>{d.utilizationPercent}%</h2></div>
                        </div>
                        <Progress value={d.utilizationPercent} />
                        {d.overloaded && <div className="alert danger">Allocated hours exceed the weekly limit.</div>}
                        <DataTable
                            rows={d.allocations}
                            empty={<EmptyState title="No subjects allocated" />}
                            columns={[
                                { key: "section_label", label: "Section" },
                                { key: "subject_code", label: "Subject", render: (r) => `${r.subject_code} · ${r.subject_name}` },
                                { key: "hours_per_week", label: "Hours/week" },
                                { key: "scheduled_periods", label: "Scheduled", render: (r) => <Badge tone={r.scheduled_periods >= r.hours_per_week ? "success" : "warning"}>{r.scheduled_periods}</Badge> },
                            ]}
                        />
                    </div>
                )}
            </Async>
        </Modal>
    );
}

export default function FacultyPage() {
    const { can } = useAuth();
    const toast = useToast();
    const [filters, setFilters] = useState({ search: "", departmentId: "" });
    const [page, setPage] = useState(1);
    const list = useApi(`/faculty${qs({ ...filters, page })}`, { paged: true });
    const depts = useApi("/academics/departments");
    const [modal, setModal] = useState(null); // { mode: 'create'|'edit', id? }
    const [form, setForm] = useState(empty);
    const [busy, setBusy] = useState(false);
    const [creds, setCreds] = useState(null);
    const [workload, setWorkload] = useState(null);
    const manage = can("faculty.manage");

    const save = async () => {
        setBusy(true);
        try {
            const payload = { ...form, departmentId: Number(form.departmentId), maxWeeklyHours: Number(form.maxWeeklyHours) };
            for (const k of Object.keys(payload)) if (payload[k] === "") delete payload[k];
            if (modal.mode === "create") {
                delete payload.status;
                const r = await api.post("/faculty", payload);
                setCreds({ email: form.email, code: r.faculty.faculty_code, temporaryPassword: r.temporaryPassword });
            } else {
                delete payload.isHod;
                await api.patch(`/faculty/${modal.id}`, payload);
                toast.success("Faculty updated");
            }
            setModal(null);
            list.reload();
        } catch (e) {
            toast.apiError(e, "Save failed");
        } finally {
            setBusy(false);
        }
    };

    const edit = (f) => {
        setForm({
            fullName: f.full_name, email: f.email, phone: f.phone || "", departmentId: String(f.department_id), designation: f.designation || "",
            qualification: f.qualification || "", joinedOn: f.joined_on || "", maxWeeklyHours: f.max_weekly_hours, status: f.status,
        });
        setModal({ mode: "edit", id: f.id });
    };

    return (
        <>
            <PageHeader
                title="Faculty"
                subtitle="Faculty profiles, departments and teaching workload"
                actions={manage && <Button variant="primary" icon="plus" onClick={() => { setForm(empty); setModal({ mode: "create" }); }}>Add faculty</Button>}
            />
            <div className="toolbar">
                <Input className="grow" placeholder="Search name, ID or email…" value={filters.search} onChange={(e) => { setFilters({ ...filters, search: e.target.value }); setPage(1); }} />
                <Select value={filters.departmentId} placeholder="All departments" onChange={(e) => { setFilters({ ...filters, departmentId: e.target.value }); setPage(1); }} options={(depts.data || []).map((d) => ({ value: d.id, label: d.code }))} />
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="faculty" title="No faculty found" />}
                                columns={[
                                    { key: "faculty_code", label: "ID", render: (r) => <span className="mono">{r.faculty_code}</span> },
                                    { key: "full_name", label: "Name", render: (r) => <><strong>{r.full_name}</strong><div className="subtle">{r.designation}</div></> },
                                    { key: "department_code", label: "Dept" },
                                    {
                                        key: "load",
                                        label: "Workload",
                                        render: (r) => (
                                            <div style={{ minWidth: 140 }}>
                                                <div className="subtle">{r.weekly_periods} / {r.max_weekly_hours} periods</div>
                                                <Progress value={(r.weekly_periods / r.max_weekly_hours) * 100} />
                                            </div>
                                        ),
                                    },
                                    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                    {
                                        key: "act",
                                        label: "",
                                        className: "right",
                                        render: (r) => (
                                            <div className="row" style={{ justifyContent: "flex-end" }}>
                                                <Button size="sm" onClick={() => setWorkload(r)}>Workload</Button>
                                                {manage && <Button size="sm" variant="ghost" icon="edit" aria-label="Edit" onClick={() => edit(r)} />}
                                            </div>
                                        ),
                                    },
                                ]}
                            />
                            <Pagination meta={list.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <Modal
                open={!!modal}
                wide
                title={modal?.mode === "create" ? "Add faculty" : "Edit faculty"}
                onClose={() => setModal(null)}
                footer={
                    <>
                        <Button onClick={() => setModal(null)}>Cancel</Button>
                        <Button variant="primary" loading={busy} disabled={!form.fullName || !form.email || !form.departmentId} onClick={save}>
                            Save
                        </Button>
                    </>
                }
            >
                <FacultyForm value={form} onChange={setForm} editing={modal?.mode === "edit"} />
            </Modal>
            <WorkloadModal faculty={workload} onClose={() => setWorkload(null)} />
            <CredentialsNotice creds={creds} onClose={() => setCreds(null)} />
        </>
    );
}
