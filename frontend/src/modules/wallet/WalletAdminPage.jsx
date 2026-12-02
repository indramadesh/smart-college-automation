// Wallet administration: counter top-up (cashier), overview, merchants & operators, wallets (adjust / freeze / PIN reset /
// reversal), reports.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, StatCard, Tabs, Textarea } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import { fmtMoney, newKey, toPaise } from "./money";
import { TxnTable } from "./WalletPage";

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/* ---------------- Top-up counter ---------------- */

function TopupCounter() {
    const toast = useToast();
    const [q, setQ] = useState("");
    const found = useApi(q.trim().length >= 2 ? `/wallet/lookup${qs({ q: q.trim() })}` : null);
    const [holder, setHolder] = useState(null);
    const [f, setF] = useState(() => ({ amount: "", mode: "cash", reference: "", note: "", key: newKey() }));
    const [busy, setBusy] = useState(false);
    const [last, setLast] = useState(null);
    const [today] = useState(() => isoDay(new Date()));
    const recent = useApi(`/wallet/topups${qs({ from: today, to: today, pageSize: 20 })}`, { paged: true });

    const submit = async () => {
        const amountPaise = toPaise(f.amount);
        if (!amountPaise) return toast.error("Enter a valid amount");
        setBusy(true);
        try {
            const t = await api.post("/wallet/topups", { userId: holder.userId, amountPaise, mode: f.mode, reference: f.reference || undefined, note: f.note || undefined, idempotencyKey: f.key });
            setLast(t);
            toast.success("Wallet topped up", `${fmtMoney(amountPaise)} → ${t.holder.fullName}`);
            setF({ amount: "", mode: "cash", reference: "", note: "", key: newKey() });
            setHolder(null);
            setQ("");
            recent.reload();
        } catch (e) {
            toast.apiError(e, "Top-up failed");
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="grid grid-2">
            <Card title="Top up a wallet">
                {last && (
                    <div className="alert success mb-2">
                        <Icon name="check" size={18} /> {fmtMoney(last.amount_paise)} added for {last.holder.fullName} (txn #{last.id}). New balance {fmtMoney(last.balance_after_paise)}.
                    </div>
                )}
                {!holder ? (
                    <div className="stack">
                        <Input placeholder="Student ID, name or email" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
                        {(found.data || []).map((h) => (
                            <button key={h.userId} type="button" className="btn btn-ghost" style={{ justifyContent: "space-between" }} onClick={() => setHolder(h)}>
                                <span>{h.fullName} <span className="mono subtle">{h.studentCode || h.email}</span></span>
                                <span>{fmtMoney(h.balancePaise)} {h.status === "frozen" && <Badge tone="danger">frozen</Badge>}</span>
                            </button>
                        ))}
                        {found.data && !found.data.length && <p className="muted">No wallet holders match.</p>}
                    </div>
                ) : (
                    <div className="stack">
                        <div className="row between">
                            <div><strong>{holder.fullName}</strong> <span className="mono subtle">{holder.studentCode || holder.email}</span><div className="subtle">Current balance {fmtMoney(holder.balancePaise)}</div></div>
                            <Button size="sm" variant="ghost" onClick={() => setHolder(null)}>Change</Button>
                        </div>
                        <div className="form-grid">
                            <Field label="Amount (₹)"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} style={{ fontSize: 20 }} /></Field>
                            <Field label="Received as"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }, { value: "card", label: "Card (POS machine)" }, { value: "bank_transfer", label: "Bank transfer" }]} /></Field>
                            <Field label="Reference" hint={f.mode === "cash" ? "Optional" : "UTR / transaction number (required)"}><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
                            <Field label="Note"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
                        </div>
                        <Button variant="primary" icon="plus" loading={busy} disabled={!toPaise(f.amount) || (f.mode !== "cash" && !f.reference)} onClick={submit}>
                            Add {toPaise(f.amount) ? fmtMoney(toPaise(f.amount)) : ""} to wallet
                        </Button>
                    </div>
                )}
            </Card>
            <Card title={`My top-ups today · ${fmtMoney(recent.meta?.totalPaise || 0)}`} flush>
                <Async state={recent}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            empty={<EmptyState icon="wallet" title="No top-ups yet today" />}
                            columns={[
                                { key: "created_at", label: "Time", render: (t) => fmtDateTime(t.created_at) },
                                { key: "holder_name", label: "Holder", render: (t) => <>{t.holder_name} <span className="mono subtle">{t.student_code}</span></> },
                                { key: "mode", label: "Mode", render: (t) => <Badge>{t.mode}</Badge> },
                                { key: "amount_paise", label: "Amount", className: "right", render: (t) => fmtMoney(t.amount_paise) },
                            ]}
                        />
                    )}
                </Async>
            </Card>
        </div>
    );
}

