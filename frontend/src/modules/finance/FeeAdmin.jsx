// Accounts workspace tabs: invoices, pending verification, structures, generation, reports.
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, Pagination, Select, StatCard, Tabs, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { fmtMoney, paiseToInput, toPaise } from "./money";
import FeeStatus from "./FeeStatus";

const STATUS_OPTIONS = ["outstanding", "unpaid", "partial", "overdue", "paid", "cancelled"].map((s) => ({ value: s, label: s }));
const MODE_OPTIONS = ["cash", "upi", "bank_transfer", "cheque", "card", "wallet"].map((m) => ({ value: m, label: m.replace("_", " ") }));

function useLookups() {
    return useApi("/finance/lookups");
}

/* ---------------- Invoices ---------------- */

export function InvoicesTab() {
    const { can } = useAuth();
    const navigate = useNavigate();
    const lk = useLookups();
    const [f, setF] = useState({ status: "", departmentId: "", sectionId: "", search: "", page: 1 });
    const list = useApi(`/finance/invoices${qs({ ...f, pageSize: 25 })}`, { paged: true });
    const [adhoc, setAdhoc] = useState(false);
    const set = (patch) => setF({ ...f, page: 1, ...patch });

    return (
        <>
            <div className="toolbar">
                <Input placeholder="Search name, ID or invoice no." value={f.search} onChange={(e) => set({ search: e.target.value })} />
                <Select value={f.status} placeholder="All statuses" onChange={(e) => set({ status: e.target.value })} options={STATUS_OPTIONS} />
                <Select value={f.departmentId} placeholder="All departments" onChange={(e) => set({ departmentId: e.target.value })} options={(lk.data?.departments || []).map((d) => ({ value: d.id, label: d.code }))} />
                <Select value={f.sectionId} placeholder="All sections" onChange={(e) => set({ sectionId: e.target.value })} options={(lk.data?.sections || []).map((s) => ({ value: s.id, label: s.label }))} />
                {can("finance.manage") && (
                    <Button icon="plus" onClick={() => setAdhoc(true)}>
                        One-off invoice
                    </Button>
                )}
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={(i) => navigate(`/fees/invoices/${i.id}`)}
                                empty={<EmptyState icon="receipt" title="No invoices match" />}
                                columns={[
                                    { key: "invoice_no", label: "Invoice", render: (i) => <span className="mono">{i.invoice_no}</span> },
                                    { key: "student_name", label: "Student", render: (i) => <><div>{i.student_name}</div><div className="subtle mono">{i.student_code} · {i.section_label || i.department_code}</div></> },
                                    { key: "title", label: "Title" },
                                    { key: "due_date", label: "Due", render: (i) => fmtDate(i.due_date) },
                                    { key: "total_due_paise", label: "Total", className: "right", render: (i) => fmtMoney(i.total_due_paise) },
                                    { key: "paid_paise", label: "Paid", className: "right", render: (i) => fmtMoney(i.paid_paise) },
                                    { key: "balance_paise", label: "Balance", className: "right", render: (i) => <strong>{fmtMoney(i.balance_paise)}</strong> },
                                    { key: "status", label: "Status", render: (i) => <><FeeStatus status={i.status} />{Number(i.pending_paise) > 0 && <Badge tone="info">pending {fmtMoney(i.pending_paise)}</Badge>}</> },
                                ]}
                            />
                            <Pagination meta={list.meta} onPage={(p) => setF({ ...f, page: p })} />
                        </>
                    )}
                </Async>
            </Card>
            {adhoc && <AdhocInvoiceModal heads={lk.data?.feeHeads || []} onClose={() => setAdhoc(false)} onDone={(inv) => navigate(`/fees/invoices/${inv.id}`)} />}
        </>
    );
}

