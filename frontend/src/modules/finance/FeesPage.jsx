// Fees home: students/parents see dues, invoices and receipts; finance staff get the accounts workspace.
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, PageHeader, Select, StatCard, Tabs } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { fmtMoney } from "./money";
import FeeStatus from "./FeeStatus";
import { GenerateTab, InvoicesTab, PendingTab, ReportsTab, StructuresTab } from "./FeeAdmin";


function MyFees() {
    const my = useApi("/finance/my");
    const [childIdx, setChildIdx] = useState(0);

    return (
        <>
            <PageHeader title="Fees" subtitle="Invoices, dues, payments and receipts" />
            <Async state={my} empty={<Card><EmptyState icon="receipt" title="No fee records" /></Card>}>
                {(list) => {
                    const cur = list[Math.min(childIdx, list.length - 1)];
                    return (
                        <div className="stack">
                            {list.length > 1 && (
                                <div className="toolbar">
                                    <Select value={childIdx} onChange={(e) => setChildIdx(Number(e.target.value))} options={list.map((x, i) => ({ value: i, label: `${x.student.full_name} (${x.student.student_code})` }))} />
                                </div>
                            )}
                            {!cur.isSelf && list.length === 1 && <p className="muted">Showing fees for {cur.student.full_name} ({cur.student.student_code})</p>}
                            {cur.totals.overdueCount > 0 && (
                                <div className="alert danger">
                                    <Icon name="alert" size={18} /> {cur.totals.overdueCount} invoice(s) overdue. Late fee accrues daily until paid.
                                </div>
                            )}
                            <div className="grid grid-3">
                                <StatCard icon="rupee" label="Total due" value={fmtMoney(cur.totals.duePaise)} tone={cur.totals.duePaise > 0 ? "warning" : "success"} />
                                <StatCard icon="check" label="Paid so far" value={fmtMoney(cur.totals.paidPaise)} tone="success" />
                                <StatCard icon="wallet" label="Campus wallet" value={fmtMoney(cur.wallet.balancePaise)} hint={cur.wallet.status === "frozen" ? "Frozen" : "Can be used to pay fees"} />
                            </div>
                            <Card title="Invoices" flush>
                                <DataTable
                                    rows={cur.invoices}
                                    empty={<EmptyState icon="receipt" title="No invoices yet" />}
                                    columns={[
                                        { key: "invoice_no", label: "Invoice", render: (i) => <Link to={`/fees/invoices/${i.id}`} className="mono">{i.invoice_no}</Link> },
                                        { key: "title", label: "Title" },
                                        { key: "due_date", label: "Due", render: (i) => fmtDate(i.due_date) },
                                        { key: "total_due_paise", label: "Total", className: "right", render: (i) => fmtMoney(i.total_due_paise) },
                                        { key: "paid_paise", label: "Paid", className: "right", render: (i) => fmtMoney(i.paid_paise) },
                                        { key: "balance_paise", label: "Balance", className: "right", render: (i) => <strong>{fmtMoney(i.balance_paise)}</strong> },
                                        { key: "status", label: "Status", render: (i) => <FeeStatus status={i.status} /> },
                                        {
                                            key: "act",
                                            label: "",
                                            render: (i) =>
                                                Number(i.balance_paise) > 0 && i.status !== "cancelled" ? (
                                                    <Link to={`/fees/invoices/${i.id}`} className="btn btn-sm btn-primary">Pay</Link>
                                                ) : null,
                                        },
                                    ]}
                                />
                            </Card>
                            <Receipts studentId={cur.student.id} />
                        </div>
                    );
                }}
            </Async>
        </>
    );
}

function Receipts({ studentId }) {
    const receipts = useApi(`/finance/receipts${qs({ studentId, pageSize: 100 })}`);
    return (
        <Card title="Payment history & receipts" flush>
            <Async state={receipts}>
                {(rows) => (
                    <DataTable
                        rows={rows}
                        empty={<EmptyState icon="receipt" title="No payments yet" />}
                        columns={[
                            { key: "receipt_no", label: "Receipt", render: (r) => <Link to={`/fees/receipts/${r.id}`} className="mono">{r.receipt_no}</Link> },
                            { key: "issued_at", label: "Date", render: (r) => fmtDateTime(r.issued_at) },
                            { key: "invoice_no", label: "Invoice", render: (r) => <span className="mono subtle">{r.invoice_no}</span> },
                            { key: "mode", label: "Mode", render: (r) => <Badge>{r.mode.replace("_", " ")}</Badge> },
                            { key: "amount_paise", label: "Amount", className: "right", render: (r) => fmtMoney(r.amount_paise) },
                            { key: "print", label: "", render: (r) => <Link to={`/fees/receipts/${r.id}`} className="btn btn-sm"><Icon name="printer" /> Print</Link> },
                        ]}
                    />
                )}
            </Async>
        </Card>
    );
}

function AccountsHome() {
    const { can } = useAuth();
    const toast = useToast();
    const [params, setParams] = useSearchParams();
    const tabs = [
        { value: "invoices", label: "Invoices" },
        ...(can("finance.collect") ? [{ value: "pending", label: "Pending verification" }] : []),
        ...(can("finance.manage") ? [{ value: "structures", label: "Fee structures" }, { value: "generate", label: "Generate invoices" }] : []),
        { value: "reports", label: "Reports" },
    ];
    const tab = tabs.some((t) => t.value === params.get("tab")) ? params.get("tab") : "invoices";
    const [busy, setBusy] = useState(false);

    const remind = async () => {
        setBusy(true);
        try {
            const r = await api.post("/finance/reminders", {});
            toast.success("Reminders sent", `${r.invoices} overdue invoice(s), ${r.notified} notification(s)`);
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PageHeader
                title="Fee & Finance"
                subtitle="Structures, invoices, collections, concessions and dues"
                actions={can("finance.collect", "finance.manage") && <Button icon="bell" loading={busy} onClick={remind}>Send due reminders</Button>}
            />
            <Tabs tabs={tabs} value={tab} onChange={(v) => setParams({ tab: v })} />
            {tab === "invoices" && <InvoicesTab />}
            {tab === "pending" && <PendingTab />}
            {tab === "structures" && <StructuresTab />}
            {tab === "generate" && <GenerateTab />}
            {tab === "reports" && <ReportsTab />}
        </>
    );
}

export default function FeesPage() {
    const { can } = useAuth();
    return can("finance.manage", "finance.collect", "finance.read_all") ? <AccountsHome /> : <MyFees />;
}