/* ---------------- Overview ---------------- */

function Overview() {
    const ov = useApi("/wallet/admin/overview");
    return (
        <Async state={ov}>
            {(d) => (
                <div className="stack">
                    {d.ledgerMismatches > 0 && <div className="alert danger"><Icon name="alert" size={18} /> {d.ledgerMismatches} wallet(s) whose balance differs from the ledger. Investigate immediately.</div>}
                    <div className="grid grid-4">
                        <StatCard icon="wallet" label="Money held in wallets" value={fmtMoney(d.total_balance_paise)} hint={`${d.wallets} wallets · ${d.frozen} frozen`} />
                        <StatCard icon="plus" label="Top-ups today" value={fmtMoney(d.topups_today_paise)} tone="success" />
                        <StatCard icon="store" label="Merchant sales today" value={fmtMoney(d.purchases_today_paise)} />
                        <StatCard icon="receipt" label="Fees / fines paid today" value={fmtMoney(d.dues_today_paise)} />
                    </div>
                    <Card title="Merchants today" flush>
                        <DataTable
                            rowKey="merchant_id"
                            rows={d.merchantsToday}
                            empty={<EmptyState icon="store" title="No merchant sales today" />}
                            columns={[
                                { key: "merchant_name", label: "Merchant" },
                                { key: "sales_count", label: "Sales", className: "right" },
                                { key: "gross_paise", label: "Gross", className: "right", render: (r) => fmtMoney(r.gross_paise) },
                                { key: "refunds_paise", label: "Refunds", className: "right", render: (r) => fmtMoney(r.refunds_paise) },
                                { key: "net_paise", label: "Net payable", className: "right", render: (r) => <strong>{fmtMoney(r.net_paise)}</strong> },
                            ]}
                        />
                    </Card>
                </div>
            )}
        </Async>
    );
}

/* ---------------- Merchants ---------------- */