function StudentPicker({ value, onChange }) {
    const [q, setQ] = useState("");
    const found = useApi(q.trim().length >= 2 ? `/finance/students${qs({ q: q.trim() })}` : null);
    if (value) {
        return (
            <div className="row">
                <strong>{value.full_name}</strong> <span className="mono subtle">{value.student_code}</span>
                <Button size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button>
            </div>
        );
    }
    return (
        <div className="stack">
            <Input placeholder="Type a name, student ID or email" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            {(found.data || []).map((s) => (
                <button key={s.id} type="button" className="btn btn-ghost" style={{ justifyContent: "flex-start" }} onClick={() => onChange(s)}>
                    {s.full_name} <span className="mono subtle">{s.student_code}</span> <span className="subtle">{s.section_label}</span>
                </button>
            ))}
        </div>
    );
}

function AdhocInvoiceModal({ heads, onClose, onDone }) {
    const toast = useToast();
    const [student, setStudent] = useState(null);
    const [f, setF] = useState({ title: "", dueDate: "", feeHeadId: "", description: "", amount: "" });
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        const amountPaise = toPaise(f.amount);
        if (!student || !f.title || !f.dueDate || !amountPaise) return toast.error("Fill in student, title, due date and a valid amount");
        setBusy(true);
        try {
            const inv = await api.post("/finance/invoices", {
                studentId: student.id, title: f.title, dueDate: f.dueDate,
                items: [{ feeHeadId: f.feeHeadId ? Number(f.feeHeadId) : undefined, description: f.description || undefined, amountPaise }],
            });
            toast.success("Invoice created", inv.invoice_no);
            onDone(inv);
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title="One-off invoice" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Create invoice</Button></>}>
            <div className="form-grid">
                <Field label="Student" full><StudentPicker value={student} onChange={setStudent} /></Field>
                <Field label="Title" full><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Library fine, ID card replacement" /></Field>
                <Field label="Fee head"><Select value={f.feeHeadId} placeholder="—" onChange={(e) => setF({ ...f, feeHeadId: e.target.value })} options={heads.filter((h) => h.is_active).map((h) => ({ value: h.id, label: h.name }))} /></Field>
                <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
                <Field label="Amount (₹)"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" /></Field>
                <Field label="Due date"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
            </div>
        </Modal>
    );
}

/* ---------------- Pending verification ---------------- */

export function PendingTab() {
    const toast = useToast();
    const [pageNo, setPageNo] = useState(1);
    const list = useApi(`/finance/payments${qs({ status: "pending", page: pageNo })}`, { paged: true });
    const [rejecting, setRejecting] = useState(null);
    const [reason, setReason] = useState("");
    const [busyId, setBusyId] = useState(null);

    const verify = async (p) => {
        setBusyId(p.id);
        try {
            const r = await api.post(`/finance/payments/${p.id}/verify`);
            toast.success("Payment verified", `Receipt ${r.receipt.receipt_no}`);
            list.reload();
        } catch (e) {
            toast.apiError(e, "Could not verify");
        } finally {
            setBusyId(null);
        }
    };
    const reject = async () => {
        try {
            await api.post(`/finance/payments/${rejecting.id}/reject`, { reason });
            toast.success("Payment rejected");
            setRejecting(null);
            setReason("");
            list.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <Card title="Student-submitted payments awaiting verification" flush>
            <p className="muted" style={{ padding: "0 16px" }}>
                Check each reference against the bank / UPI statement. Only verified payments count towards an invoice.
            </p>
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            empty={<EmptyState icon="check" title="Nothing waiting for verification" />}
                            columns={[
                                { key: "created_at", label: "Submitted", render: (p) => fmtDateTime(p.created_at) },
                                { key: "student_name", label: "Student", render: (p) => <><div>{p.student_name}</div><div className="subtle mono">{p.student_code}</div></> },
                                { key: "invoice_no", label: "Invoice", render: (p) => <Link to={`/fees/invoices/${p.invoice_id}`} className="mono">{p.invoice_no}</Link> },
                                { key: "mode", label: "Mode", render: (p) => <Badge>{p.mode.replace("_", " ")}</Badge> },
                                { key: "reference", label: "Reference", render: (p) => <span className="mono">{p.reference}</span> },
                                { key: "paid_on", label: "Paid on", render: (p) => fmtDate(p.paid_on) },
                                { key: "amount_paise", label: "Amount", className: "right", render: (p) => <strong>{fmtMoney(p.amount_paise)}</strong> },
                                {
                                    key: "act",
                                    label: "",
                                    render: (p) => (
                                        <div className="row">
                                            <Button size="sm" variant="primary" icon="check" loading={busyId === p.id} onClick={() => verify(p)}>Verify</Button>
                                            <Button size="sm" variant="danger" onClick={() => setRejecting(p)}>Reject</Button>
                                        </div>
                                    ),
                                },
                            ]}
                        />
                        <Pagination meta={list.meta} onPage={setPageNo} />
                    </>
                )}
            </Async>
            <Modal open={!!rejecting} title="Reject payment reference" onClose={() => setRejecting(null)} footer={<><Button onClick={() => setRejecting(null)}>Cancel</Button><Button variant="danger" disabled={reason.trim().length < 3} onClick={reject}>Reject</Button></>}>
                <Field label="Reason (shown to the student)" full>
                    <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Reference not found in the bank statement" />
                </Field>
            </Modal>
        </Card>
    );
}

