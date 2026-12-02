// Librarian back office: reports, catalog & copies, loans, fines and member cards.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, download, qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, StatCard, Tabs, Textarea } from "../../components/ui";
import { fmtDate, fmtDateTime } from "../../utils/format";
import { COPY_TONES, FINE_TONES, rupees } from "./libUtils";

/* ---------------- Reports ---------------- */
function Reports() {
    const toast = useToast();
    const sum = useApi("/library/reports/summary");
    const overdue = useApi("/library/reports/overdue");
    const popular = useApi("/library/reports/popular");
    const issued = useApi("/library/reports/issued-today");
    const footfall = useApi("/library/reports/footfall");
    const [busy, setBusy] = useState(false);
    const remind = async () => {
        setBusy(true);
        try {
            const r = await api.post("/library/reminders/overdue");
            toast.success("Reminders sent", `${r.members} member(s) notified`);
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    const csv = (path, name) => download(`/library/reports/${path}?format=csv`, name);
    return (
        <div className="stack">
            <Async state={sum}>
                {(s) => (
                    <div className="grid grid-4">
                        <StatCard icon="book" label="Titles / copies" value={`${s.titles} / ${s.copies}`} hint={`${s.available} on shelf`} />
                        <StatCard icon="upload" label="Issued today" value={s.issued_today} hint={`${s.returned_today} returned · ${s.on_loan} on loan`} />
                        <StatCard icon="clock" label="Overdue" value={s.overdue} tone={s.overdue ? "danger" : ""} hint={`${s.open_reservations} reservations open`} />
                        <StatCard icon="users" label="Footfall today" value={s.footfall_today} hint={`Unpaid fines ${rupees(s.unpaid_fines_paise)} · collected this month ${rupees(s.collected_month_paise)}`} />
                    </div>
                )}
            </Async>
            <Card
                title="Overdue"
                actions={
                    <>
                        <Button size="sm" icon="bell" loading={busy} onClick={remind}>Send reminders</Button>
                        <Button size="sm" icon="download" onClick={() => csv("overdue", "library-overdue.csv")}>CSV</Button>
                    </>
                }
                flush
            >
                <Async state={overdue}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            empty={<EmptyState icon="check" title="Nothing overdue" />}
                            columns={[
                                { key: "full_name", label: "Member", render: (r) => <>{r.full_name}<div className="subtle">{r.card_no}</div></> },
                                { key: "title", label: "Book", render: (r) => <>{r.title}<div className="subtle">{r.accession_no}</div></> },
                                { key: "due_date", label: "Due", render: (r) => fmtDate(r.due_date) },
                                { key: "days_overdue", label: "Days late", render: (r) => <Badge tone="danger">{r.days_overdue}</Badge> },
                                { key: "fine", label: "Fine so far", render: (r) => rupees(r.accrued_fine_paise) },
                            ]}
                        />
                    )}
                </Async>
            </Card>
            <div className="grid grid-2">
                <Card title="Issued today" actions={<Button size="sm" icon="download" onClick={() => csv("issued-today", "library-issued-today.csv")}>CSV</Button>} flush>
                    <Async state={issued}>
                        {(rows) => (
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="book" title="Nothing issued today" />}
                                columns={[
                                    { key: "issued_at", label: "Time", render: (r) => fmtDateTime(r.issued_at) },
                                    { key: "title", label: "Book" },
                                    { key: "full_name", label: "Member" },
                                    { key: "due_date", label: "Due", render: (r) => fmtDate(r.due_date) },
                                ]}
                            />
                        )}
                    </Async>
                </Card>
                <Card title="Popular (90 days)" actions={<Button size="sm" icon="download" onClick={() => csv("popular", "library-popular.csv")}>CSV</Button>} flush>
                    <Async state={popular}>
                        {(rows) => (
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="chart" title="No loans yet" />}
                                columns={[
                                    { key: "title", label: "Book", render: (r) => <>{r.title}<div className="subtle">{r.authors}</div></> },
                                    { key: "category", label: "Category" },
                                    { key: "issues", label: "Issues" },
                                ]}
                            />
                        )}
                    </Async>
                </Card>
            </div>
            <Card title="Footfall (14 days)" actions={<Button size="sm" icon="download" onClick={() => csv("footfall", "library-footfall.csv")}>CSV</Button>} flush>
                <Async state={footfall}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            rowKey="day"
                            columns={[
                                { key: "day", label: "Date", render: (r) => fmtDate(r.day) },
                                { key: "entries", label: "Entries" },
                                { key: "unique_visitors", label: "Unique visitors" },
                            ]}
                        />
                    )}
                </Async>
            </Card>
        </div>
    );
}

