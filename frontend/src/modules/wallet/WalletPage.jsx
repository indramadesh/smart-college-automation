// Campus wallet: holders (balance, QR pay code behind PIN, history, PIN, freeze) and guardians (child wallets, limits).
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { getSocket } from "../../services/socket";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, StatCard, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import { fmtMoney, paiseToInput, toPaise } from "./money";

const TYPE_LABEL = { topup: "Top-up", purchase: "Purchase", refund: "Refund", fee_payment: "Fee payment", fine_payment: "Fine payment", adjustment: "Adjustment", reversal: "Reversal" };

export function TxnTable({ state, onPage }) {
    return (
        <Async state={state}>
            {(rows) => (
                <>
                    <DataTable
                        rows={rows}
                        empty={<EmptyState icon="wallet" title="No transactions yet" />}
                        columns={[
                            { key: "created_at", label: "When", render: (t) => fmtDateTime(t.created_at) },
                            { key: "type", label: "Type", render: (t) => <Badge tone={t.amount_paise > 0 ? "success" : ""}>{TYPE_LABEL[t.type] || t.type}</Badge> },
                            { key: "merchant_name", label: "Details", render: (t) => <><div>{t.merchant_name || t.reference || "—"}</div>{t.note && <div className="subtle">{t.note}</div>}</> },
                            { key: "amount_paise", label: "Amount", className: "right", render: (t) => <strong style={{ color: t.amount_paise > 0 ? "var(--success)" : undefined }}>{t.amount_paise > 0 ? "+" : ""}{fmtMoney(t.amount_paise)}</strong> },
                            { key: "balance_after_paise", label: "Balance", className: "right", render: (t) => fmtMoney(t.balance_after_paise) },
                        ]}
                    />
                    <Pagination meta={state.meta} onPage={onPage} />
                </>
            )}
        </Async>
    );
}

function PinInput({ value, onChange, ...rest }) {
    return <Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} placeholder="••••" {...rest} />;
}

function PinModal({ hasPin, onClose, onDone }) {
    const toast = useToast();
    const [f, setF] = useState({ currentPin: "", pin: "", confirm: "" });
    const [busy, setBusy] = useState(false);
    const save = async () => {
        if (f.pin !== f.confirm) return toast.error("PINs do not match");
        setBusy(true);
        try {
            await api.post("/wallet/me/pin", { pin: f.pin, currentPin: hasPin ? f.currentPin : undefined });
            toast.success(hasPin ? "PIN changed" : "PIN set");
            onDone();
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open title={hasPin ? "Change wallet PIN" : "Set wallet PIN"} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={f.pin.length < 4} onClick={save}>Save PIN</Button></>}>
            <p className="muted mb-2">4–6 digits. You need it to show a pay code or pay fees from the wallet. 5 wrong attempts lock the PIN for 15 minutes.</p>
            <div className="form-grid">
                {hasPin && <Field label="Current PIN" full><PinInput value={f.currentPin} onChange={(v) => setF({ ...f, currentPin: v })} /></Field>}
                <Field label="New PIN"><PinInput value={f.pin} onChange={(v) => setF({ ...f, pin: v })} /></Field>
                <Field label="Confirm new PIN"><PinInput value={f.confirm} onChange={(v) => setF({ ...f, confirm: v })} /></Field>
            </div>
        </Modal>
    );
}

