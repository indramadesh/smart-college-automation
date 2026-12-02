// Member library: catalog search + reservations, my books (loans, renewals, fines, history).
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Input, Modal, PageHeader, Pagination, Select, StatCard, Tabs } from "../../components/ui";
import { fmtDate } from "../../utils/format";
import { COPY_TONES, FINE_TONES, rupees } from "./libUtils";

function BookModal({ bookId, onClose, onChanged }) {
    const toast = useToast();
    const book = useApi(`/library/books/${bookId}`);
    const [busy, setBusy] = useState(false);
    const reserve = async () => {
        setBusy(true);
        try {
            await api.post(`/library/books/${bookId}/reserve`);
            toast.success("Reserved", "We'll notify you when a copy is ready for collection.");
            book.reload();
            onChanged?.();
        } catch (e) {
            toast.apiError(e, "Could not reserve");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open wide title={book.data?.title || "Book"} onClose={onClose}>
            <Async state={book}>
                {(b) => {
                    const available = b.copies.filter((c) => c.status === "available").length;
                    return (
                        <div className="stack">
                            <dl className="kv">
                                <dt>Authors</dt>
                                <dd>{b.authors || "—"}</dd>
                                <dt>Publisher</dt>
                                <dd>{[b.publisher, b.publish_year].filter(Boolean).join(", ") || "—"}</dd>
                                <dt>ISBN</dt>
                                <dd>{b.isbn || "—"}</dd>
                                <dt>Category</dt>
                                <dd>{b.category || "—"}</dd>
                                <dt>Shelf</dt>
                                <dd>{b.shelf_location || "—"}</dd>
                                <dt>Availability</dt>
                                <dd>
                                    {available} of {b.copies.length} available{b.waitlist ? ` · ${b.waitlist} waiting` : ""}
                                </dd>
                            </dl>
                            {b.description && <p className="muted">{b.description}</p>}
                            <DataTable
                                rows={b.copies}
                                columns={[
                                    { key: "accession_no", label: "Accession" },
                                    { key: "status", label: "Status", render: (c) => <Badge tone={COPY_TONES[c.status]}>{c.status}</Badge> },
                                    { key: "due_date", label: "Due back", render: (c) => (c.due_date ? fmtDate(c.due_date) : "—") },
                                ]}
                            />
                            {b.myReservation ? (
                                <div className="alert info">
                                    <Icon name="clock" size={18} /> You reserved this book{b.myReservation.status === "ready" ? ` — ready for collection until ${fmtDate(b.myReservation.ready_until)}` : ""}.
                                </div>
                            ) : available > 0 ? (
                                <div className="alert success">
                                    <Icon name="check" size={18} /> Available — show your library pass at the desk to borrow it.
                                </div>
                            ) : (
                                <Button variant="primary" icon="clock" loading={busy} onClick={reserve}>
                                    Reserve (join the queue)
                                </Button>
                            )}
                        </div>
                    );
                }}
            </Async>
        </Modal>
    );
}

function Catalog() {
    const [search, setSearch] = useState("");
    const [term, setTerm] = useState("");
    const [category, setCategory] = useState("");
    const [onlyAvailable, setOnlyAvailable] = useState(false);
    const [page, setPage] = useState(1);
    const [open, setOpen] = useState(null);
    const cats = useApi("/library/categories");
    const books = useApi(`/library/books${qs({ search: term, category, available: onlyAvailable ? "true" : "", page })}`, { paged: true });
    return (
        <>
            <form
                className="toolbar"
                onSubmit={(e) => {
                    e.preventDefault();
                    setTerm(search);
                    setPage(1);
                }}
            >
                <Input className="input grow" placeholder="Search title, author, ISBN or accession no." value={search} onChange={(e) => setSearch(e.target.value)} />
                <Select value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} placeholder="All categories" options={(cats.data || []).map((c) => ({ value: c.category, label: `${c.category} (${c.n})` }))} />
                <label className="row" style={{ gap: 6 }}>
                    <input type="checkbox" checked={onlyAvailable} onChange={(e) => { setOnlyAvailable(e.target.checked); setPage(1); }} /> Available now
                </label>
                <Button type="submit" icon="search">Search</Button>
            </form>
            <Card flush>
                <Async state={books}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={(b) => setOpen(b.id)}
                                empty={<EmptyState icon="book" title="No books found" />}
                                columns={[
                                    { key: "title", label: "Title", render: (b) => <><strong>{b.title}</strong><div className="subtle">{b.authors}</div></> },
                                    { key: "category", label: "Category", render: (b) => b.category || "—" },
                                    { key: "shelf_location", label: "Shelf", render: (b) => b.shelf_location || "—" },
                                    { key: "avail", label: "Available", render: (b) => <Badge tone={b.available_copies > 0 ? "success" : "warning"}>{b.available_copies} / {b.total_copies}</Badge> },
                                    { key: "waitlist", label: "Queue", render: (b) => (b.waitlist ? b.waitlist : "") },
                                ]}
                            />
                            <Pagination meta={books.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            {open && <BookModal bookId={open} onClose={() => setOpen(null)} onChanged={books.reload} />}
        </>
    );
}

/** Pay one fine from the campus wallet, authorized with the wallet PIN. */
function PayFineModal({ fine, onClose, onPaid }) {
    const toast = useToast();
    const [pin, setPin] = useState("");
    const [busy, setBusy] = useState(false);
    if (!fine) return null;
    const pay = async () => {
        setBusy(true);
        try {
            await api.post(`/library/fines/${fine.id}/pay`, { method: "wallet", pin });
            toast.success("Fine paid", `${rupees(fine.amount_paise)} paid from your wallet`);
            onPaid();
            onClose();
        } catch (e) {
            toast.apiError(e, "Payment failed");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`Pay ${rupees(fine.amount_paise)} from wallet`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" icon="wallet" loading={busy} disabled={!/^\d{4,6}$/.test(pin)} onClick={pay}>
                        Pay now
                    </Button>
                </>
            }
        >
            <div className="stack">
                <p className="muted">{fine.title || fine.kind} fine. The amount is debited from your campus wallet.</p>
                <Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="Wallet PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
                <Link to="/wallet" className="subtle">
                    Check wallet balance or set a PIN →
                </Link>
            </div>
        </Modal>
    );
}

function MyBooks() {
    const toast = useToast();
    const { moduleEnabled } = useAuth();
    const my = useApi("/library/my");
    const [paying, setPaying] = useState(null);
    const renew = async (loan) => {
        try {
            const r = await api.post(`/library/loans/${loan.id}/renew`);
            toast.success("Renewed", `New due date ${fmtDate(r.due_date)}`);
            my.reload();
        } catch (e) {
            toast.apiError(e, "Could not renew");
        }
    };
    const cancel = async (r) => {
        try {
            await api.del(`/library/reservations/${r.id}`);
            toast.success("Reservation cancelled");
            my.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Async state={my}>
            {(d) => (
                <div className="stack">
                    <div className="grid grid-4">
                        <StatCard icon="book" label="Books with me" value={`${d.loans.length} / ${d.policy.max_books}`} />
                        <StatCard icon="clock" label="Overdue" value={d.loans.filter((l) => l.days_overdue > 0).length} tone={d.loans.some((l) => l.days_overdue > 0) ? "danger" : ""} />
                        <StatCard icon="rupee" label="Unpaid fines" value={rupees(d.unpaidFinePaise + d.loans.reduce((a, l) => a + Number(l.accrued_fine_paise), 0))} hint="including fines still accruing" />
                        <StatCard icon="idcard" label={`Card ${d.card.card_no}`} value={d.card.status === "active" ? "Active" : "Suspended"} hint={`valid until ${fmtDate(d.card.valid_until)}`} />
                    </div>
                    <Card title="Books with me" flush>
                        <DataTable
                            rows={d.loans}
                            empty={<EmptyState icon="book" title="No books borrowed" />}
                            columns={[
                                { key: "title", label: "Book", render: (l) => <><strong>{l.title}</strong><div className="subtle">{l.accession_no}</div></> },
                                { key: "issued_at", label: "Issued", render: (l) => fmtDate(l.issued_at) },
                                { key: "due_date", label: "Due", render: (l) => (l.days_overdue > 0 ? <Badge tone="danger">{fmtDate(l.due_date)} · {l.days_overdue}d late</Badge> : fmtDate(l.due_date)) },
                                { key: "fine", label: "Fine so far", render: (l) => (Number(l.accrued_fine_paise) ? rupees(l.accrued_fine_paise) : "—") },
                                { key: "renew", label: "", render: (l) => <Button size="sm" disabled={l.renew_count >= d.policy.max_renewals || l.days_overdue > 0 || l.has_waitlist} title={l.has_waitlist ? "Someone has reserved this book" : ""} onClick={() => renew(l)}>Renew ({d.policy.max_renewals - l.renew_count} left)</Button> },
                            ]}
                        />
                    </Card>
                    <div className="grid grid-2">
                        <Card title="Reservations" flush>
                            <DataTable
                                rows={d.reservations}
                                empty={<EmptyState icon="clock" title="No reservations" />}
                                columns={[
                                    { key: "title", label: "Book" },
                                    { key: "status", label: "Status", render: (r) => (r.status === "ready" ? <Badge tone="success">Ready until {fmtDate(r.ready_until)}</Badge> : <Badge>#{r.queue_position} in queue</Badge>) },
                                    { key: "x", label: "", render: (r) => <Button size="sm" variant="ghost" onClick={() => cancel(r)}>Cancel</Button> },
                                ]}
                            />
                        </Card>
                        <Card title="Fines" flush>
                            <DataTable
                                rows={d.fines}
                                empty={<EmptyState icon="rupee" title="No fines" />}
                                columns={[
                                    { key: "title", label: "For", render: (f) => <>{f.title || f.kind}<div className="subtle">{f.days_overdue ? `${f.days_overdue} days late` : f.kind}</div></> },
                                    { key: "amount", label: "Amount", render: (f) => rupees(f.amount_paise) },
                                    { key: "status", label: "Status", render: (f) => <Badge tone={FINE_TONES[f.status]}>{f.status}</Badge> },
                                    {
                                        key: "pay",
                                        label: "",
                                        render: (f) =>
                                            f.status === "unpaid" && moduleEnabled("wallet") ? (
                                                <Button size="sm" icon="wallet" onClick={() => setPaying(f)}>
                                                    Pay
                                                </Button>
                                            ) : null,
                                    },
                                ]}
                            />
                            {d.unpaidFinePaise > 0 && (
                                <p className="subtle" style={{ padding: "10px 14px" }}>
                                    Pay from your campus wallet{moduleEnabled("wallet") ? "" : " (unavailable)"} or in cash at the library desk.
                                </p>
                            )}
                        </Card>
                        <PayFineModal fine={paying} onClose={() => setPaying(null)} onPaid={my.reload} />
                    </div>
                    <Card title="History" flush>
                        <DataTable
                            rows={d.history}
                            empty={<EmptyState icon="book" title="No past loans" />}
                            columns={[
                                { key: "title", label: "Book" },
                                { key: "issued_at", label: "Issued", render: (l) => fmtDate(l.issued_at) },
                                { key: "due_date", label: "Due", render: (l) => fmtDate(l.due_date) },
                                { key: "returned_at", label: "Returned", render: (l) => fmtDate(l.returned_at) },
                            ]}
                        />
                    </Card>
                </div>
            )}
        </Async>
    );
}

export default function LibraryPage() {
    const { can } = useAuth();
    const [tab, setTab] = useState("catalog");
    return (
        <>
            <PageHeader
                title="Library"
                subtitle="Search the catalog, reserve books and track your loans"
                actions={
                    <>
                        <Link to="/library/pass" className="btn btn-primary">
                            <Icon name="qr" /> My library pass
                        </Link>
                        {can("library.manage") && (
                            <>
                                <Link to="/library/desk" className="btn">
                                    <Icon name="camera" /> Desk
                                </Link>
                                <Link to="/library/manage" className="btn">
                                    <Icon name="settings" /> Manage
                                </Link>
                            </>
                        )}
                    </>
                }
            />
            <Tabs tabs={[{ value: "catalog", label: "Catalog" }, { value: "mine", label: "My books" }]} value={tab} onChange={setTab} />
            <div className="mt-2">{tab === "catalog" ? <Catalog /> : <MyBooks />}</div>
        </>
    );
}
