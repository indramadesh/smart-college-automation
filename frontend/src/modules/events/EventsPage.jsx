// Events hub: browse & register, my events, manage (organisers).
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useApi } from "../../hooks/useApi";
import { qs } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, DataTable, EmptyState, Input, PageHeader, Pagination, Select, StatusBadge, Tabs } from "../../components/ui";
import { fmtDateTime } from "../../utils/format";
import EventFormModal from "./EventFormModal";
import MyPassCard from "./MyPassCard";
import { CATEGORIES, EVENT_STATUS_TONE, REG_STATUS, categoryLabel, fmtCredits } from "./eventsConstants";

function EventCard({ e }) {
    const full = e.capacity && e.registered_count >= e.capacity;
    return (
        <Link to={`/events/${e.id}`} className="card" style={{ color: "inherit", textDecoration: "none" }}>
            <div className="card-body stack" style={{ gap: 8 }}>
                <div className="row between">
                    <Badge tone="primary">{categoryLabel(e.category)}</Badge>
                    {e.my_status ? (
                        <Badge tone={e.my_attended_at ? "info" : REG_STATUS[e.my_status]?.tone}>{e.my_attended_at ? "Attended" : REG_STATUS[e.my_status]?.label}</Badge>
                    ) : (
                        e.status !== "published" && <Badge tone={EVENT_STATUS_TONE[e.status]}>{e.status}</Badge>
                    )}
                </div>
                <h3>{e.title}</h3>
                <span className="muted">{e.organizer}</span>
                <div className="subtle">
                    <Icon name="clock" size={14} /> {fmtDateTime(e.start_at)}
                    {e.venue && ` · ${e.venue}`}
                </div>
                <div className="row subtle">
                    <span>
                        <Icon name="award" size={14} /> {fmtCredits(e.participation_credits)} credit(s)
                        {Number(e.winner_credits_1) > 0 && ` · winners +${fmtCredits(e.winner_credits_1)}`}
                    </span>
                    <span>
                        <Icon name="users" size={14} /> {e.registered_count}
                        {e.capacity ? `/${e.capacity}` : ""} {full && e.status === "published" ? "· full (waitlist)" : ""}
                    </span>
                </div>
            </div>
        </Link>
    );
}

function BrowseList({ view }) {
    const [category, setCategory] = useState("");
    const [when, setWhen] = useState(view === "mine" ? "" : "upcoming");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const list = useApi(`/events${qs({ view, category, status: when, search, page })}`, { paged: true });
    return (
        <div className="stack">
            <div className="row">
                <Input placeholder="Search events…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} style={{ maxWidth: 240 }} />
                <Select value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} placeholder="All categories" options={CATEGORIES} />
                <Select value={when} onChange={(e) => { setWhen(e.target.value); setPage(1); }} placeholder="Any time" options={[{ value: "upcoming", label: "Upcoming" }, { value: "past", label: "Past" }]} />
            </div>
            <Async state={list} empty={<Card><EmptyState icon="event" title={view === "mine" ? "You haven't registered for any events" : "No events found"}>Events published by departments and clubs appear here.</EmptyState></Card>}>
                {(rows) => (
                    <>
                        <div className="grid grid-3">
                            {rows.map((e) => (
                                <EventCard key={e.id} e={e} />
                            ))}
                        </div>
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
        </div>
    );
}

function ManageList({ onCreate }) {
    const navigate = useNavigate();
    const [status, setStatus] = useState("");
    const [page, setPage] = useState(1);
    const list = useApi(`/events${qs({ view: "manage", status, page })}`, { paged: true });
    return (
        <Card
            title="Events I manage"
            flush
            actions={
                <>
                    <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} placeholder="Any status" options={["draft", "published", "completed", "cancelled"].map((s) => ({ value: s, label: s }))} />
                    <Button variant="primary" icon="plus" onClick={onCreate}>
                        New event
                    </Button>
                </>
            }
        >
            <Async state={list}>
                {(rows) => (
                    <>
                        <DataTable
                            rows={rows}
                            onRowClick={(e) => navigate(`/events/${e.id}`)}
                            columns={[
                                { key: "title", label: "Event", render: (e) => <><strong>{e.title}</strong><div className="subtle">{categoryLabel(e.category)} · {e.organizer}</div></> },
                                { key: "start_at", label: "When", render: (e) => fmtDateTime(e.start_at) },
                                { key: "registered_count", label: "Registered", render: (e) => `${e.registered_count}${e.capacity ? `/${e.capacity}` : ""}${e.waitlist_count ? ` (+${e.waitlist_count} waiting)` : ""}` },
                                { key: "attended_count", label: "Attended" },
                                { key: "status", label: "Status", render: (e) => <StatusBadge status={e.status} /> },
                            ]}
                            empty={<EmptyState icon="event" title="No events yet" action={<Button variant="primary" icon="plus" onClick={onCreate}>Create an event</Button>} />}
                        />
                        <Pagination meta={list.meta} onPage={setPage} />
                    </>
                )}
            </Async>
        </Card>
    );
}

export default function EventsPage() {
    const { can, user } = useAuth();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const [creating, setCreating] = useState(false);
    const isStudent = !!user.student;
    const tabs = [
        { value: "browse", label: "Browse" },
        (isStudent || user.roles?.includes("parent")) && { value: "mine", label: isStudent ? "My events" : "My child's events" },
        can("events.manage") && { value: "manage", label: "Manage" },
    ].filter(Boolean);
    const tab = tabs.some((t) => t.value === params.get("tab")) ? params.get("tab") : can("events.manage") && !isStudent ? "manage" : "browse";
    return (
        <>
            <PageHeader
                title="Events"
                subtitle="Technical, cultural, sports and club events — participate to earn college credits"
                actions={
                    <>
                        {isStudent && (
                            <Button icon="qr" onClick={() => navigate("/events/checkin")}>
                                Scan event QR
                            </Button>
                        )}
                        <Button icon="award" onClick={() => navigate("/events/credits")}>
                            {isStudent ? "My credits" : "Credits"}
                        </Button>
                        <Button icon="chart" onClick={() => navigate("/events/leaderboard")}>
                            Leaderboard
                        </Button>
                        {can("events.reports") && (
                            <Button icon="chart" onClick={() => navigate("/events/reports")}>
                                Reports
                            </Button>
                        )}
                    </>
                }
            />
            <Tabs tabs={tabs} value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} />
            <div className="mt-1">
                {tab === "manage" ? (
                    <ManageList onCreate={() => setCreating(true)} />
                ) : isStudent && tab === "mine" ? (
                    <div className="grid" style={{ gridTemplateColumns: "minmax(0, 3fr) minmax(240px, 1fr)", alignItems: "start" }}>
                        <BrowseList key="mine" view="mine" />
                        <MyPassCard />
                    </div>
                ) : (
                    <BrowseList key={tab} view={tab} />
                )}
            </div>
            {creating && <EventFormModal onClose={() => setCreating(false)} onSaved={(e) => navigate(`/events/${e.id}`)} />}
        </>
    );
}
