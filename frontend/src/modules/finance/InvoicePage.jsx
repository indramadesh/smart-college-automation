// Invoice detail: line items, concessions, payments; staff record payments / concessions / cancel;
// students and parents pay from the campus wallet or submit a UPI reference for verification.
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { fmtMoney, newKey, paiseToInput, toPaise } from "./money";
import FeeStatus from "./FeeStatus";

const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function RecordPaymentModal({ inv, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState(() => ({ amount: paiseToInput(inv.balance_paise), mode: "cash", reference: "", paidOn: localToday(), note: "", key: newKey() }));
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        const amountPaise = toPaise(f.amount);
        if (!amountPaise) return toast.error("Enter a valid amount");
        setBusy(true);
        try {
            const r = await api.post(`/finance/invoices/${inv.id}/payments`, {
                amountPaise, mode: f.mode, reference: f.reference || undefined, paidOn: f.paidOn, note: f.note || undefined, idempotencyKey: f.key,
            });
            toast.success("Payment recorded", `Receipt ${r.receipt.receipt_no}`);
            onDone(r);
        } catch (e) {
            toast.apiError(e, "Payment not recorded");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title="Record payment" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Record & issue receipt</Button></>}>
            <p className="muted mb-2">Outstanding: <strong>{fmtMoney(inv.balance_paise)}</strong>{Number(inv.late_fee_paise) > 0 && ` (incl. late fee ${fmtMoney(inv.late_fee_paise)})`}. Recorded payments are verified immediately.</p>
            <div className="form-grid">
                <Field label="Amount (₹)"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Mode"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} options={["cash", "upi", "bank_transfer", "cheque", "card"].map((m) => ({ value: m, label: m.replace("_", " ") }))} /></Field>
                <Field label="Reference" hint={f.mode === "cash" ? "Optional for cash" : "UPI / cheque / transaction number"}><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
                <Field label="Paid on"><Input type="date" value={f.paidOn} max={localToday()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field>
                <Field label="Note" full><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
            </div>
        </Modal>
    );
}

function ConcessionModal({ inv, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState({ kind: "concession", basis: "amount", value: "", reason: "" });
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        const body = { kind: f.kind, basis: f.basis, reason: f.reason };
        if (f.basis === "amount") body.amountPaise = toPaise(f.value);
        else body.percent = Number(f.value);
        if (f.basis === "amount" ? !body.amountPaise : !(body.percent > 0 && body.percent <= 100)) return toast.error("Enter a valid amount or percentage");
        setBusy(true);
        try {
            const c = await api.post(`/finance/invoices/${inv.id}/concessions`, body);
            toast.success("Concession applied", fmtMoney(c.amount_paise));
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title="Concession / scholarship" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={f.reason.trim().length < 3} onClick={submit}>Apply</Button></>}>
            <div className="form-grid">
                <Field label="Type"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={[{ value: "concession", label: "Concession" }, { value: "scholarship", label: "Scholarship" }, { value: "waiver", label: "Waiver (e.g. late fee)" }]} /></Field>
                <Field label="Basis"><Select value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })} options={[{ value: "amount", label: "Fixed amount (₹)" }, { value: "percent", label: "Percent of gross" }]} /></Field>
                <Field label={f.basis === "amount" ? "Amount (₹)" : "Percent"} hint={`Gross ${fmtMoney(inv.gross_paise)} · outstanding ${fmtMoney(inv.balance_paise)}`}>
                    <Input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} />
                </Field>
                <Field label="Reason / approval reference" full><Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
            </div>
        </Modal>
    );
}

function PayWalletModal({ inv, onClose, onDone }) {
    const toast = useToast();
    const { moduleEnabled } = useAuth();
    const wallet = useApi(moduleEnabled("wallet") ? `/wallet/accounts/${inv.student_user_id}` : null);
    // amount: null = automatic (the smaller of what is payable and what is in the wallet).
    const [f, setF] = useState(() => ({ amount: null, pin: "", key: newKey() }));
    const [busy, setBusy] = useState(false);
    const payable = Math.max(0, Number(inv.balance_paise) - Number(inv.pending_paise || 0));
    const walletBalance = wallet.data?.wallet ? Number(wallet.data.wallet.balance_paise ?? wallet.data.wallet.balancePaise ?? payable) : payable;
    const amountText = f.amount ?? paiseToInput(Math.min(payable, walletBalance));
    const submit = async () => {
        const amountPaise = toPaise(amountText);
        if (!amountPaise) return toast.error("Enter a valid amount");
        setBusy(true);
        try {
            const r = await api.post(`/finance/invoices/${inv.id}/pay-wallet`, { amountPaise, pin: f.pin, idempotencyKey: f.key });
            toast.success("Paid from wallet", `Receipt ${r.receipt.receipt_no}`);
            onDone(r);
        } catch (e) {
            toast.apiError(e, "Payment failed");
            setF((x) => ({ ...x, pin: "" }));
        } finally {
            setBusy(false);
        }
    };
    const w = wallet.data?.wallet;
    return (
        <Modal open title="Pay from campus wallet" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="wallet" loading={busy} disabled={f.pin.length < 4} onClick={submit}>Pay {f.amount && toPaise(f.amount) ? fmtMoney(toPaise(f.amount)) : ""}</Button></>}>
            {w && (
                <div className={`alert ${w.status === "frozen" ? "danger" : "info"} mb-2`}>
                    <Icon name="wallet" size={18} /> Wallet balance {fmtMoney(w.balancePaise)}{w.status === "frozen" && " — wallet is frozen"}{!w.hasPin && " — set a wallet PIN first (Wallet page)"}
                </div>
            )}
            <div className="form-grid">
                <Field label="Amount (₹)" hint={`Payable ${fmtMoney(payable)} · wallet ${fmtMoney(walletBalance)}`}><Input inputMode="decimal" value={amountText} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Wallet PIN" hint="The PIN of the student's wallet"><Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "") })} /></Field>
            </div>
        </Modal>
    );
}

