// Student document storage: students upload, office staff verify or reject.
import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import { Async, Button, Card, DataTable, EmptyState, Field, FileInput, Input, Modal, Pagination, Select, Textarea } from "../../components/ui";
import { fmtDate, fmtSize } from "../../utils/format";
import { DocStatus } from "./DocBadges";
import { DOC_STATUS, DOC_TYPES, docTypeLabel } from "./docsConstants";

function UploadModal({ open, onClose, onDone }) {
    const toast = useToast();
    const [docType, setDocType] = useState("marksheet");
    const [title, setTitle] = useState("");
    const [file, setFile] = useState(null);
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            const form = new FormData();
            form.append("docType", docType);
            form.append("title", title);
            form.append("file", file);
            await api.upload("/documents/student-docs", form);
            toast.success("Document uploaded", "The office will verify it.");
            setTitle("");
            setFile(null);
            onDone();
        } catch (e) {
            toast.apiError(e, "Upload failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            title="Upload a document"
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="upload" loading={busy} disabled={!file || !title.trim()} onClick={run}>
                        Upload
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Type">
                    <Select value={docType} onChange={(e) => setDocType(e.target.value)} options={DOC_TYPES} />
                </Field>
                <Field label="Title" hint="e.g. Class XII marksheet, Aadhaar card">
                    <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
                </Field>
                <Field label="File" hint="PDF, PNG or JPG">
                    <FileInput accept=".pdf,.png,.jpg,.jpeg" onChange={setFile} />
                </Field>
            </div>
        </Modal>
    );
}

function VerifyModal({ doc, onClose, onDone }) {
    const toast = useToast();
    const [remarks, setRemarks] = useState("");
    const [busy, setBusy] = useState(false);
    const run = async (status) => {
        setBusy(true);
        try {
            await api.patch(`/documents/student-docs/${doc.id}/verify`, { status, remarks: remarks.trim() || undefined });
            toast.success(`Document ${status}`);
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`Verify: ${doc.title}`}
            onClose={onClose}
            footer={
                <>
                    <Button variant="danger" loading={busy} disabled={remarks.trim().length < 3} onClick={() => run("rejected")}>
                        Reject
                    </Button>
                    <Button variant="primary" loading={busy} onClick={() => run("verified")}>
                        Mark verified
                    </Button>
                </>
            }
        >
            <div className="stack">
                <p>
                    {doc.student_name} ({doc.student_code}) · {docTypeLabel(doc.doc_type)}
                </p>
                <Button icon="download" onClick={() => download(`/documents/student-docs/${doc.id}/download`, doc.file_name)}>
                    Open file
                </Button>
                <Field label="Remarks (required to reject)">
                    <Textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                </Field>
            </div>
        </Modal>
    );
}

export default function StudentDocsTab() {
    const { user, can } = useAuth();
    const toast = useToast();
    const isOffice = can("documents.process", "documents.manage");
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState(isOffice ? "pending" : "");
    const [search, setSearch] = useState("");
    const [uploading, setUploading] = useState(false);
    const [verifying, setVerifying] = useState(null);
    const list = useApi(`/documents/student-docs${qs({ status, search, page })}`, { paged: true });
    const remove = async (d) => {
        if (!window.confirm(`Remove "${d.title}"?`)) return;
        try {
            await api.del(`/documents/student-docs/${d.id}`);
            list.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Card
            title={user.student ? "My documents" : "Student documents"}
            flush
            actions={
                <>
                    {!user.student && <Input placeholder="Search student…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} style={{ width: 200 }} />}
                    <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="Any status" options={Object.entries(DOC_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
                    {user.student && (
                        <Button variant="primary" icon="upload" onClick={() => setUploading(true)}>
                            Upload
                        </Button>
                    )}
                </>
            }
        >
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            columns={[
                                !user.student && { key: "student_name", label: "Student", render: (d) => <>{d.student_name} <span className="subtle">{d.student_code}</span></> },
                                { key: "title", label: "Document", render: (d) => <><strong>{d.title}</strong><div className="subtle">{docTypeLabel(d.doc_type)} · {fmtSize(d.size_bytes)}</div></> },
                                { key: "created_at", label: "Uploaded", render: (d) => fmtDate(d.created_at) },
                                { key: "status", label: "Status", render: (d) => <><DocStatus status={d.status} />{d.remarks && <div className="subtle">{d.remarks}</div>}</> },
                                {
                                    key: "actions",
                                    label: "",
                                    className: "right",
                                    render: (d) => (
                                        <div className="row" style={{ justifyContent: "flex-end" }}>
                                            <Button size="sm" icon="download" onClick={() => download(`/documents/student-docs/${d.id}/download`, d.file_name)} aria-label="Download" />
                                            {isOffice && (
                                                <Button size="sm" onClick={() => setVerifying(d)}>
                                                    {d.status === "pending" ? "Verify" : "Review"}
                                                </Button>
                                            )}
                                            {user.student && d.status !== "verified" && <Button size="sm" variant="ghost" icon="trash" onClick={() => remove(d)} aria-label="Remove" />}
                                        </div>
                                    ),
                                },
                            ].filter(Boolean)}
                            empty={<EmptyState icon="file" title="No documents">{user.student ? "Upload marksheets, ID proof and other documents for the office to verify." : "Nothing matches these filters."}</EmptyState>}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
            <UploadModal
                open={uploading}
                onClose={() => setUploading(false)}
                onDone={() => {
                    setUploading(false);
                    list.reload();
                }}
            />
            {verifying && (
                <VerifyModal
                    doc={verifying}
                    onClose={() => setVerifying(null)}
                    onDone={() => {
                        setVerifying(null);
                        list.reload();
                    }}
                />
            )}
        </Card>
    );
}