/* ---------------- Structures ---------------- */

const emptyStructure = { id: null, name: "", courseId: "", academicYearId: "", semester: "", lateFee: "0", lateCap: "", isActive: true, items: [{ feeHeadId: "", amount: "" }] };

export function StructuresTab() {
    const lk = useLookups();
    const list = useApi("/finance/structures");
    const [edit, setEdit] = useState(null);
    const [heads, setHeads] = useState(false);

    const open = (s) =>
        setEdit(
            s
                ? {
                      id: s.id, name: s.name, courseId: String(s.course_id), academicYearId: String(s.academic_year_id), semester: String(s.semester),
                      lateFee: paiseToInput(s.late_fee_per_day_paise), lateCap: s.late_fee_cap_paise == null ? "" : paiseToInput(s.late_fee_cap_paise), isActive: s.is_active,
                      items: s.items.map((i) => ({ feeHeadId: String(i.feeHeadId), amount: paiseToInput(i.amountPaise) })),
                  }
                : { ...emptyStructure, academicYearId: String(lk.data?.academicYears.find((y) => y.is_current)?.id || "") }
        );

    return (
        <>
            <div className="toolbar">
                <Button variant="primary" icon="plus" onClick={() => open(null)} disabled={!lk.data}>New structure</Button>
                <Button icon="layers" onClick={() => setHeads(true)}>Fee heads</Button>
            </div>
            <Async state={list} empty={<Card><EmptyState icon="receipt" title="No fee structures yet" /></Card>}>
                {(rows) => (
                    <div className="grid grid-2">
                        {rows.map((s) => (
                            <Card key={s.id} title={`${s.course_code} · Sem ${s.semester} · ${s.academic_year_name}`} actions={<><Badge tone={s.is_active ? "success" : ""}>{s.is_active ? "active" : "inactive"}</Badge><Button size="sm" icon="edit" onClick={() => open(s)}>Edit</Button></>}>
                                <div className="stack">
                                    <strong>{s.name}</strong>
                                    <table className="table">
                                        <tbody>
                                            {s.items.map((i) => (
                                                <tr key={i.id}><td>{i.name} <span className="subtle">({i.category})</span></td><td className="right">{fmtMoney(i.amountPaise)}</td></tr>
                                            ))}
                                            <tr><td><strong>Total</strong></td><td className="right"><strong>{fmtMoney(s.total_paise)}</strong></td></tr>
                                        </tbody>
                                    </table>
                                    <div className="subtle">
                                        Late fee {fmtMoney(s.late_fee_per_day_paise)}/day{s.late_fee_cap_paise != null ? ` (max ${fmtMoney(s.late_fee_cap_paise)})` : ""} · {s.invoice_count} invoice(s) generated
                                    </div>
                                </div>
                            </Card>
                        ))}
                    </div>
                )}
            </Async>
            {edit && lk.data && <StructureModal init={edit} lookups={lk.data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); }} />}
            {heads && <HeadsModal onClose={() => { setHeads(false); lk.reload(); }} />}
        </>
    );
}

