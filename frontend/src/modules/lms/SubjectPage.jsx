import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, FileInput, Input, Modal, PageHeader, Select, Tabs, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime, fmtSize } from "../../utils/format";

const CATEGORIES = ["notes", "slides", "video", "reference", "recording", "other"];

function MaterialModal({ open, onClose, subjectId, sectionId, onSaved }) {
    const toast = useToast();
    const [f, setF] = useState({ title: "", description: "", category: "notes", externalUrl: "", allSections: false });
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            form.append("subjectId", subjectId);
            if (!f.allSections) form.append("sectionId", sectionId);
            form.append("title", f.title);
            if (f.description) form.append("description", f.description);
            form.append("category", f.category);
            if (f.externalUrl) form.append("externalUrl", f.externalUrl);
            if (file) form.append("file", file);
            await api.upload("/lms/materials", form);
            toast.success("Material shared", "Students have been notified.");
            onSaved();
            onClose();
            setF({ title: "", description: "", category: "notes", externalUrl: "", allSections: false });
            setFile(null);
        } catch (e) {
            toast.apiError(e, "Upload failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="Share material"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.title || (!file && !f.externalUrl)} onClick={save}>
                        Share
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Title">
                    <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
                </Field>
                <Field label="Description">
                    <Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
                </Field>
                <Field label="Category">
                    <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={CATEGORIES.map((c) => ({ value: c, label: c }))} />
                </Field>
                <Field label="File" hint="PDF, Office documents, images, MP4/WebM, ZIP — max 50 MB">
                    <FileInput onChange={setFile} />
                </Field>
                <Field label="Or a link (e.g. recorded lecture)">
                    <Input type="url" placeholder="https://…" value={f.externalUrl} onChange={(e) => setF({ ...f, externalUrl: e.target.value })} />
                </Field>
                <label className="checkbox">
                    <input type="checkbox" checked={f.allSections} onChange={(e) => setF({ ...f, allSections: e.target.checked })} />
                    <span>Share with all sections of this subject</span>
                </label>
            </div>
        </Modal>
    );
}

function AssignmentModal({ open, onClose, subjectId, sectionId }) {
    const toast = useToast();
    const navigate = useNavigate();
    const [f, setF] = useState({ title: "", description: "", dueAt: "", maxMarks: 10, allowLate: false });
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            form.append("subjectId", subjectId);
            form.append("sectionId", sectionId);
            form.append("title", f.title);
            form.append("description", f.description);
            form.append("dueAt", new Date(f.dueAt).toISOString());
            form.append("maxMarks", f.maxMarks);
            form.append("allowLate", String(f.allowLate));
            if (file) form.append("file", file);
            const a = await api.upload("/lms/assignments", form);
            toast.success("Assignment created", "Students have been notified.");
            navigate(`/lms/assignments/${a.id}`);
        } catch (e) {
            toast.apiError(e, "Could not create assignment");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="New assignment"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.title || !f.dueAt} onClick={save}>
                        Create
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Title">
                    <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
                </Field>
                <Field label="Instructions">
                    <Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={5} />
                </Field>
                <div className="form-grid">
                    <Field label="Due">
                        <Input type="datetime-local" value={f.dueAt} onChange={(e) => setF({ ...f, dueAt: e.target.value })} />
                    </Field>
                    <Field label="Maximum marks">
                        <Input type="number" min={1} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: e.target.value })} />
                    </Field>
                </div>
                <Field label="Attachment (optional)">
                    <FileInput onChange={setFile} />
                </Field>
                <label className="checkbox">
                    <input type="checkbox" checked={f.allowLate} onChange={(e) => setF({ ...f, allowLate: e.target.checked })} />
                    <span>Accept late submissions (marked as late)</span>
                </label>
            </div>
        </Modal>
    );
}