/* ---------------- Catalog ---------------- */
const emptyBook = { title: "", authors: "", isbn: "", publisher: "", publishYear: "", category: "", shelfLocation: "", description: "", accessionNos: "" };

function BookForm({ book, onClose, onSaved }) {
    const toast = useToast();
    const [f, setF] = useState(() =>
        book
            ? { title: book.title, authors: book.authors || "", isbn: book.isbn || "", publisher: book.publisher || "", publishYear: book.publish_year || "", category: book.category || "", shelfLocation: book.shelf_location || "", description: book.description || "" }
            : emptyBook
    );
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
    const save = async () => {
        setBusy(true);
        try {
            const body = { ...f, publishYear: f.publishYear || undefined };
            if (book) {
                delete body.accessionNos;
                await api.patch(`/library/books/${book.id}`, body);
            } else {
                body.accessionNos = f.accessionNos.split(/[\s,]+/).filter(Boolean);
                await api.post("/library/books", body);
            }
            toast.success(book ? "Book updated" : "Book added");
            onSaved();
        } catch (e) {
            toast.apiError(e, "Could not save");
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            wide
            title={book ? "Edit book" : "Add book"}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!f.title.trim()} onClick={save}>Save</Button>
                </>
            }
        >
            <div className="form-grid">
                <Field label="Title" full>
                    <Input value={f.title} onChange={set("title")} />
                </Field>
                <Field label="Authors">
                    <Input value={f.authors} onChange={set("authors")} />
                </Field>
                <Field label="ISBN">
                    <Input value={f.isbn} onChange={set("isbn")} />
                </Field>
                <Field label="Publisher">
                    <Input value={f.publisher} onChange={set("publisher")} />
                </Field>
                <Field label="Year">
                    <Input type="number" value={f.publishYear} onChange={set("publishYear")} />
                </Field>
                <Field label="Category">
                    <Input value={f.category} onChange={set("category")} />
                </Field>
                <Field label="Shelf location">
                    <Input value={f.shelfLocation} onChange={set("shelfLocation")} />
                </Field>
                {!book && (
                    <Field label="Accession numbers of copies" hint="Separate with spaces or commas" full>
                        <Input value={f.accessionNos} onChange={set("accessionNos")} placeholder="ACC01001, ACC01002" />
                    </Field>
                )}
                <Field label="Description" full>
                    <Textarea rows={2} value={f.description} onChange={set("description")} />
                </Field>
            </div>
        </Modal>
    );
}

