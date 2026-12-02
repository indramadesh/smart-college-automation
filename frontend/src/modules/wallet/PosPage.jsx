// Vendor point of sale: enter amount, scan the student's single-use pay code (or paste it), confirm; refunds; sales.
import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import ScannerSheet from "../../components/ScannerSheet";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, StatCard, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import { fmtMoney, newKey, paiseToInput, toPaise } from "./money";

/**
 * Collect a payment like a merchant app: type the amount, tap "Scan & collect", point the camera at the
 * student's pay code. The charge happens as soon as the code is read; a used / expired code shows an error
 * and the camera keeps scanning so the student can refresh their code.
 */
function ChargePanel({ merchant, onCharged }) {
    const [amount, setAmount] = useState("");
    const [note, setNote] = useState("");
    const [open, setOpen] = useState(false);
    const [result, setResult] = useState(null);
    const keyRef = useRef(newKey());
    const charged = useRef(false); // a payment succeeded while the scanner was open
    // At the counter a comma is ambiguous ("1,50"): refuse it rather than guess.
    const amountPaise = /,/.test(amount) ? null : toPaise(amount);

    const onDetected = useCallback(
        async (token) => {
            try {
                const r = await api.post("/wallet/pos/charge", {
                    merchantId: merchant.id,
                    token,
                    amountPaise,
                    note: note || undefined,
                    idempotencyKey: keyRef.current,
                });
                keyRef.current = newKey();
                charged.current = true;
                setResult({ ok: true, ...r });
                return {
                    ok: true,
                    title: `${fmtMoney(r.amountPaise)} received`,
                    message: `from ${r.holderName}${r.studentCode ? ` (${r.studentCode})` : ""}${r.replayed ? " · already recorded" : ""}`,
                };
            } catch (e) {
                // A rejected code needs a fresh one from the student; use a new idempotency key for the next try.
                keyRef.current = newKey();
                const title =
                    { TOKEN_USED: "Code already used", TOKEN_EXPIRED: "Code expired", INSUFFICIENT_BALANCE: "Not enough balance", DAILY_LIMIT_EXCEEDED: "Daily limit reached", WALLET_FROZEN: "Wallet frozen" }[e.code] ||
                    "Payment failed";
                return { ok: false, title, message: e.message };
            }
        },
        [merchant.id, amountPaise, note]
    );

    const onClose = useCallback(() => {
        setOpen(false);
        if (charged.current) {
            charged.current = false;
            setAmount("");
            setNote("");
            onCharged();
        }
    }, [onCharged]);

    return (
        <Card title={`Collect payment · ${merchant.name}`}>
            <div className="stack" style={{ maxWidth: 480, margin: "0 auto" }}>
                {result?.ok && (
                    <div className="alert success">
                        <Icon name="check" size={18} />
                        <span>
                            <strong>{fmtMoney(result.amountPaise)}</strong> received from <strong>{result.holderName}</strong>{" "}
                            {result.studentCode && <span className="mono">({result.studentCode})</span>} · {fmtDateTime(result.createdAt)}
                        </span>
                    </div>
                )}
                <div className="amount-entry">
                    <span>₹</span>
                    <input
                        inputMode="decimal"
                        value={amount}
                        onChange={(e) => {
                            setAmount(e.target.value.replace(/[^\d.,]/g, ""));
                            setResult(null);
                        }}
                        placeholder="0"
                        aria-label="Amount in rupees"
                    />
                </div>
                {amount && !amountPaise && <div className="alert warning">Enter the amount with digits and a dot only, e.g. 12.50 (no commas).</div>}
                <Field label="Items / note (optional)">
                    <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Masala dosa + coffee" />
                </Field>
                <Button variant="primary" size="lg" icon="qr" disabled={!amountPaise || !merchant.is_active} onClick={() => setOpen(true)}>
                    {amountPaise ? `Scan & collect ${fmtMoney(amountPaise)}` : "Enter an amount to collect"}
                </Button>
                <p className="subtle center">The student opens Wallet → Pay and shows their one-time QR code.</p>
            </div>
            <ScannerSheet
                open={open}
                title={`Collect ${amountPaise ? fmtMoney(amountPaise) : ""}`}
                banner={`${merchant.name}${note ? ` · ${note}` : ""}`}
                hint="Scan the student's pay code"
                manualPlaceholder="SCMW1.…"
                onDetected={onDetected}
                onClose={onClose}
            />
        </Card>
    );
}