function Merchants() {
    const toast = useToast();
    const list = useApi("/wallet/admin/merchants");
    const [form, setForm] = useState(null);
    const [opEmail, setOpEmail] = useState({});

    const save = async () => {
        try {
            if (form.id) await api.patch(`/wallet/admin/merchants/${form.id}`, { code: form.code, name: form.name, category: form.category, location: form.location || undefined });
            else await api.post("/wallet/admin/merchants", { code: form.code, name: form.name, category: form.category, location: form.location || undefined });
            setForm(null);
            list.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const act = async (fn, msg) => {
        try {
            await fn();
            if (msg) toast.success(msg);
            list.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <>
            <div className="toolbar">
                <Button variant="primary" icon="plus" onClick={() => setForm({ code: "", name: "", category: "canteen", location: "" })}>New merchant</Button>
            </div>
            <Async state={list} empty={<Card><EmptyState icon="store" title="No merchants yet" /></Card>}>
                {(rows) => (
                    <div className="grid grid-2">
                        {rows.map((m) => (
                            <Card key={m.id} title={`${m.name}`} actions={<><Badge tone={m.is_active ? "success" : "danger"}>{m.is_active ? "active" : "inactive"}</Badge><Button size="sm" icon="edit" onClick={() => setForm({ ...m })}>Edit</Button></>}>
                                <div className="stack">
                                    <div className="subtle"><span className="mono">{m.code}</span> · {m.category}{m.location ? ` · ${m.location}` : ""} · lifetime sales {fmtMoney(m.lifetime_sales_paise)}</div>
                                    <strong>Operators</strong>
                                    {m.operators.length ? (
                                        m.operators.map((o) => (
                                            <div key={o.userId} className="row between">
                                                <span>{o.fullName} <span className="subtle">{o.email}</span></span>
                                                <Button size="sm" variant="ghost" icon="trash" aria-label="Remove operator" onClick={() => act(() => api.del(`/wallet/admin/merchants/${m.id}/operators/${o.userId}`), "Operator removed")} />
                                            </div>
                                        ))
                                    ) : (
                                        <span className="muted">No operators</span>
                                    )}
                                    <div className="row">
                                        <Input placeholder="vendor@college.edu" value={opEmail[m.id] || ""} onChange={(e) => setOpEmail({ ...opEmail, [m.id]: e.target.value })} style={{ flex: 1 }} />
                                        <Button size="sm" disabled={!opEmail[m.id]} onClick={() => act(async () => { await api.post(`/wallet/admin/merchants/${m.id}/operators`, { email: opEmail[m.id] }); setOpEmail({ ...opEmail, [m.id]: "" }); }, "Operator added")}>Add operator</Button>
                                    </div>
                                    <div>
                                        <Button size="sm" variant={m.is_active ? "danger" : ""} onClick={() => act(() => api.patch(`/wallet/admin/merchants/${m.id}`, { isActive: !m.is_active }), m.is_active ? "Merchant deactivated" : "Merchant activated")}>
                                            {m.is_active ? "Deactivate" : "Activate"}
                                        </Button>
                                    </div>
                                </div>
                            </Card>
                        ))}
                    </div>
                )}
            </Async>
            <Modal open={!!form} title={form?.id ? "Edit merchant" : "New merchant"} onClose={() => setForm(null)} footer={<><Button onClick={() => setForm(null)}>Cancel</Button><Button variant="primary" disabled={!form?.code || !form?.name} onClick={save}>Save</Button></>}>
                {form && (
                    <div className="form-grid">
                        <Field label="Code"><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="CANTEEN2" /></Field>
                        <Field label="Category"><Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} options={["canteen", "stationery", "xerox", "store", "other"].map((c) => ({ value: c, label: c }))} /></Field>
                        <Field label="Name" full><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
                        <Field label="Location" full><Input value={form.location || ""} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
                    </div>
                )}
            </Modal>
        </>
    );
}

/* ---------------- Wallets ---------------- */

function WalletTxnsModal({ wallet, onClose }) {
    const toast = useToast();
    const [pageNo, setPageNo] = useState(1);
    const txns = useApi(`/wallet/accounts/${wallet.user_id}/transactions${qs({ page: pageNo })}`, { paged: true });
    const [reverseId, setReverseId] = useState("");
    const [reason, setReason] = useState("");
    const reverse = async () => {
        try {
            await api.post(`/wallet/admin/transactions/${reverseId}/reverse`, { reason });
            toast.success("Transaction reversed");
            setReverseId("");
            setReason("");
            txns.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Modal open wide title={`Ledger · ${wallet.full_name}`} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
            <TxnTable state={txns} onPage={setPageNo} />
            <div className="toolbar mt-2">
                <Select value={reverseId} placeholder="Reverse a top-up / adjustment…" onChange={(e) => setReverseId(e.target.value)} options={(txns.data || []).filter((t) => ["topup", "adjustment"].includes(t.type)).map((t) => ({ value: t.id, label: `#${t.id} ${t.type} ${fmtMoney(t.amount_paise)} · ${fmtDateTime(t.created_at)}` }))} />
                <Input placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                <Button variant="danger" disabled={!reverseId || reason.trim().length < 5} onClick={reverse}>Reverse</Button>
            </div>
        </Modal>
    );
}

function Wallets() {
    const toast = useToast();
    const [f, setF] = useState({ search: "", status: "", page: 1 });
    const list = useApi(`/wallet/admin/wallets${qs(f)}`, { paged: true });
    const [adjust, setAdjust] = useState(null);
    const [ledger, setLedger] = useState(null);
    const [freeze, setFreeze] = useState(null);
    const [reason, setReason] = useState("");

    const act = async (fn, msg) => {
        try {
            await fn();
            toast.success(msg);
            list.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const submitAdjust = async () => {
        const p = toPaise(adjust.amount);
        if (!p) return toast.error("Enter a valid amount");
        await act(() => api.post(`/wallet/accounts/${adjust.w.user_id}/adjust`, { amountPaise: adjust.direction === "debit" ? -p : p, reason: adjust.reason, idempotencyKey: adjust.key }), "Adjustment posted");
        setAdjust(null);
    };

    return (
        <>
            <div className="toolbar">
                <Input placeholder="Search name, email, student ID" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value, page: 1 })} />
                <Select value={f.status} placeholder="All" onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })} options={[{ value: "active", label: "Active" }, { value: "frozen", label: "Frozen" }]} />
            </div>
            <Card flush>
                <Async state={list}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="wallet" title="No wallets" />}
                                columns={[
                                    { key: "full_name", label: "Holder", render: (w) => <><div>{w.full_name}</div><div className="subtle mono">{w.student_code || w.email}</div></> },
                                    { key: "balance_paise", label: "Balance", className: "right", render: (w) => <strong>{fmtMoney(w.balance_paise)}</strong> },
                                    { key: "daily_limit_paise", label: "Daily limit", render: (w) => (w.daily_limit_paise == null ? <span className="subtle">default</span> : fmtMoney(w.daily_limit_paise)) },
                                    { key: "status", label: "Status", render: (w) => <><Badge tone={w.status === "frozen" ? "danger" : "success"}>{w.status}</Badge>{!w.has_pin && <Badge>no PIN</Badge>}</> },
                                    {
                                        key: "act",
                                        label: "",
                                        render: (w) => (
                                            <div className="row">
                                                <Button size="sm" onClick={() => setLedger(w)}>Ledger</Button>
                                                <Button size="sm" onClick={() => setAdjust({ w, direction: "credit", amount: "", reason: "", key: newKey() })}>Adjust</Button>
                                                {w.status === "frozen" ? (
                                                    <Button size="sm" onClick={() => act(() => api.post(`/wallet/accounts/${w.user_id}/unfreeze`), "Wallet unfrozen")}>Unfreeze</Button>
                                                ) : (
                                                    <Button size="sm" variant="danger" onClick={() => { setReason(""); setFreeze(w); }}>Freeze</Button>
                                                )}
                                                {w.has_pin && <Button size="sm" variant="ghost" onClick={() => act(() => api.post(`/wallet/accounts/${w.user_id}/reset-pin`), "PIN reset")}>Reset PIN</Button>}
                                            </div>
                                        ),
                                    },
                                ]}
                            />
                            <Pagination meta={list.meta} onPage={(p) => setF({ ...f, page: p })} />
                        </>
                    )}
                </Async>
            </Card>
            {ledger && <WalletTxnsModal wallet={ledger} onClose={() => { setLedger(null); list.reload(); }} />}
            <Modal open={!!adjust} title={`Adjust wallet · ${adjust?.w.full_name || ""}`} onClose={() => setAdjust(null)} footer={<><Button onClick={() => setAdjust(null)}>Cancel</Button><Button variant="primary" disabled={!adjust || adjust.reason.trim().length < 5} onClick={submitAdjust}>Post adjustment</Button></>}>
                {adjust && (
                    <div className="form-grid">
                        <Field label="Direction"><Select value={adjust.direction} onChange={(e) => setAdjust({ ...adjust, direction: e.target.value })} options={[{ value: "credit", label: "Credit (+)" }, { value: "debit", label: "Debit (−)" }]} /></Field>
                        <Field label="Amount (₹)"><Input inputMode="decimal" value={adjust.amount} onChange={(e) => setAdjust({ ...adjust, amount: e.target.value })} /></Field>
                        <Field label="Reason (audited, shown to holder)" full><Textarea rows={2} value={adjust.reason} onChange={(e) => setAdjust({ ...adjust, reason: e.target.value })} /></Field>
                    </div>
                )}
            </Modal>
            <Modal open={!!freeze} title={`Freeze wallet · ${freeze?.full_name || ""}`} onClose={() => setFreeze(null)} footer={<><Button onClick={() => setFreeze(null)}>Cancel</Button><Button variant="danger" disabled={reason.trim().length < 3} onClick={async () => { await act(() => api.post(`/wallet/accounts/${freeze.user_id}/freeze`, { reason }), "Wallet frozen"); setFreeze(null); }}>Freeze</Button></>}>
                <Field label="Reason" full><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            </Modal>
        </>
    );
}