function BookAdmin({ bookId, onClose, onChanged }) {
    const toast = useToast();
    const book = useApi(`/library/books/${bookId}`);
    const [acc, setAcc] = useState("");
    const [editing, setEditing] = useState(false);
    const addCopies = async () => {
        try {
            await api.post(`/library/books/${bookId}/copies`, { accessionNos: acc.split(/[\s,]+/).filter(Boolean) });
            setAcc("");
            book.reload();
            onChanged();
        } catch (e) {
            toast.apiError(e, "Could not add copies");
        }
    };
    const setStatus = async (c, status) => {
        try {
            await api.patch(`/library/copies/${c.id}`, { status });
            book.reload();
            onChanged();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const remove = async () => {
        try {
            await api.del(`/library/books/${bookId}`);
            toast.success("Book withdrawn from the catalog");
            onChanged();
            onClose();
        } catch (e) {
            toast.apiError(e, "Could not delete");
        }
    };
    return (
        <Modal open wide title={book.data?.title || "Book"} onClose={onClose}>
            <Async state={book}>
                {(b) => (
                    <div className="stack">
                        <div className="row">
                            <Button size="sm" icon="edit" onClick={() => setEditing(true)}>Edit details</Button>
                            <Button size="sm" variant="danger" icon="trash" onClick={remove}>Withdraw title</Button>
                        </div>
                        <DataTable
                            rows={b.copies}
                            columns={[
                                { key: "accession_no", label: "Accession" },
                                { key: "status", label: "Status", render: (c) => <Badge tone={COPY_TONES[c.status]}>{c.status}</Badge> },
                                { key: "borrower", label: "With", render: (c) => (c.borrower ? `${c.borrower} · due ${fmtDate(c.due_date)}` : "—") },
                                {
                                    key: "act",
                                    label: "Change status",
                                    render: (c) =>
                                        !["issued", "reserved"].includes(c.status) && (
                                            <Select value="" onChange={(e) => e.target.value && setStatus(c, e.target.value)} placeholder="…" options={["available", "damaged", "lost", "withdrawn"].filter((s) => s !== c.status).map((s) => ({ value: s, label: s }))} />
                                        ),
                                },
                            ]}
                        />
                        {b.queue?.length > 0 && (
                            <div className="subtle">
                                Queue: {b.queue.map((q) => `${q.full_name} (${q.status})`).join(", ")}
                            </div>
                        )}
                        <div className="row">
                            <Input placeholder="New accession numbers" value={acc} onChange={(e) => setAcc(e.target.value)} style={{ flex: 1 }} />
                            <Button icon="plus" disabled={!acc.trim()} onClick={addCopies}>Add copies</Button>
                        </div>
                        {editing && <BookForm book={b} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); book.reload(); onChanged(); }} />}
                    </div>
                )}
            </Async>
        </Modal>
    );
}

function CatalogAdmin() {
    const [search, setSearch] = useState("");
    const [term, setTerm] = useState("");
    const [page, setPage] = useState(1);
    const [adding, setAdding] = useState(false);
    const [open, setOpen] = useState(null);
    const books = useApi(`/library/books${qs({ search: term, page })}`, { paged: true });
    return (
        <>
            <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setTerm(search); setPage(1); }}>
                <Input className="input grow" placeholder="Search title, author, ISBN or accession no." value={search} onChange={(e) => setSearch(e.target.value)} />
                <Button type="submit" icon="search">Search</Button>
                <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add book</Button>
            </form>
            <Card flush>
                <Async state={books}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={(b) => setOpen(b.id)}
                                empty={<EmptyState icon="book" title="No books" />}
                                columns={[
                                    { key: "title", label: "Title", render: (b) => <><strong>{b.title}</strong><div className="subtle">{b.authors}</div></> },
                                    { key: "isbn", label: "ISBN", render: (b) => b.isbn || "—" },
                                    { key: "category", label: "Category", render: (b) => b.category || "—" },
                                    { key: "shelf_location", label: "Shelf", render: (b) => b.shelf_location || "—" },
                                    { key: "copies", label: "Copies", render: (b) => `${b.available_copies} / ${b.total_copies}` },
                                    { key: "waitlist", label: "Queue", render: (b) => b.waitlist || "" },
                                ]}
                            />
                            <Pagination meta={books.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            {adding && <BookForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); books.reload(); }} />}
            {open && <BookAdmin bookId={open} onClose={() => setOpen(null)} onChanged={books.reload} />}
        </>
    );
}