function RefundModal({ txn, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState(() => ({ amount: paiseToInput(txn.refundable_paise), reason: "", key: newKey() }));
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        const amountPaise = toPaise(f.amount);
        if (!amountPaise) return toast.error("Enter a valid amount");
        setBusy(true);
        try {
            await api.post("/wallet/pos/refund", { txnId: txn.id, amountPaise, reason: f.reason, idempotencyKey: f.key });
            toast.success("Refunded", `${fmtMoney(amountPaise)} returned to ${txn.holder_name}`);
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title="Refund purchase" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={f.reason.trim().length < 3} onClick={submit}>Refund</Button></>}>
            <p className="muted mb-2">{txn.holder_name} · {fmtDateTime(txn.created_at)} · paid {fmtMoney(-txn.amount_paise)} · refundable {fmtMoney(txn.refundable_paise)}</p>
            <div className="form-grid">
                <Field label="Refund amount (₹)"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
                <Field label="Reason"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Item out of stock" /></Field>
            </div>
        </Modal>
    );
}

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default function PosPage() {
    const toast = useToast();
    const merchants = useApi("/wallet/pos/merchants");
    const [sel, setSel] = useState("");
    const merchant = (merchants.data || []).find((m) => String(m.id) === String(sel)) || merchants.data?.[0];
    const [pageNo, setPageNo] = useState(1);
    const [day, setDay] = useState(() => isoDay(new Date()));
    const summary = useApi(merchant ? `/wallet/pos/summary?merchantId=${merchant.id}` : null);
    const sales = useApi(merchant ? `/wallet/pos/transactions${qs({ merchantId: merchant.id, date: day, page: pageNo })}` : null, { paged: true });
    const [refund, setRefund] = useState(null);
    const [range, setRange] = useState(() => ({ from: isoDay(new Date(Date.now() - 30 * 86400000)), to: isoDay(new Date()) }));
    const { reload: reloadSummary } = summary;
    const { reload: reloadSales } = sales;
    const reload = useCallback(() => {
        reloadSummary();
        reloadSales();
    }, [reloadSummary, reloadSales]);

    return (
        <>
            <PageHeader title="Point of sale" subtitle="Accept campus wallet payments" back={<Link to="/wallet" className="subtle">← Wallet</Link>} />
            <Async state={merchants} empty={<Card><EmptyState icon="store" title="You are not assigned to any merchant">Ask the wallet administrator to add you as an operator.</EmptyState></Card>}>
                {(list) => (
                    <div className="stack">
                        {list.length > 1 && (
                            <div className="toolbar">
                                <Select value={merchant?.id || ""} onChange={(e) => { setSel(e.target.value); setPageNo(1); }} options={list.map((m) => ({ value: m.id, label: m.name }))} />
                            </div>
                        )}
                        {!merchant.is_active && <div className="alert danger"><Icon name="alert" size={18} /> This merchant is inactive. Payments are disabled.</div>}
                        <Async state={summary}>
                            {(s) => (
                                <div className="grid grid-4">
                                    <StatCard icon="rupee" label="Today's sales" value={fmtMoney(s.today.grossPaise)} tone="success" />
                                    <StatCard icon="receipt" label="Transactions" value={s.today.salesCount} />
                                    <StatCard icon="refresh" label="Refunds" value={fmtMoney(s.today.refundsPaise)} hint={`${s.today.refundCount} refund(s)`} />
                                    <StatCard icon="wallet" label="Net today" value={fmtMoney(s.today.netPaise)} />
                                </div>
                            )}
                        </Async>
                        <div className="grid grid-2">
                            <ChargePanel merchant={merchant} onCharged={reload} />
                            <Card
                                title="Sales"
                                flush
                                actions={<Input type="date" value={day} onChange={(e) => { setDay(e.target.value); setPageNo(1); }} aria-label="Day" />}
                            >
                                <Async state={sales}>
                                    {(rows) => (
                                        <>
                                            <DataTable
                                                rows={rows}
                                                empty={<EmptyState icon="store" title="No sales on this day" />}
                                                columns={[
                                                    { key: "created_at", label: "Time", render: (t) => fmtDateTime(t.created_at) },
                                                    { key: "holder_name", label: "Customer", render: (t) => <><div>{t.holder_name}</div>{t.note && <div className="subtle">{t.note}</div>}</> },
                                                    { key: "amount_paise", label: "Amount", className: "right", render: (t) => (t.type === "refund" ? <Badge tone="warning">refund {fmtMoney(t.amount_paise)}</Badge> : fmtMoney(-t.amount_paise)) },
                                                    {
                                                        key: "act",
                                                        label: "",
                                                        render: (t) => t.type === "purchase" && t.refund_open && Number(t.refundable_paise) > 0 ? <Button size="sm" onClick={() => setRefund(t)}>Refund</Button> : null,
                                                    },
                                                ]}
                                            />
                                            <Pagination meta={sales.meta} onPage={setPageNo} />
                                        </>
                                    )}
                                </Async>
                            </Card>
                        </div>
                        <Card title="Settlement">
                            <div className="toolbar">
                                <Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
                                <Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
                                <Button icon="download" onClick={() => download(`/wallet/pos/settlement${qs({ merchantId: merchant.id, ...range, format: "csv" })}`, "settlement.csv").catch((e) => toast.apiError(e))}>
                                    Download daily settlement (CSV)
                                </Button>
                            </div>
                        </Card>
                        {refund && <RefundModal txn={refund} onClose={() => setRefund(null)} onDone={() => { setRefund(null); reload(); }} />}
                    </div>
                )}
            </Async>
        </>
    );
}