/** Shows the single-use QR pay code with a countdown; closes when the vendor charges it. */
function PayCode({ wallet, onPaid }) {
    const toast = useToast();
    const [pin, setPin] = useState("");
    const [code, setCode] = useState(null);
    const [now, setNow] = useState(0);
    const [paid, setPaid] = useState(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!code) return;
        const t = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(t);
    }, [code]);

    useEffect(() => {
        const socket = getSocket();
        const onDebit = (e) => {
            setCode(null);
            setPaid(e);
            onPaid();
        };
        socket.on("wallet:debited", onDebit);
        return () => socket.off("wallet:debited", onDebit);
    }, [onPaid]);

    const show = async () => {
        setBusy(true);
        setPaid(null);
        try {
            const c = await api.post("/wallet/me/pay-token", { pin });
            setNow(Date.now());
            setCode(c);
            setPin("");
        } catch (e) {
            toast.apiError(e, "Could not create a pay code");
            setPin("");
        } finally {
            setBusy(false);
        }
    };

    const remaining = code ? Math.max(0, Math.ceil((new Date(code.expiresAt).getTime() - now) / 1000)) : 0;
    const blocked = wallet.status === "frozen" || !wallet.hasPin || !!wallet.pinLockedUntil;

    return (
        <Card title="Pay at canteen / store">
            {paid && (
                <div className="alert success mb-2">
                    <Icon name="check" size={18} /> Paid {fmtMoney(paid.amountPaise)} at {paid.merchant}. Balance {fmtMoney(paid.balancePaise)}.
                </div>
            )}
            {code && remaining > 0 ? (
                <div className="qr-stage">
                    <img src={code.image} alt="Wallet pay code" />
                    <div className="row">
                        <Badge tone={remaining > 15 ? "info" : "warning"}>Expires in {remaining}s</Badge>
                        <span className="subtle">Single use · show this to the vendor</span>
                    </div>
                    <details>
                        <summary className="subtle" style={{ cursor: "pointer" }}>Vendor can't scan? Show the code</summary>
                        <code className="mono" style={{ wordBreak: "break-all", fontSize: 12 }}>{code.token}</code>
                    </details>
                    <Button variant="ghost" onClick={() => setCode(null)}>Hide</Button>
                </div>
            ) : (
                <div className="stack">
                    {wallet.status === "frozen" && <div className="alert danger"><Icon name="lock" size={18} /> Wallet is frozen{wallet.frozenReason ? `: ${wallet.frozenReason}` : ""}.</div>}
                    {!wallet.hasPin && <div className="alert warning"><Icon name="lock" size={18} /> Set a wallet PIN to start paying.</div>}
                    {wallet.pinLockedUntil && <div className="alert danger"><Icon name="lock" size={18} /> PIN locked after too many wrong attempts until {fmtDateTime(wallet.pinLockedUntil)}.</div>}
                    {code && remaining === 0 && <p className="muted">That code expired. Generate a new one.</p>}
                    <div className="row">
                        <div style={{ maxWidth: 160 }}>
                            <PinInput value={pin} onChange={setPin} disabled={blocked} aria-label="Wallet PIN" onKeyDown={(e) => e.key === "Enter" && pin.length >= 4 && show()} />
                        </div>
                        <Button variant="primary" icon="qr" loading={busy} disabled={blocked || pin.length < 4} onClick={show}>Show pay code</Button>
                    </div>
                    <p className="subtle">The code works once, for about a minute. Daily limit {fmtMoney(wallet.dailyLimitPaise)} (spent today {fmtMoney(wallet.spentTodayPaise)}).</p>
                </div>
            )}
        </Card>
    );
}