/* ---------------- Loans ---------------- */
function Loans() {
    const [status, setStatus] = useState("open");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const loans = useApi(`/library/loans${qs({ status, search, page })}`, { paged: true });
    return (
        <>
            <div className="toolbar">
                <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={["open", "overdue", "returned", "all"].map((s) => ({ value: s, label: s }))} />
                <Input className="input grow" placeholder="Filter by title, member or accession" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <Card flush>
                <Async state={loans}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="book" title="No loans" />}
                                columns={[
                                    { key: "title", label: "Book", render: (l) => <>{l.title}<div className="subtle">{l.accession_no}</div></> },
                                    { key: "full_name", label: "Member", render: (l) => <>{l.full_name}<div className="subtle">{l.card_no}</div></> },
                                    { key: "issued_at", label: "Issued", render: (l) => fmtDate(l.issued_at) },
                                    { key: "due_date", label: "Due", render: (l) => (l.days_overdue > 0 ? <Badge tone="danger">{fmtDate(l.due_date)} · {l.days_overdue}d</Badge> : fmtDate(l.due_date)) },
                                    { key: "returned_at", label: "Returned", render: (l) => (l.returned_at ? fmtDate(l.returned_at) : "—") },
                                    { key: "renew_count", label: "Renewals" },
                                    { key: "fine", label: "Accrued fine", render: (l) => (Number(l.accrued_fine_paise) ? rupees(l.accrued_fine_paise) : "—") },
                                ]}
                            />
                            <Pagination meta={loans.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
        </>
    );
}

