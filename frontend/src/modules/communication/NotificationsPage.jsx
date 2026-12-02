import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Async, Badge, Button, Card, EmptyState, PageHeader, Pagination, Tabs } from "../../components/ui";
import { timeAgo } from "../../utils/format";

export default function NotificationsPage() {
    const navigate = useNavigate();
    const [unread, setUnread] = useState("");
    const [page, setPage] = useState(1);
    const list = useApi(`/communication/notifications${qs({ unread, page })}`, { paged: true });

    const open = async (n) => {
        if (!n.read_at) await api.post(`/communication/notifications/${n.id}/read`).catch(() => {});
        if (n.link) navigate(n.link);
        else list.reload();
    };

    return (
        <>
            <PageHeader
                title="Notifications"
                actions={<Button icon="check" onClick={() => api.post("/communication/notifications/read-all").then(list.reload)}>Mark all as read</Button>}
            />
            <Tabs value={unread} onChange={(v) => { setUnread(v); setPage(1); }} tabs={[{ value: "", label: "All" }, { value: "true", label: "Unread" }]} />
            <Card flush>
                <Async state={list}>
                    {(rows) =>
                        rows.length ? (
                            <>
                                <ul className="list">
                                    {rows.map((n) => (
                                        <li key={n.id} className={`list-item ${n.read_at ? "" : "unread"}`} style={{ cursor: "pointer" }} onClick={() => open(n)}>
                                            <Badge>{n.type}</Badge>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <strong>{n.title}</strong>
                                                {n.body && <div className="muted">{n.body}</div>}
                                            </div>
                                            <span className="subtle">{timeAgo(n.created_at)}</span>
                                        </li>
                                    ))}
                                </ul>
                                <Pagination meta={list.meta} onPage={setPage} />
                            </>
                        ) : (
                            <EmptyState icon="bell" title={unread ? "No unread notifications" : "No notifications yet"} />
                        )
                    }
                </Async>
            </Card>
        </>
    );
}