export default function SubjectPage() {
    const { subjectId, sectionId } = useParams();
    const { can, user } = useAuth();
    const toast = useToast();
    const [tab, setTab] = useState("materials");
    const [search, setSearch] = useState("");
    const [matOpen, setMatOpen] = useState(false);
    const [asgOpen, setAsgOpen] = useState(false);
    const [deleting, setDeleting] = useState(null);
    const subjects = useApi("/lms/subjects");
    const materials = useApi(`/lms/materials${qs({ subjectId, sectionId, search })}`);
    const assignments = useApi(`/lms/assignments${qs({ subjectId, sectionId })}`);
    const info = subjects.data?.find((s) => String(s.subject_id) === subjectId && String(s.section_id) === sectionId);
    const teach = can("lms.manage") && !!user.faculty;

    return (
        <>
            <PageHeader
                back={<Link to="/lms" className="subtle">← Learning</Link>}
                title={info ? `${info.subject_code} · ${info.subject_name}` : "Subject"}
                subtitle={info ? `${info.section_label} · ${info.faculty_name}` : ""}
                actions={
                    teach && (
                        <>
                            <Button icon="upload" onClick={() => setMatOpen(true)}>
                                Share material
                            </Button>
                            <Button variant="primary" icon="plus" onClick={() => setAsgOpen(true)}>
                                New assignment
                            </Button>
                        </>
                    )
                }
            />
            <Tabs value={tab} onChange={setTab} tabs={[{ value: "materials", label: "Materials" }, { value: "assignments", label: "Assignments" }]} />
            {tab === "materials" && (
                <>
                    <div className="toolbar">
                        <Input className="grow" placeholder="Search materials…" value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>
                    <Card flush>
                        <Async state={materials}>
                            {(rows) => (
                                <DataTable
                                    rows={rows}
                                    empty={<EmptyState icon="file" title="No materials yet" />}
                                    columns={[
                                        {
                                            key: "title",
                                            label: "Title",
                                            render: (m) => (
                                                <div>
                                                    <strong>{m.title}</strong>
                                                    {m.description && <div className="subtle">{m.description}</div>}
                                                </div>
                                            ),
                                        },
                                        { key: "category", label: "Type", render: (m) => <Badge>{m.category}</Badge> },
                                        { key: "created_at", label: "Shared", render: (m) => <span className="subtle">{fmtDate(m.created_at)} · {m.uploaded_by_name}</span> },
                                        {
                                            key: "open",
                                            label: "",
                                            className: "right",
                                            render: (m) => (
                                                <div className="row" style={{ justifyContent: "flex-end" }}>
                                                    {m.has_file && (
                                                        <Button size="sm" icon="download" onClick={() => download(`/lms/materials/${m.id}/download`, m.file_name).catch((e) => toast.apiError(e))}>
                                                            {fmtSize(m.size_bytes)}
                                                        </Button>
                                                    )}
                                                    {m.external_url && (
                                                        <a className="btn btn-sm" href={m.external_url} target="_blank" rel="noopener noreferrer">
                                                            <Icon name="link" /> Open
                                                        </a>
                                                    )}
                                                    {teach && m.uploaded_by === user.id && <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => setDeleting(m)} />}
                                                </div>
                                            ),
                                        },
                                    ]}
                                />
                            )}
                        </Async>
                    </Card>
                </>
            )}
            {tab === "assignments" && (
                <Card flush>
                    <Async state={assignments}>
                        {(rows) => (
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="edit" title="No assignments yet" />}
                                columns={[
                                    { key: "title", label: "Assignment", render: (a) => <Link to={`/lms/assignments/${a.id}`}><strong>{a.title}</strong></Link> },
                                    { key: "due_at", label: "Due", render: (a) => fmtDateTime(a.extended_until || a.due_at) },
                                    { key: "max_marks", label: "Marks", render: (a) => (a.my_marks != null ? `${a.my_marks} / ${a.max_marks}` : a.max_marks) },
                                    teach
                                        ? { key: "subs", label: "Submitted", render: (a) => `${a.submission_count} / ${a.student_count}` }
                                        : {
                                              key: "mine",
                                              label: "Status",
                                              render: (a) =>
                                                  a.my_submitted_at ? (
                                                      <Badge tone={a.my_is_late ? "warning" : "success"}>{a.my_marks != null ? "Graded" : a.my_is_late ? "Submitted late" : "Submitted"}</Badge>
                                                  ) : new Date(a.extended_until || a.due_at) < new Date() ? (
                                                      <Badge tone="danger">Missed</Badge>
                                                  ) : (
                                                      <Badge tone="warning">Pending</Badge>
                                                  ),
                                          },
                                ]}
                            />
                        )}
                    </Async>
                </Card>
            )}
            <MaterialModal open={matOpen} onClose={() => setMatOpen(false)} subjectId={subjectId} sectionId={sectionId} onSaved={materials.reload} />
            <AssignmentModal open={asgOpen} onClose={() => setAsgOpen(false)} subjectId={subjectId} sectionId={sectionId} />
            <ConfirmDialog
                open={!!deleting}
                danger
                title="Delete material?"
                message={`"${deleting?.title}" will no longer be visible to students.`}
                confirmLabel="Delete"
                onClose={() => setDeleting(null)}
                onConfirm={async () => {
                    await api.del(`/lms/materials/${deleting.id}`).catch((e) => toast.apiError(e));
                    materials.reload();
                }}
            />
        </>
    );
}
