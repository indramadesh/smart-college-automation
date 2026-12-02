// Top students by college credits (name + section only).
import { useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { qs } from "../../services/api";
import { Async, Badge, Card, DataTable, EmptyState, PageHeader, Select } from "../../components/ui";
import { fmtCredits } from "./eventsConstants";

export default function LeaderboardPage() {
    const [departmentId, setDepartmentId] = useState("");
    const depts = useApi("/events/departments");
    const board = useApi(`/events/leaderboard${qs({ departmentId, limit: 50 })}`);
    const deptOptions = Array.isArray(depts.data) ? depts.data.map((d) => ({ value: d.id, label: d.code })) : [];
    return (
        <>
            <PageHeader
                title="Credits leaderboard"
                subtitle="Students with the most college credits from events and activities"
                back={
                    <Link to="/events" className="subtle">
                        ← Events
                    </Link>
                }
            />
            <Card title="Top students" flush actions={deptOptions.length > 0 && <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} placeholder="All departments" options={deptOptions} />}>
                <Async state={board}>
                    {(rows) => (
                        <DataTable
                            rowKey="rank_key"
                            rows={rows.map((r, i) => ({ ...r, rank_key: `${r.rank}-${i}` }))}
                            columns={[
                                { key: "rank", label: "#", render: (r) => (r.rank <= 3 ? <Badge tone="warning">{r.rank}</Badge> : r.rank) },
                                { key: "full_name", label: "Student", render: (r) => <>{r.full_name} {r.is_me && <Badge tone="primary">You</Badge>}</> },
                                { key: "section_label", label: "Section" },
                                { key: "credits", label: "Credits", className: "right", render: (r) => <strong>{fmtCredits(r.credits)}</strong> },
                            ]}
                            empty={<EmptyState icon="award" title="No credits awarded yet" />}
                        />
                    )}
                </Async>
            </Card>
        </>
    );
}
