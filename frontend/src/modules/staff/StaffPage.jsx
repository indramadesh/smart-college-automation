// Non-teaching staff directory. Route: /staff
import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import CredentialsNotice from "../../components/CredentialsNotice";
import AccessModal from "../users/AccessModal";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, StatusBadge } from "../../components/ui";
import { fmtDate } from "../../utils/format";

const TYPES = [
    "accountant", "librarian", "lab_staff", "office_staff", "exam_controller", "admissions_officer",
    "hostel_warden", "transport_manager", "placement_officer", "security", "vendor", "other",
];
const label = (t) => String(t || "").replace(/_/g, " ");
const BLOOD = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const EMPTY = {
    fullName: "", email: "", phone: "", staffType: "office_staff", departmentId: "", designation: "", joiningDate: "",
    bloodGroup: "", emergencyContactName: "", emergencyContactPhone: "", status: "active", linkExisting: false,
};

function StaffModal({ staff, onClose, onSaved }) {
    const toast = useToast();
    const depts = useApi("/academics/departments");
    const editing = !!staff;
    const [v, setV] = useState(() =>
        staff
            ? {
                  ...EMPTY,
                  fullName: staff.full_name, email: staff.email, phone: staff.phone || "", staffType: staff.staff_type,
                  departmentId: staff.department_id ? String(staff.department_id) : "", designation: staff.designation || "",
                  joiningDate: staff.joining_date || "", bloodGroup: staff.blood_group || "",
                  emergencyContactName: staff.emergency_contact_name || "", emergencyContactPhone: staff.emergency_contact_phone || "",
                  status: staff.status,
              }
            : EMPTY
    );
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setV({ ...v, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
    const save = async () => {
        setBusy(true);
        try {
            const departmentId = v.departmentId ? Number(v.departmentId) : null;
            if (editing) {
                const body = {
                    fullName: v.fullName, phone: v.phone, staffType: v.staffType, departmentId, designation: v.designation,
                    joiningDate: v.joiningDate, bloodGroup: v.bloodGroup, emergencyContactName: v.emergencyContactName,
                    emergencyContactPhone: v.emergencyContactPhone, status: v.status,
                };
                await api.patch(`/staff/${staff.id}`, body);
                toast.success("Staff member updated");
                onSaved(null);
            } else {
                const body = { fullName: v.fullName, email: v.email, staffType: v.staffType, linkExisting: v.linkExisting, departmentId };
                for (const k of ["phone", "designation", "joiningDate", "bloodGroup", "emergencyContactName", "emergencyContactPhone"]) if (v[k]) body[k] = v[k];
                const r = await api.post("/staff", body);
                onSaved({ email: v.email, code: r.staff.employee_code, temporaryPassword: r.temporaryPassword });
            }
        } catch (e) {
            toast.apiError(e, "Could not save");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            wide
            title={editing ? `Edit ${staff.full_name}` : "Add staff member"}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!v.fullName || !v.email} onClick={save}>Save</Button>
                </>
            }
        >
            <div className="form-grid">
                <Field label="Full name"><Input value={v.fullName} onChange={set("fullName")} /></Field>
                <Field label="Email (login)"><Input type="email" value={v.email} disabled={editing} onChange={set("email")} /></Field>
                <Field label="Phone"><Input value={v.phone} onChange={set("phone")} /></Field>
                <Field label="Staff type" hint="Grants the matching login role">
                    <Select value={v.staffType} onChange={set("staffType")} options={TYPES.map((t) => ({ value: t, label: label(t) }))} />
                </Field>
                <Field label="Department (optional)">
                    <Select value={v.departmentId} onChange={set("departmentId")} placeholder="None" options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} />
                </Field>
                <Field label="Designation"><Input value={v.designation} onChange={set("designation")} /></Field>
                <Field label="Joining date"><Input type="date" value={v.joiningDate} onChange={set("joiningDate")} /></Field>
                <Field label="Blood group">
                    <Select value={v.bloodGroup} onChange={set("bloodGroup")} placeholder="—" options={BLOOD.map((b) => ({ value: b, label: b }))} />
                </Field>
                <Field label="Emergency contact name"><Input value={v.emergencyContactName} onChange={set("emergencyContactName")} /></Field>
                <Field label="Emergency contact phone"><Input value={v.emergencyContactPhone} onChange={set("emergencyContactPhone")} /></Field>
                {editing ? (
                    <Field label="Status">
                        <Select value={v.status} onChange={set("status")} options={["active", "on_leave", "inactive"].map((s) => ({ value: s, label: label(s) }))} />
                    </Field>
                ) : (
                    <Field full>
                        <label className="checkbox">
                            <input type="checkbox" checked={v.linkExisting} onChange={set("linkExisting")} />
                            <span>If an account with this email already exists, attach the staff profile to it</span>
                        </label>
                    </Field>
                )}
            </div>
        </Modal>
    );
}