function StructureModal({ init, lookups, onClose, onSaved }) {
    const toast = useToast();
    const [f, setF] = useState(init);
    const [busy, setBusy] = useState(false);
    const setItem = (idx, patch) => setF({ ...f, items: f.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) });
    const total = f.items.reduce((a, it) => a + (toPaise(it.amount) || 0), 0);

    const save = async () => {
        const items = f.items.filter((it) => it.feeHeadId || it.amount).map((it) => ({ feeHeadId: Number(it.feeHeadId), amountPaise: toPaise(it.amount) }));
        if (items.some((it) => !it.feeHeadId || !it.amountPaise)) return toast.error("Each line needs a fee head and a valid amount");
        const lateFeePerDayPaise = toPaise(f.lateFee || "0");
        const lateFeeCapPaise = f.lateCap === "" ? null : toPaise(f.lateCap);
        if (lateFeePerDayPaise == null || (f.lateCap !== "" && lateFeeCapPaise == null)) return toast.error("Enter valid late fee amounts");
        const body = { name: f.name, courseId: Number(f.courseId), academicYearId: Number(f.academicYearId), semester: Number(f.semester), lateFeePerDayPaise, lateFeeCapPaise, isActive: f.isActive, items };
        setBusy(true);
        try {
            if (f.id) await api.put(`/finance/structures/${f.id}`, body);
            else await api.post("/finance/structures", body);
            toast.success("Fee structure saved");
            onSaved();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };

    const course = lookups.courses.find((c) => String(c.id) === f.courseId);
    return (
        <Modal open wide title={f.id ? "Edit fee structure" : "New fee structure"} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
            {f.id && <div className="alert info mb-2"><Icon name="alert" size={18} /> Changes apply to invoices generated from now on. Existing invoices keep their line items.</div>}
            <div className="form-grid">
                <Field label="Name" full><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Semester 3 Fees" /></Field>
                <Field label="Course"><Select value={f.courseId} placeholder="Select…" onChange={(e) => setF({ ...f, courseId: e.target.value })} options={lookups.courses.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} /></Field>
                <Field label="Academic year"><Select value={f.academicYearId} placeholder="Select…" onChange={(e) => setF({ ...f, academicYearId: e.target.value })} options={lookups.academicYears.map((y) => ({ value: y.id, label: y.name }))} /></Field>
                <Field label="Semester"><Select value={f.semester} placeholder="Select…" onChange={(e) => setF({ ...f, semester: e.target.value })} options={Array.from({ length: course?.duration_semesters || 8 }, (_, i) => ({ value: i + 1, label: `Semester ${i + 1}` }))} /></Field>
                <Field label="Status"><Select value={f.isActive ? "1" : "0"} onChange={(e) => setF({ ...f, isActive: e.target.value === "1" })} options={[{ value: "1", label: "Active" }, { value: "0", label: "Inactive" }]} /></Field>
                <Field label="Late fee per day (₹)" hint="Charged per day after the due date"><Input inputMode="decimal" value={f.lateFee} onChange={(e) => setF({ ...f, lateFee: e.target.value })} /></Field>
                <Field label="Late fee cap (₹)" hint="Leave empty for no cap"><Input inputMode="decimal" value={f.lateCap} onChange={(e) => setF({ ...f, lateCap: e.target.value })} /></Field>
            </div>
            <h3 className="mt-2">Line items</h3>
            <div className="stack">
                {f.items.map((it, idx) => (
                    <div key={idx} className="row">
                        <div style={{ flex: 2, minWidth: 180 }}>
                            <Select value={it.feeHeadId} placeholder="Fee head…" onChange={(e) => setItem(idx, { feeHeadId: e.target.value })} options={lookups.feeHeads.filter((h) => h.is_active).map((h) => ({ value: h.id, label: `${h.name} (${h.category})` }))} />
                        </div>
                        <div style={{ flex: 1, minWidth: 120 }}>
                            <Input inputMode="decimal" placeholder="Amount ₹" value={it.amount} onChange={(e) => setItem(idx, { amount: e.target.value })} />
                        </div>
                        <Button variant="ghost" icon="trash" aria-label="Remove line" disabled={f.items.length === 1} onClick={() => setF({ ...f, items: f.items.filter((_, i) => i !== idx) })} />
                    </div>
                ))}
                <div className="row between">
                    <Button size="sm" icon="plus" onClick={() => setF({ ...f, items: [...f.items, { feeHeadId: "", amount: "" }] })}>Add line</Button>
                    <strong>Total {fmtMoney(total)}</strong>
                </div>
            </div>
        </Modal>
    );
}