function SubmitUpiModal({ inv, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState(() => ({ amount: paiseToInput(Math.max(0, Number(inv.balance_paise) - Number(inv.pending_paise))), mode: "upi", reference: "", paidOn: localToday(), note: "" }));
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        const amountPaise = toPaise(f.amount);
        if (!amountPaise) return toast.error("Enter a valid amount");
        setBusy(true);
        try {
            await api.post(`/finance/invoices/${inv.id}/submit-payment`, { amountPaise, mode: f.mode, reference: f.reference.trim(), paidOn: f.paidOn, note: f.note || undefined });
            toast.success("Submitted for verification", "The accounts office will verify it against the bank statement.");
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title="I paid by UPI / bank transfer" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={f.reference.trim().length < 6} onClick={submit}>Submit</Button></>}>
            <p className="muted mb-2">The payment counts once the accounts office verifies the reference.</p>
            <div className="form-grid">
                <Field label="Amount paid (₹)"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Paid via"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} options={[{ value: "upi", label: "UPI" }, { value: "bank_transfer", label: "Bank transfer (NEFT/IMPS)" }]} /></Field>
                <Field label="UTR / transaction reference"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="12-digit UTR" /></Field>
                <Field label="Paid on"><Input type="date" value={f.paidOn} max={localToday()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field>
                <Field label="Note" full><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Paid from father's account" /></Field>
            </div>
        </Modal>
    );
}

function CancelModal({ inv, onClose, onDone }) {
    const toast = useToast();
    const [reason, setReason] = useState("");
    const submit = async () => {
        try {
            await api.post(`/finance/invoices/${inv.id}/cancel`, { reason });
            toast.success("Invoice cancelled");
            onDone();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Modal open title={`Cancel ${inv.invoice_no}`} onClose={onClose} footer={<><Button onClick={onClose}>Keep</Button><Button variant="danger" disabled={reason.trim().length < 3} onClick={submit}>Cancel invoice</Button></>}>
            <Field label="Reason" full><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Modal>
    );
}

export default function InvoicePage() {
    const { id } = useParams();
    const { can } = useAuth();
    const inv = useApi(`/finance/invoices/${id}`);
    const [modal, setModal] = useState(null);
    const close = () => setModal(null);
    const done = () => {
        setModal(null);
        inv.reload();
    };
    const staff = can("finance.collect", "finance.manage", "finance.read_all");

    return (
        <>
            <PageHeader title="Invoice" back={<Link to="/fees" className="subtle">← Fees</Link>} />
            <Async state={inv}>
                {(i) => {
                    const open = i.status !== "cancelled" && Number(i.balance_paise) > 0;
                    return (
                        <div className="stack">
                            <Card
                                title={<h2><span className="mono">{i.invoice_no}</span> · {i.title}</h2>}
                                actions={<FeeStatus status={i.status} />}
                            >
                                <div className="grid grid-2">
                                    <dl className="kv">
                                        <dt>Student</dt><dd>{i.student_name} <span className="mono subtle">{i.student_code}</span></dd>
                                        <dt>Class</dt><dd>{i.section_label || i.course_code} {i.academic_year_name && `· ${i.academic_year_name}`}</dd>
                                        <dt>Issued</dt><dd>{fmtDate(i.issue_date)}</dd>
                                        <dt>Due</dt><dd>{fmtDate(i.due_date)} {i.status === "overdue" && <Badge tone="danger">{i.days_overdue} day(s) overdue</Badge>}</dd>
                                        {Number(i.late_fee_per_day_paise) > 0 && (<><dt>Late fee</dt><dd>{fmtMoney(i.late_fee_per_day_paise)}/day{i.late_fee_cap_paise != null && `, max ${fmtMoney(i.late_fee_cap_paise)}`}</dd></>)}
                                        {i.status === "cancelled" && (<><dt>Cancelled</dt><dd>{i.cancel_reason}</dd></>)}
                                    </dl>
                                    <dl className="kv">
                                        <dt>Gross</dt><dd>{fmtMoney(i.gross_paise)}</dd>
                                        <dt>Concessions</dt><dd>− {fmtMoney(i.concession_paise)}</dd>
                                        <dt>Late fee</dt><dd>+ {fmtMoney(i.late_fee_paise)}</dd>
                                        <dt>Total due</dt><dd>{fmtMoney(i.total_due_paise)}</dd>
                                        <dt>Paid (verified)</dt><dd>{fmtMoney(i.paid_paise)}</dd>
                                        {Number(i.pending_paise) > 0 && (<><dt>Awaiting verification</dt><dd>{fmtMoney(i.pending_paise)}</dd></>)}
                                        <dt>Balance</dt><dd style={{ fontSize: 18 }}>{fmtMoney(i.balance_paise)}</dd>
                                    </dl>
                                </div>
                                {open && (
                                    <div className="row mt-2">
                                        {can("finance.collect") && <Button variant="primary" icon="rupee" onClick={() => setModal("record")}>Record payment</Button>}
                                        {can("finance.concession") && <Button icon="award" onClick={() => setModal("concession")}>Concession</Button>}
                                        {!staff && can("finance.read_own") && (
                                            <>
                                                <Button variant="primary" icon="wallet" onClick={() => setModal("wallet")}>Pay from wallet</Button>
                                                <Button icon="send" onClick={() => setModal("upi")}>I paid by UPI / bank</Button>
                                                <Button disabled title="Online payment gateway not connected yet">Pay online (coming soon)</Button>
                                            </>
                                        )}
                                    </div>
                                )}
                                {can("finance.manage") && i.status !== "cancelled" && Number(i.paid_paise) === 0 && (
                                    <div className="row mt-1"><Button variant="ghost" size="sm" onClick={() => setModal("cancel")}>Cancel invoice</Button></div>
                                )}
                            </Card>

                            <div className="grid grid-2">
                                <Card title="Line items" flush>
                                    <DataTable rows={i.items} columns={[{ key: "description", label: "Item" }, { key: "amount_paise", label: "Amount", className: "right", render: (x) => fmtMoney(x.amount_paise) }]} />
                                </Card>
                                <Card title="Concessions & scholarships" flush>
                                    <DataTable
                                        rows={i.concessions}
                                        empty={<EmptyState icon="award" title="None" />}
                                        columns={[
                                            { key: "kind", label: "Type", render: (c) => <Badge tone="info">{c.kind}</Badge> },
                                            { key: "reason", label: "Reason", render: (c) => <><div>{c.reason}</div><div className="subtle">by {c.approved_by_name} · {fmtDate(c.created_at)}</div></> },
                                            { key: "amount_paise", label: "Amount", className: "right", render: (c) => `${fmtMoney(c.amount_paise)}${c.basis === "percent" ? ` (${c.percent_bp / 100}%)` : ""}` },
                                        ]}
                                    />
                                </Card>
                            </div>

                            <Card title="Payments" flush>
                                <DataTable
                                    rows={i.payments}
                                    empty={<EmptyState icon="receipt" title="No payments yet" />}
                                    columns={[
                                        { key: "created_at", label: "Date", render: (p) => <><div>{fmtDate(p.paid_on)}</div><div className="subtle">{fmtDateTime(p.created_at)}</div></> },
                                        { key: "mode", label: "Mode", render: (p) => <Badge>{p.mode.replace("_", " ")}</Badge> },
                                        { key: "reference", label: "Reference", render: (p) => <span className="mono subtle">{p.reference || "—"}</span> },
                                        { key: "status", label: "Status", render: (p) => <><FeeStatus status={p.status} />{p.rejected_reason && <div className="subtle">{p.rejected_reason}</div>}</> },
                                        { key: "amount_paise", label: "Amount", className: "right", render: (p) => fmtMoney(p.amount_paise) },
                                        { key: "receipt_no", label: "Receipt", render: (p) => (p.receipt_id ? <Link to={`/fees/receipts/${p.receipt_id}`} className="mono">{p.receipt_no}</Link> : "—") },
                                    ]}
                                />
                            </Card>

                            {modal === "record" && <RecordPaymentModal inv={i} onClose={close} onDone={done} />}
                            {modal === "concession" && <ConcessionModal inv={i} onClose={close} onDone={done} />}
                            {modal === "wallet" && <PayWalletModal inv={i} onClose={close} onDone={done} />}
                            {modal === "upi" && <SubmitUpiModal inv={i} onClose={close} onDone={done} />}
                            {modal === "cancel" && <CancelModal inv={i} onClose={close} onDone={done} />}
                        </div>
                    );
                }}
            </Async>
        </>
    );
}