function MyWallet() {
    const toast = useToast();
    const w = useApi("/wallet/me");
    const [pageNo, setPageNo] = useState(1);
    const txns = useApi(`/wallet/me/transactions${qs({ page: pageNo })}`, { paged: true });
    const [modal, setModal] = useState(null);
    const [freezeReason, setFreezeReason] = useState("");
    const [unfreezePin, setUnfreezePin] = useState("");
    const { reload: reloadW } = w;
    const { reload: reloadT } = txns;
    const refresh = useCallback(() => {
        reloadW();
        reloadT();
    }, [reloadW, reloadT]);

    useEffect(() => {
        const socket = getSocket();
        const onUpdate = () => {
            reloadW();
            reloadT();
        };
        socket.on("wallet:updated", onUpdate);
        return () => socket.off("wallet:updated", onUpdate);
    }, [reloadW, reloadT]);

    const freeze = async () => {
        try {
            await api.post("/wallet/me/freeze", { reason: freezeReason || undefined });
            toast.success("Wallet frozen", "No payments can be made until you unfreeze it.");
            setModal(null);
            reloadW();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const unfreeze = async () => {
        try {
            await api.post("/wallet/me/unfreeze", { pin: unfreezePin });
            toast.success("Wallet unfrozen");
            setModal(null);
            setUnfreezePin("");
            reloadW();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <Async state={w}>
            {(wallet) => (
                <div className="stack">
                    <div className="grid grid-3">
                        <StatCard icon="wallet" label="Balance" value={fmtMoney(wallet.balancePaise)} tone={wallet.status === "frozen" ? "danger" : "success"} hint={wallet.status === "frozen" ? "Frozen" : "Active"} />
                        <StatCard icon="store" label="Spent today" value={fmtMoney(wallet.spentTodayPaise)} hint={`Daily limit ${fmtMoney(wallet.dailyLimitPaise)}`} />
                        <Card title="Wallet settings">
                            <div className="row">
                                <Button size="sm" icon="lock" onClick={() => setModal("pin")}>{wallet.hasPin ? "Change PIN" : "Set PIN"}</Button>
                                {wallet.status === "active" ? (
                                    <Button size="sm" variant="danger" onClick={() => setModal("freeze")}>Freeze wallet</Button>
                                ) : (
                                    wallet.frozenBySelf && <Button size="sm" onClick={() => setModal("unfreeze")}>Unfreeze</Button>
                                )}
                            </div>
                            <p className="subtle mt-1">Top up with cash or UPI at the accounts counter. Lost your phone? Freeze the wallet.</p>
                        </Card>
                    </div>
                    <div className="grid grid-2">
                        <PayCode wallet={wallet} onPaid={refresh} />
                        <Card title="Recent activity" flush>
                            <TxnTable state={txns} onPage={setPageNo} />
                        </Card>
                    </div>
                    {modal === "pin" && <PinModal hasPin={wallet.hasPin} onClose={() => setModal(null)} onDone={() => { setModal(null); reloadW(); }} />}
                    <Modal open={modal === "freeze"} title="Freeze wallet" onClose={() => setModal(null)} footer={<><Button onClick={() => setModal(null)}>Cancel</Button><Button variant="danger" onClick={freeze}>Freeze</Button></>}>
                        <p className="muted mb-2">All payments stop immediately. You can unfreeze with your PIN; if the college froze it, contact the accounts office.</p>
                        <Field label="Reason (optional)" full><Textarea rows={2} value={freezeReason} onChange={(e) => setFreezeReason(e.target.value)} placeholder="e.g. Lost phone" /></Field>
                    </Modal>
                    <Modal open={modal === "unfreeze"} title="Unfreeze wallet" onClose={() => setModal(null)} footer={<><Button onClick={() => setModal(null)}>Cancel</Button><Button variant="primary" disabled={unfreezePin.length < 4} onClick={unfreeze}>Unfreeze</Button></>}>
                        <Field label="Wallet PIN"><PinInput value={unfreezePin} onChange={setUnfreezePin} /></Field>
                    </Modal>
                </div>
            )}
        </Async>
    );
}

function ChildWallet({ child, onChanged }) {
    const toast = useToast();
    const [pageNo, setPageNo] = useState(1);
    const [showTx, setShowTx] = useState(false);
    const txns = useApi(showTx ? `/wallet/accounts/${child.user_id}/transactions${qs({ page: pageNo })}` : null, { paged: true });
    const [limitOpen, setLimitOpen] = useState(false);
    const [limit, setLimit] = useState("");
    const [freezeOpen, setFreezeOpen] = useState(false);
    const [reason, setReason] = useState("");
    const w = child.wallet;

    const saveLimit = async (value) => {
        try {
            await api.put(`/wallet/accounts/${child.user_id}/limit`, { dailyLimitPaise: value });
            toast.success("Daily limit updated");
            setLimitOpen(false);
            onChanged();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const freeze = async () => {
        try {
            await api.post(`/wallet/accounts/${child.user_id}/freeze`, { reason });
            toast.success("Wallet frozen");
            setFreezeOpen(false);
            onChanged();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <Card title={`${child.full_name} (${child.student_code})`} actions={<Badge tone={w.status === "frozen" ? "danger" : "success"}>{w.status}</Badge>}>
            <div className="grid grid-3">
                <div><div className="subtle">Balance</div><strong style={{ fontSize: 20 }}>{fmtMoney(w.balancePaise)}</strong></div>
                <div><div className="subtle">Spent today</div><strong>{fmtMoney(w.spentTodayPaise)}</strong></div>
                <div><div className="subtle">Daily limit</div><strong>{fmtMoney(w.dailyLimitPaise)}</strong>{!w.customLimit && <span className="subtle"> (default)</span>}</div>
            </div>
            <div className="row mt-2">
                <Button size="sm" onClick={() => { setLimit(paiseToInput(w.dailyLimitPaise)); setLimitOpen(true); }}>Set daily limit</Button>
                {w.status === "active" && <Button size="sm" variant="danger" onClick={() => setFreezeOpen(true)}>Freeze</Button>}
                <Button size="sm" variant="ghost" onClick={() => setShowTx(!showTx)}>{showTx ? "Hide" : "Show"} transactions</Button>
            </div>
            {showTx && <div className="mt-2"><TxnTable state={txns} onPage={setPageNo} /></div>}
            <Modal open={limitOpen} title="Daily spend limit" onClose={() => setLimitOpen(false)} footer={<><Button onClick={() => saveLimit(null)}>Use default</Button><Button variant="primary" disabled={toPaise(limit) == null} onClick={() => saveLimit(toPaise(limit))}>Save</Button></>}>
                <Field label="Maximum canteen / store spend per day (₹)" hint="Fee payments are not limited"><Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
            </Modal>
            <Modal open={freezeOpen} title="Freeze child's wallet" onClose={() => setFreezeOpen(false)} footer={<><Button onClick={() => setFreezeOpen(false)}>Cancel</Button><Button variant="danger" disabled={reason.trim().length < 3} onClick={freeze}>Freeze</Button></>}>
                <p className="muted mb-2">Only the college can unfreeze a wallet frozen by a guardian.</p>
                <Field label="Reason" full><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            </Modal>
        </Card>
    );
}

function ChildrenWallets() {
    const children = useApi("/wallet/children");
    return (
        <Async state={children} empty={<Card><EmptyState icon="wallet" title="No linked students" /></Card>}>
            {(rows) => (
                <div className="stack">
                    {rows.map((c) => <ChildWallet key={c.student_id} child={c} onChanged={children.reload} />)}
                    <p className="subtle">To add money, pay cash or UPI at the college accounts counter quoting the student ID.</p>
                </div>
            )}
        </Async>
    );
}

export default function WalletPage() {
    const { can } = useAuth();
    return (
        <>
            <PageHeader
                title="Campus wallet"
                subtitle="Cashless payments at the canteen, stationery store and for fees"
                actions={
                    <>
                        {can("wallet.pos") && <Link to="/wallet/pos" className="btn"><Icon name="store" /> Point of sale</Link>}
                        {can("wallet.manage", "wallet.topup") && <Link to="/wallet/admin" className="btn"><Icon name="settings" /> Wallet admin</Link>}
                    </>
                }
            />
            {can("wallet.use") && <MyWallet />}
            {can("wallet.guardian") && <ChildrenWallets />}
            {!can("wallet.use", "wallet.guardian") && (
                <Card><EmptyState icon="wallet" title="You don't have a campus wallet">Use the links above to open the point of sale or wallet administration.</EmptyState></Card>
            )}
        </>
    );
}