/* ---------------- Fines ---------------- */
function Fines() {
    const toast = useToast();
    const [status, setStatus] = useState("unpaid");
    const [page, setPage] = useState(1);
    const fines = useApi(`/library/fines${qs({ status, page })}`, { paged: true });
    const [waive, setWaive] = useState(null);
    const [reason, setReason] = useState("");
    const collect = async (f) => {
        try {
            await api.post(`/library/fines/${f.id}/pay`, { method: "cash" });
            toast.success("Cash collected", rupees(f.amount_paise));
            fines.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const doWaive = async () => {
        try {
            await api.post(`/library/fines/${waive.id}/waive`, { reason });
            toast.success("Fine waived");
            setWaive(null);
            setReason("");
            fines.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <>
            <div className="toolbar">
                <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={["unpaid", "paid", "waived", "all"].map((s) => ({ value: s, label: s }))} />
            </div>
            <Card flush>
                <Async state={fines}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                empty={<EmptyState icon="rupee" title="No fines" />}
                                columns={[
                                    { key: "created_at", label: "Date", render: (f) => fmtDate(f.created_at) },
                                    { key: "full_name", label: "Member" },
                                    { key: "title", label: "For", render: (f) => <>{f.title || f.kind}<div className="subtle">{f.days_overdue ? `${f.days_overdue} days late` : ""}</div></> },
                                    { key: "amount", label: "Amount", render: (f) => rupees(f.amount_paise) },
                                    { key: "status", label: "Status", render: (f) => <><Badge tone={FINE_TONES[f.status]}>{f.status}</Badge>{f.waive_reason && <div className="subtle">{f.waive_reason}</div>}{f.paid_method && <div className="subtle">{f.paid_method} · {fmtDate(f.paid_at)}</div>}</> },
                                    {
                                        key: "act",
                                        label: "",
                                        render: (f) =>
                                            f.status === "unpaid" && (
                                                <div className="row" style={{ gap: 4 }}>
                                                    <Button size="sm" variant="primary" onClick={() => collect(f)}>Collect cash</Button>
                                                    <Button size="sm" onClick={() => setWaive(f)}>Waive</Button>
                                                </div>
                                            ),
                                    },
                                ]}
                            />
                            <Pagination meta={fines.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <Modal
                open={!!waive}
                title={`Waive ${rupees(waive?.amount_paise)} for ${waive?.full_name}`}
                onClose={() => setWaive(null)}
                footer={
                    <>
                        <Button onClick={() => setWaive(null)}>Cancel</Button>
                        <Button variant="primary" disabled={reason.trim().length < 5} onClick={doWaive}>Waive</Button>
                    </>
                }
            >
                <Field label="Reason (audited)">
                    <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
            </Modal>
        </>
    );
}

/* ---------------- Members ---------------- */
function Members() {
    const toast = useToast();
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const members = useApi(`/library/members${qs({ search, page })}`, { paged: true });
    const [edit, setEdit] = useState(null);
    const issueCard = async (m) => {
        try {
            await api.post(`/library/members/${m.user_id}/card`);
            members.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const save = async () => {
        try {
            await api.patch(`/library/cards/${edit.card_id}`, { status: edit.status, statusReason: edit.status_reason || undefined, validUntil: edit.valid_until, memberType: edit.member_type });
            toast.success("Card updated");
            setEdit(null);
            members.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <>
            <div className="toolbar">
                <Input className="input grow" placeholder="Search name, email or card number" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <Card flush>
                <Async state={members}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                rowKey="user_id"
                                columns={[
                                    { key: "full_name", label: "Member", render: (m) => <>{m.full_name}<div className="subtle">{m.email}</div></> },
                                    { key: "card_no", label: "Card", render: (m) => m.card_no || "—" },
                                    { key: "member_type", label: "Type", render: (m) => m.member_type || "—" },
                                    { key: "valid_until", label: "Valid until", render: (m) => (m.valid_until ? fmtDate(m.valid_until) : "—") },
                                    { key: "status", label: "Status", render: (m) => (m.status ? <Badge tone={m.status === "active" ? "success" : "danger"}>{m.status}</Badge> : "—") },
                                    { key: "open_loans", label: "Loans" },
                                    { key: "fines", label: "Unpaid", render: (m) => (Number(m.unpaid_fine_paise) ? rupees(m.unpaid_fine_paise) : "—") },
                                    { key: "act", label: "", render: (m) => (m.card_id ? <Button size="sm" onClick={() => setEdit({ ...m, valid_until: m.valid_until?.slice(0, 10) })}>Edit card</Button> : <Button size="sm" icon="idcard" onClick={() => issueCard(m)}>Issue card</Button>) },
                                ]}
                            />
                            <Pagination meta={members.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <Modal
                open={!!edit}
                title={`Library card — ${edit?.full_name}`}
                onClose={() => setEdit(null)}
                footer={
                    <>
                        <Button onClick={() => setEdit(null)}>Cancel</Button>
                        <Button variant="primary" disabled={edit?.status === "suspended" && !edit?.status_reason} onClick={save}>Save</Button>
                    </>
                }
            >
                {edit && (
                    <div className="form-grid">
                        <Field label="Status">
                            <Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })} options={[{ value: "active", label: "Active" }, { value: "suspended", label: "Suspended" }]} />
                        </Field>
                        <Field label="Member type">
                            <Select value={edit.member_type} onChange={(e) => setEdit({ ...edit, member_type: e.target.value })} options={["student", "faculty", "staff"].map((s) => ({ value: s, label: s }))} />
                        </Field>
                        <Field label="Valid until">
                            <Input type="date" value={edit.valid_until || ""} onChange={(e) => setEdit({ ...edit, valid_until: e.target.value })} />
                        </Field>
                        {edit.status === "suspended" && (
                            <Field label="Reason" full>
                                <Input value={edit.status_reason || ""} onChange={(e) => setEdit({ ...edit, status_reason: e.target.value })} />
                            </Field>
                        )}
                    </div>
                )}
            </Modal>
        </>
    );
}

export default function LibraryManagePage() {
    const [tab, setTab] = useState("reports");
    return (
        <>
            <PageHeader
                back={<Link to="/library" className="subtle">← Library</Link>}
                title="Library management"
                actions={<Link to="/library/desk" className="btn btn-primary"><Icon name="camera" /> Open desk</Link>}
            />
            <Tabs
                tabs={[
                    { value: "reports", label: "Overview & reports" },
                    { value: "catalog", label: "Catalog" },
                    { value: "loans", label: "Loans" },
                    { value: "fines", label: "Fines" },
                    { value: "members", label: "Members & cards" },
                ]}
                value={tab}
                onChange={setTab}
            />
            <div className="mt-2">
                {tab === "reports" && <Reports />}
                {tab === "catalog" && <CatalogAdmin />}
                {tab === "loans" && <Loans />}
                {tab === "fines" && <Fines />}
                {tab === "members" && <Members />}
            </div>
        </>
    );
}