function LabsModal({ staff, onClose, onSaved }) {
    const toast = useToast();
    const rooms = useApi("/timetable/classrooms");
    const [sel, setSel] = useState(() => new Set(staff.labs.map((l) => l.id)));
    const [busy, setBusy] = useState(false);
    const toggle = (id) => {
        const n = new Set(sel);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        setSel(n);
    };
    const save = async () => {
        setBusy(true);
        try {
            await api.put(`/staff/${staff.id}/labs`, { classroomIds: [...sel] });
            toast.success("Labs updated");
            onSaved();
        } catch (e) {
            toast.apiError(e, "Could not save labs");
        } finally {
            setBusy(false);
        }
    };
    const labs = (rooms.data || []).filter((r) => r.type === "lab");
    return (
        <Modal open title={`Labs for ${staff.full_name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
            <Async state={rooms}>
                {() =>
                    labs.length ? (
                        <div className="stack">
                            {labs.map((r) => (
                                <label key={r.id} className="checkbox">
                                    <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
                                    <span>{r.name} {r.building && <span className="subtle">· {r.building}</span>}</span>
                                </label>
                            ))}
                        </div>
                    ) : (
                        <EmptyState icon="building" title="No lab classrooms defined" />
                    )
                }
            </Async>
        </Modal>
    );
}

export default function StaffPage() {
    const { can } = useAuth();
    const toast = useToast();
    const canManage = can("staff.manage");
    const [filters, setFilters] = useState({ search: "", staffType: "", status: "" });
    const [page, setPage] = useState(1);
    const list = useApi(`/staff${qs({ ...filters, page, pageSize: 25 })}`, { paged: true });
    const [editing, setEditing] = useState(null); // null | "new" | staff row
    const [labsFor, setLabsFor] = useState(null);
    const [accessFor, setAccessFor] = useState(null);
    const [deactivate, setDeactivate] = useState(null);
    const [creds, setCreds] = useState(null);
    const setF = (k) => (e) => {
        setFilters({ ...filters, [k]: e.target.value });
        setPage(1);
    };
    return (
        <div className="stack">
            <PageHeader
                title="Staff"
                subtitle="Accountants, librarians, lab staff, office and other non-teaching staff"
                actions={
                    <>
                        <Button icon="download" onClick={() => download(`/staff${qs({ ...filters, format: "csv" })}`, "staff.csv")}>Export CSV</Button>
                        {canManage && <Button variant="primary" icon="plus" onClick={() => setEditing("new")}>Add staff</Button>}
                    </>
                }
            />
            <Card flush>
                <div className="toolbar" style={{ padding: "12px 12px 0" }}>
                    <Input className="grow" placeholder="Search name, email, code…" value={filters.search} onChange={setF("search")} />
                    <Select value={filters.staffType} onChange={setF("staffType")} placeholder="All types" options={TYPES.map((t) => ({ value: t, label: label(t) }))} />
                    <Select value={filters.status} onChange={setF("status")} placeholder="All statuses" options={["active", "on_leave", "inactive"].map((s) => ({ value: s, label: label(s) }))} />
                </div>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="users" title="No staff members" />}
                                columns={[
                                    { key: "employee_code", label: "Code", render: (r) => <span className="mono">{r.employee_code}</span> },
                                    { key: "full_name", label: "Name", render: (r) => <>{r.full_name}<div className="subtle">{r.email}</div></> },
                                    { key: "staff_type", label: "Type", render: (r) => <Badge>{label(r.staff_type)}</Badge> },
                                    { key: "designation", label: "Designation", render: (r) => r.designation || "—" },
                                    { key: "department_code", label: "Dept", render: (r) => r.department_code || "—" },
                                    { key: "labs", label: "Labs", render: (r) => (r.labs.length ? r.labs.map((l) => l.name).join(", ") : "—") },
                                    { key: "joining_date", label: "Joined", render: (r) => fmtDate(r.joining_date) },
                                    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                    {
                                        key: "actions",
                                        label: "",
                                        render: (r) =>
                                            canManage && (
                                                <div className="row">
                                                    <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(r)} aria-label="Edit" />
                                                    {r.staff_type === "lab_staff" && <Button size="sm" variant="ghost" icon="building" onClick={() => setLabsFor(r)} aria-label="Assign labs" />}
                                                    {can("roles.manage") && <Button size="sm" icon="shield" onClick={() => setAccessFor({ id: r.user_id, full_name: r.full_name })}>Access</Button>}
                                                    {r.status !== "inactive" && <Button size="sm" variant="ghost" icon="trash" onClick={() => setDeactivate(r)} aria-label="Deactivate" />}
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
            {editing && (
                <StaffModal
                    staff={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={(c) => {
                        setEditing(null);
                        if (c) setCreds(c);
                        list.reload();
                    }}
                />
            )}
            <AccessModal user={accessFor} onClose={() => setAccessFor(null)} onSaved={() => {}} />
            {labsFor && (
                <LabsModal
                    staff={labsFor}
                    onClose={() => setLabsFor(null)}
                    onSaved={() => {
                        setLabsFor(null);
                        list.reload();
                    }}
                />
            )}
            <ConfirmDialog
                open={!!deactivate}
                title="Deactivate staff member"
                message={`Deactivate ${deactivate?.full_name}? Their login will be disabled; records are kept.`}
                confirmLabel="Deactivate"
                danger
                onClose={() => setDeactivate(null)}
                onConfirm={async () => {
                    try {
                        await api.del(`/staff/${deactivate.id}`);
                        toast.success("Staff member deactivated");
                        list.reload();
                    } catch (e) {
                        toast.apiError(e, "Could not deactivate");
                    }
                }}
            />
            <CredentialsNotice creds={creds} onClose={() => setCreds(null)} />
        </div>
    );
}
