import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import CredentialsNotice from "../../components/CredentialsNotice";
import { Async, Badge, Button, Card, DataTable, EmptyState, FileInput, Input, Modal, PageHeader, Pagination, Select, StatusBadge } from "../../components/ui";
import StudentForm from "./StudentForm";
import { emptyStudent, formToPayload } from "./studentFormUtils";

function ImportModal({ open, onClose, onDone }) {
    const toast = useToast();
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const run = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            form.append("file", file);
            const r = await api.upload("/students/import", form);
            setResult(r);
            onDone();
        } catch (e) {
            toast.apiError(e, "Import failed");
        } finally {
            setBusy(false);
        }
    };
    const template = () => {
        const csv = "full_name,email,admission_no,course_code,semester,section,phone,gender,date_of_birth,guardian_name,guardian_phone,guardian_email\r\nAsha Verma,asha@example.com,ADM20260101,BTCSE,3,A,9876543210,female,2006-04-12,R. Verma,9876500000,\r\n";
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
        a.download = "students-template.csv";
        a.click();
    };
    const close = () => {
        setResult(null);
        setFile(null);
        onClose();
    };
    const exportCreds = () => {
        const csv = ["email,student_id,temporary_password", ...result.credentials.map((c) => `${c.email},${c.studentCode},${c.temporaryPassword}`)].join("\r\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
        a.download = "student-credentials.csv";
        a.click();
    };
    return (
        <Modal
            open={open}
            title="Import students from CSV"
            onClose={close}
            wide
            footer={
                result ? (
                    <Button variant="primary" onClick={close}>
                        Done
                    </Button>
                ) : (
                    <>
                        <Button onClick={close}>Cancel</Button>
                        <Button variant="primary" icon="upload" disabled={!file} loading={busy} onClick={run}>
                            Import
                        </Button>
                    </>
                )
            }
        >
            {!result ? (
                <div className="stack">
                    <p>
                        Upload a CSV with one student per row. <strong>course_code</strong> must match an existing course; <strong>semester</strong> + <strong>section</strong> refer to a section in the current academic year. Student IDs are generated automatically.
                    </p>
                    <Button icon="download" onClick={template}>
                        Download template
                    </Button>
                    <FileInput accept=".csv" onChange={setFile} />
                </div>
            ) : (
                <div className="stack">
                    <div className={`alert ${result.errors.length ? "warning" : "success"}`}>
                        {result.created} student(s) created, {result.errors.length} row(s) failed.
                    </div>
                    {result.credentials.length > 0 && (
                        <div>
                            <Button icon="download" onClick={exportCreds}>
                                Download login credentials (CSV)
                            </Button>
                            <p className="subtle mt-1">Temporary passwords are shown only now. Store this file securely.</p>
                        </div>
                    )}
                    {result.errors.length > 0 && (
                        <DataTable
                            rowKey="row"
                            rows={result.errors}
                            columns={[
                                { key: "row", label: "Row" },
                                { key: "email", label: "Email" },
                                { key: "message", label: "Problem" },
                            ]}
                        />
                    )}
                </div>
            )}
        </Modal>
    );
}

export default function StudentsPage() {
    const { can } = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const [filters, setFilters] = useState({ search: "", departmentId: "", sectionId: "", status: "active" });
    const [page, setPage] = useState(1);
    const query = qs({ ...filters, page, pageSize: 25 });
    const list = useApi(`/students${query}`, { paged: true });
    const depts = useApi("/academics/departments");
    const sections = useApi(`/academics/sections${qs({ departmentId: filters.departmentId })}`);
    const [creating, setCreating] = useState(false);
    const [form, setForm] = useState(emptyStudent);
    const [busy, setBusy] = useState(false);
    const [creds, setCreds] = useState(null);
    const [importing, setImporting] = useState(false);
    const manage = can("students.manage");

    const setFilter = (k) => (e) => {
        setFilters({ ...filters, [k]: e.target.value, ...(k === "departmentId" ? { sectionId: "" } : {}) });
        setPage(1);
    };

    const create = async () => {
        setBusy(true);
        try {
            const r = await api.post("/students", formToPayload(form));
            setCreating(false);
            setForm(emptyStudent);
            setCreds({ email: form.email, code: r.student.student_code, temporaryPassword: r.temporaryPassword });
            list.reload();
        } catch (e) {
            toast.apiError(e, "Could not create student");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PageHeader
                title="Students"
                subtitle="Student records, class allocation and parent links"
                actions={
                    <>
                        <Button icon="download" onClick={() => download(`/students${qs({ ...filters, format: "csv" })}`, "students.csv").catch((e) => toast.apiError(e))}>
                            Export
                        </Button>
                        {manage && (
                            <>
                                <Button icon="upload" onClick={() => setImporting(true)}>
                                    Import CSV
                                </Button>
                                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                                    Add student
                                </Button>
                            </>
                        )}
                    </>
                }
            />
            <div className="toolbar">
                <Input className="grow" placeholder="Search name, ID, admission no, email…" value={filters.search} onChange={setFilter("search")} />
                <Select value={filters.departmentId} placeholder="All departments" onChange={setFilter("departmentId")} options={(depts.data || []).map((d) => ({ value: d.id, label: d.code }))} />
                <Select value={filters.sectionId} placeholder="All sections" onChange={setFilter("sectionId")} options={(sections.data || []).map((s) => ({ value: s.id, label: s.label }))} />
                <Select value={filters.status} placeholder="Any status" onChange={setFilter("status")} options={["active", "inactive", "suspended", "graduated", "dropped"].map((s) => ({ value: s, label: s }))} />
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={(r) => navigate(`/students/${r.id}`)}
                                empty={<EmptyState icon="students" title="No students match these filters" />}
                                columns={[
                                    { key: "student_code", label: "Student ID", render: (r) => <span className="mono">{r.student_code}</span> },
                                    { key: "full_name", label: "Name", render: (r) => <><strong>{r.full_name}</strong><div className="subtle">{r.email}</div></> },
                                    { key: "department_code", label: "Dept" },
                                    { key: "section_label", label: "Section" },
                                    { key: "face_registered", label: "Face", render: (r) => (r.face_registered ? <Badge tone="success">registered</Badge> : <Badge>—</Badge>) },
                                    { key: "status", label: "Status", render: (r) => <StatusBadge status={r.status} /> },
                                ]}
                            />
                            <Pagination meta={list.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <Modal
                open={creating}
                wide
                title="Add student"
                onClose={() => setCreating(false)}
                footer={
                    <>
                        <Button onClick={() => setCreating(false)}>Cancel</Button>
                        <Button variant="primary" loading={busy} disabled={!form.fullName || !form.email || !form.admissionNo || !form.courseId} onClick={create}>
                            Create student
                        </Button>
                    </>
                }
            >
                <StudentForm value={form} onChange={setForm} />
                <p className="subtle mt-2">A login account is created with a temporary password; the student ID is generated automatically.</p>
            </Modal>
            <ImportModal open={importing} onClose={() => setImporting(false)} onDone={list.reload} />
            <CredentialsNotice creds={creds} onClose={() => setCreds(null)} />
        </>
    );
}