function HeadsModal({ onClose }) {
    const toast = useToast();
    const heads = useApi("/finance/heads");
    const [f, setF] = useState({ code: "", name: "", category: "misc" });
    const add = async () => {
        try {
            await api.post("/finance/heads", f);
            setF({ code: "", name: "", category: "misc" });
            heads.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const toggle = async (h) => {
        try {
            await api.patch(`/finance/heads/${h.id}`, { isActive: !h.is_active });
            heads.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Modal open wide title="Fee heads" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
            <div className="toolbar">
                <Input placeholder="Code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} style={{ maxWidth: 120 }} />
                <Input placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
                <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={["tuition", "exam", "library", "lab", "transport", "hostel", "misc"].map((c) => ({ value: c, label: c }))} />
                <Button icon="plus" disabled={!f.code || !f.name} onClick={add}>Add</Button>
            </div>
            <Async state={heads}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        columns={[
                            { key: "code", label: "Code", render: (h) => <span className="mono">{h.code}</span> },
                            { key: "name", label: "Name" },
                            { key: "category", label: "Category", render: (h) => <Badge>{h.category}</Badge> },
                            { key: "is_active", label: "", render: (h) => <Button size="sm" onClick={() => toggle(h)}>{h.is_active ? "Deactivate" : "Activate"}</Button> },
                        ]}
                    />
                )}
            </Async>
        </Modal>
    );
}

/* ---------------- Generate ---------------- */

export function GenerateTab() {
    const toast = useToast();
    const lk = useLookups();
    const structures = useApi("/finance/structures");
    const [f, setF] = useState({ structureId: "", sectionId: "", dueDate: "", title: "" });
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const st = (structures.data || []).find((s) => String(s.id) === f.structureId);
    const sections = (lk.data?.sections || []).filter((s) => st && s.course_id === st.course_id && s.academic_year_id === st.academic_year_id && s.semester === st.semester);

    const run = async () => {
        setBusy(true);
        try {
            const r = await api.post("/finance/invoices/generate", {
                structureId: Number(f.structureId), sectionId: f.sectionId ? Number(f.sectionId) : undefined, dueDate: f.dueDate, title: f.title || undefined,
            });
            setResult(r);
            toast.success("Invoices generated", `${r.createdCount} created, ${r.skippedExisting} already existed`);
            structures.reload();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card title="Generate invoices from a fee structure">
            <div className="form-grid">
                <Field label="Fee structure" full>
                    <Select value={f.structureId} placeholder="Select…" onChange={(e) => setF({ ...f, structureId: e.target.value, sectionId: "" })} options={(structures.data || []).filter((s) => s.is_active).map((s) => ({ value: s.id, label: `${s.course_code} · Sem ${s.semester} · ${s.academic_year_name} — ${s.name} (${fmtMoney(s.total_paise)})` }))} />
                </Field>
                <Field label="Section" hint="Leave empty for every section of this course, year and semester">
                    <Select value={f.sectionId} placeholder="All matching sections" onChange={(e) => setF({ ...f, sectionId: e.target.value })} options={sections.map((s) => ({ value: s.id, label: `${s.label} (${s.student_count} students)` }))} />
                </Field>
                <Field label="Due date"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
                <Field label="Invoice title" hint="Defaults to the structure name" full><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            </div>
            <div className="row mt-2">
                <Button variant="primary" icon="send" loading={busy} disabled={!f.structureId || !f.dueDate} onClick={run}>Generate & notify students</Button>
                <span className="subtle">Safe to run again: students who already have an invoice for this structure are skipped.</span>
            </div>
            {result && (
                <div className="alert success mt-2">
                    <Icon name="check" size={18} /> {result.createdCount} invoice(s) created ({fmtMoney(result.grossPaise)} each), {result.skippedExisting} already existed.
                </div>
            )}
        </Card>
    );
}

/* ---------------- Reports ---------------- */

const today = () => new Date().toISOString().slice(0, 10);

function CollectionsReport({ lookups }) {
    const toast = useToast();
    const [f, setF] = useState(() => ({ from: `${today().slice(0, 8)}01`, to: today(), departmentId: "", mode: "" }));
    const r = useApi(`/finance/reports/collections${qs(f)}`);
    return (
        <>
            <div className="toolbar">
                <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From" />
                <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To" />
                <Select value={f.departmentId} placeholder="All departments" onChange={(e) => setF({ ...f, departmentId: e.target.value })} options={(lookups?.departments || []).map((d) => ({ value: d.id, label: d.code }))} />
                <Select value={f.mode} placeholder="All modes" onChange={(e) => setF({ ...f, mode: e.target.value })} options={MODE_OPTIONS} />
                <Button icon="download" onClick={() => download(`/finance/reports/collections${qs({ ...f, format: "csv" })}`, "collections.csv").catch((e) => toast.apiError(e))}>Export CSV</Button>
            </div>
            <Async state={r}>
                {(d) => (
                    <div className="stack">
                        <div className="grid grid-3">
                            <StatCard icon="rupee" label="Collected" value={fmtMoney(d.totals.amount_paise)} tone="success" />
                            <StatCard icon="receipt" label="Payments" value={d.totals.count} />
                            <StatCard icon="chart" label="Days with collections" value={d.byDay.length} />
                        </div>
                        <div className="grid grid-2">
                            <Card title="By mode" flush>
                                <DataTable rowKey="mode" rows={d.byMode} columns={[{ key: "mode", label: "Mode", render: (x) => x.mode.replace("_", " ") }, { key: "count", label: "Count", className: "right" }, { key: "amount_paise", label: "Amount", className: "right", render: (x) => fmtMoney(x.amount_paise) }]} />
                            </Card>
                            <Card title="By department" flush>
                                <DataTable rowKey="department_code" rows={d.byDepartment} columns={[{ key: "department_code", label: "Dept" }, { key: "count", label: "Count", className: "right" }, { key: "amount_paise", label: "Amount", className: "right", render: (x) => fmtMoney(x.amount_paise) }]} />
                            </Card>
                        </div>
                        <Card title="Payments" flush>
                            <DataTable
                                rows={d.payments}
                                columns={[
                                    { key: "receipt_no", label: "Receipt", render: (p) => <span className="mono">{p.receipt_no}</span> },
                                    { key: "verified_at", label: "Verified", render: (p) => fmtDateTime(p.verified_at) },
                                    { key: "student_name", label: "Student", render: (p) => `${p.student_name} (${p.student_code})` },
                                    { key: "mode", label: "Mode", render: (p) => p.mode.replace("_", " ") },
                                    { key: "reference", label: "Reference", render: (p) => <span className="mono subtle">{p.reference || "—"}</span> },
                                    { key: "amount_paise", label: "Amount", className: "right", render: (p) => fmtMoney(p.amount_paise) },
                                ]}
                            />
                        </Card>
                    </div>
                )}
            </Async>
        </>
    );
}

function OutstandingReport({ lookups }) {
    const toast = useToast();
    const navigate = useNavigate();
    const [f, setF] = useState({ departmentId: "", sectionId: "", overdueOnly: "" });
    const r = useApi(`/finance/reports/outstanding${qs(f)}`);
    return (
        <>
            <div className="toolbar">
                <Select value={f.departmentId} placeholder="All departments" onChange={(e) => setF({ ...f, departmentId: e.target.value })} options={(lookups?.departments || []).map((d) => ({ value: d.id, label: d.code }))} />
                <Select value={f.sectionId} placeholder="All sections" onChange={(e) => setF({ ...f, sectionId: e.target.value })} options={(lookups?.sections || []).map((s) => ({ value: s.id, label: s.label }))} />
                <Select value={f.overdueOnly} onChange={(e) => setF({ ...f, overdueOnly: e.target.value })} options={[{ value: "", label: "All outstanding" }, { value: "true", label: "Overdue only" }]} />
                <Button icon="download" onClick={() => download(`/finance/reports/outstanding${qs({ ...f, format: "csv" })}`, "outstanding.csv").catch((e) => toast.apiError(e))}>Export CSV</Button>
            </div>
            <Async state={r}>
                {(d) => (
                    <Card title={`${d.invoices.length} invoice(s) · ${fmtMoney(d.totalOutstandingPaise)} outstanding`} flush>
                        <DataTable
                            rows={d.invoices}
                            onRowClick={(i) => navigate(`/fees/invoices/${i.id}`)}
                            empty={<EmptyState icon="check" title="No outstanding dues" />}
                            columns={[
                                { key: "invoice_no", label: "Invoice", render: (i) => <span className="mono">{i.invoice_no}</span> },
                                { key: "student_name", label: "Student", render: (i) => `${i.student_name} (${i.student_code})` },
                                { key: "section_label", label: "Section" },
                                { key: "due_date", label: "Due", render: (i) => fmtDate(i.due_date) },
                                { key: "status", label: "Status", render: (i) => <FeeStatus status={i.status} /> },
                                { key: "balance_paise", label: "Balance", className: "right", render: (i) => <strong>{fmtMoney(i.balance_paise)}</strong> },
                            ]}
                        />
                    </Card>
                )}
            </Async>
        </>
    );
}

function DefaultersReport({ lookups }) {
    const toast = useToast();
    const [f, setF] = useState({ departmentId: "", minDaysOverdue: "" });
    const r = useApi(`/finance/reports/defaulters${qs(f)}`);
    return (
        <>
            <div className="toolbar">
                <Select value={f.departmentId} placeholder="All departments" onChange={(e) => setF({ ...f, departmentId: e.target.value })} options={(lookups?.departments || []).map((d) => ({ value: d.id, label: d.code }))} />
                <Input type="number" min={1} placeholder="Min. days overdue (1)" value={f.minDaysOverdue} onChange={(e) => setF({ ...f, minDaysOverdue: e.target.value })} />
                <Button icon="download" onClick={() => download(`/finance/reports/defaulters${qs({ ...f, format: "csv" })}`, "defaulters.csv").catch((e) => toast.apiError(e))}>Export CSV</Button>
            </div>
            <Async state={r}>
                {(rows) => (
                    <Card title={`${rows.length} defaulter(s)`} flush>
                        <DataTable
                            rowKey="student_id"
                            rows={rows}
                            empty={<EmptyState icon="check" title="No defaulters" />}
                            columns={[
                                { key: "student_code", label: "ID", render: (x) => <span className="mono subtle">{x.student_code}</span> },
                                { key: "student_name", label: "Student" },
                                { key: "section_label", label: "Section" },
                                { key: "invoices", label: "Invoices", className: "right" },
                                { key: "oldest_due_date", label: "Oldest due", render: (x) => fmtDate(x.oldest_due_date) },
                                { key: "max_days_overdue", label: "Days overdue", className: "right" },
                                { key: "overdue_paise", label: "Overdue", className: "right", render: (x) => <Badge tone="danger">{fmtMoney(x.overdue_paise)}</Badge> },
                            ]}
                        />
                    </Card>
                )}
            </Async>
        </>
    );
}

export function ReportsTab() {
    const lk = useLookups();
    const [tab, setTab] = useState("collections");
    return (
        <>
            <Tabs value={tab} onChange={setTab} tabs={[{ value: "collections", label: "Collections" }, { value: "outstanding", label: "Outstanding dues" }, { value: "defaulters", label: "Defaulters" }]} />
            {tab === "collections" && <CollectionsReport lookups={lk.data} />}
            {tab === "outstanding" && <OutstandingReport lookups={lk.data} />}
            {tab === "defaulters" && <DefaultersReport lookups={lk.data} />}
        </>
    );
}