/* ---------------- Reports ---------------- */

function Reports() {
    const toast = useToast();
    const [range, setRange] = useState(() => ({ from: isoDay(new Date(Date.now() - 30 * 86400000)), to: isoDay(new Date()) }));
    const byCashier = useApi(`/wallet/admin/topups-by-cashier${qs(range)}`);
    const settle = useApi(`/wallet/pos/settlement${qs(range)}`);
    const dl = (path, name) => download(path, name).catch((e) => toast.apiError(e));
    return (
        <div className="stack">
            <div className="toolbar">
                <Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
                <Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
            </div>
            <Card title="Top-ups by cashier" actions={<Button size="sm" icon="download" onClick={() => dl(`/wallet/admin/topups-by-cashier${qs({ ...range, format: "csv" })}`, "topups.csv")}>CSV</Button>} flush>
                <Async state={byCashier}>
                    {(rows) => (
                        <DataTable rowKey="k" rows={rows.map((r, i) => ({ ...r, k: i }))} empty={<EmptyState icon="wallet" title="No top-ups in range" />} columns={[{ key: "cashier_name", label: "Cashier" }, { key: "mode", label: "Mode" }, { key: "count", label: "Count", className: "right" }, { key: "total_paise", label: "Total", className: "right", render: (r) => fmtMoney(r.total_paise) }]} />
                    )}
                </Async>
            </Card>
            <Card title="Merchant settlement (daily)" actions={<Button size="sm" icon="download" onClick={() => dl(`/wallet/pos/settlement${qs({ ...range, format: "csv" })}`, "settlement.csv")}>CSV</Button>} flush>
                <Async state={settle}>
                    {(rows) => (
                        <DataTable rows={rows.map((r, i) => ({ ...r, id: i }))} empty={<EmptyState icon="store" title="No sales in range" />} columns={[{ key: "day", label: "Date" }, { key: "merchant_name", label: "Merchant" }, { key: "sales_count", label: "Sales", className: "right" }, { key: "gross_paise", label: "Gross", className: "right", render: (r) => fmtMoney(r.gross_paise) }, { key: "refunds_paise", label: "Refunds", className: "right", render: (r) => fmtMoney(r.refunds_paise) }, { key: "net_paise", label: "Net payable", className: "right", render: (r) => <strong>{fmtMoney(r.net_paise)}</strong> }]} />
                    )}
                </Async>
            </Card>
        </div>
    );
}

export default function WalletAdminPage() {
    const { can } = useAuth();
    const manage = can("wallet.manage");
    const tabs = [
        ...(can("wallet.topup") ? [{ value: "topup", label: "Top-up counter" }] : []),
        ...(manage ? [{ value: "overview", label: "Overview" }, { value: "merchants", label: "Merchants" }, { value: "wallets", label: "Wallets" }, { value: "reports", label: "Reports" }] : []),
    ];
    const [tab, setTab] = useState(tabs[0]?.value);
    return (
        <>
            <PageHeader title="Wallet administration" subtitle="Top-ups, merchants, wallets and settlements" back={<Link to="/wallet" className="subtle">← Wallet</Link>} />
            {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
            {tab === "topup" && <TopupCounter />}
            {tab === "overview" && <Overview />}
            {tab === "merchants" && <Merchants />}
            {tab === "wallets" && <Wallets />}
            {tab === "reports" && <Reports />}
            {!tabs.length && <Card><EmptyState icon="lock" title="No wallet administration access" /></Card>}
        </>
    );
}
