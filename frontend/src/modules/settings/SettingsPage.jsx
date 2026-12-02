import { useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api, qs } from "../../services/api";
import { Async, Badge, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, StatCard, Tabs } from "../../components/ui";
import { DAYS, fmtDateTime } from "../../utils/format";

function ModulesTab() {
    const { can, reloadProfile } = useAuth();
    const toast = useToast();
    const mods = useApi("/system/modules");
    const toggle = async (m) => {
        try {
            await api.patch(`/system/modules/${m.key}`, { enabled: !m.enabled });
            toast.success(`${m.name} ${m.enabled ? "disabled" : "enabled"}`);
            mods.reload();
            reloadProfile();
        } catch (e) {
            toast.apiError(e);
        }
    };
    return (
        <Card flush>
            <Async state={mods}>
                {(rows) => (
                    <DataTable
                        rowKey="key"
                        rows={rows}
                        columns={[
                            { key: "name", label: "Module", render: (m) => <><strong>{m.name}</strong><div className="subtle">{m.description}</div></> },
                            { key: "version", label: "Version", render: (m) => (m.is_installed ? <span className="mono subtle">v{m.version}</span> : "—") },
                            {
                                key: "state",
                                label: "Status",
                                render: (m) =>
                                    !m.is_installed ? <Badge>planned</Badge> : m.is_core ? <Badge tone="primary">core</Badge> : m.enabled ? <Badge tone="success">enabled</Badge> : <Badge tone="danger">disabled</Badge>,
                            },
                            {
                                key: "act",
                                label: "",
                                className: "right",
                                render: (m) =>
                                    m.is_installed && !m.is_core && can("system.modules") ? (
                                        <Button size="sm" variant={m.enabled ? "" : "primary"} onClick={() => toggle(m)}>
                                            {m.enabled ? "Disable" : "Enable"}
                                        </Button>
                                    ) : null,
                            },
                        ]}
                    />
                )}
            </Async>
        </Card>
    );
}

function SettingsTab() {
    const state = useApi("/system/settings");
    return <Async state={state}>{(data) => <SettingsForm initial={data} />}</Async>;
}

function SettingsForm({ initial }) {
    const toast = useToast();
    const [f, setF] = useState(initial);
    const [busy, setBusy] = useState(false);
    const set = (k, v) => setF({ ...f, [k]: v });
    const save = async () => {
        setBusy(true);
        try {
            const body = {
                ...f,
                "attendance.threshold_percent": Number(f["attendance.threshold_percent"]),
                "attendance.face_distance_threshold": Number(f["attendance.face_distance_threshold"]),
                "attendance.session_minutes": Number(f["attendance.session_minutes"]),
                "attendance.qr_rotate_seconds": Number(f["attendance.qr_rotate_seconds"]),
                "attendance.scan_ticket_seconds": Number(f["attendance.scan_ticket_seconds"]),
            };
            setF(await api.put("/system/settings", body));
            toast.success("Settings saved");
        } catch (e) {
            toast.apiError(e);
        } finally {
            setBusy(false);
        }
    };
    const days = f["timetable.working_days"] || [];
    return (
        <div className="stack">
            <Card title="Institution">
                <Field label="Institution name">
                    <Input value={f["institution.name"]} onChange={(e) => set("institution.name", e.target.value)} />
                </Field>
            </Card>
            <Card title="Attendance">
                <div className="form-grid">
                    <Field label="Minimum attendance %" hint="Students below this get shortage alerts">
                        <Input type="number" min={0} max={100} value={f["attendance.threshold_percent"]} onChange={(e) => set("attendance.threshold_percent", e.target.value)} />
                    </Field>
                    <Field label="Default session length (minutes)">
                        <Input type="number" min={1} max={180} value={f["attendance.session_minutes"]} onChange={(e) => set("attendance.session_minutes", e.target.value)} />
                    </Field>
                    <Field label="QR rotation (seconds)" hint="Shorter = harder to share screenshots">
                        <Input type="number" min={5} max={300} value={f["attendance.qr_rotate_seconds"]} onChange={(e) => set("attendance.qr_rotate_seconds", e.target.value)} />
                    </Field>
                    <Field label="Face match threshold" hint="Distance 0.3–0.8. Lower is stricter (fewer false accepts, more retries).">
                        <Input type="number" step="0.01" min={0.3} max={0.8} value={f["attendance.face_distance_threshold"]} onChange={(e) => set("attendance.face_distance_threshold", e.target.value)} />
                    </Field>
                    <Field label="Time to complete face check after scan (seconds)">
                        <Input type="number" min={30} max={600} value={f["attendance.scan_ticket_seconds"]} onChange={(e) => set("attendance.scan_ticket_seconds", e.target.value)} />
                    </Field>
                    <label className="checkbox">
                        <input type="checkbox" checked={!!f["attendance.require_face"]} onChange={(e) => set("attendance.require_face", e.target.checked)} />
                        <span>Require face verification by default</span>
                    </label>
                </div>
            </Card>
            <Card title="Timetable">
                <Field label="Working days">
                    <div className="row">
                        {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                            <label key={d} className="checkbox">
                                <input
                                    type="checkbox"
                                    checked={days.includes(d)}
                                    onChange={(e) => set("timetable.working_days", e.target.checked ? [...days, d].sort() : days.filter((x) => x !== d))}
                                />
                                {DAYS[d]}
                            </label>
                        ))}
                    </div>
                </Field>
            </Card>
            <div>
                <Button variant="primary" loading={busy} onClick={save}>
                    Save settings
                </Button>
            </div>
        </div>
    );
}

function AuditTab() {
    const [filters, setFilters] = useState({ action: "", entity: "" });
    const [page, setPage] = useState(1);
    const [detail, setDetail] = useState(null);
    const logs = useApi(`/system/audit-logs${qs({ ...filters, page })}`, { paged: true });
    return (
        <>
            <div className="toolbar">
                <Input placeholder="Action contains… (e.g. attendance)" value={filters.action} onChange={(e) => { setFilters({ ...filters, action: e.target.value }); setPage(1); }} />
                <Input placeholder="Entity (e.g. student)" value={filters.entity} onChange={(e) => { setFilters({ ...filters, entity: e.target.value }); setPage(1); }} />
            </div>
            <Card flush>
                <Async state={logs}>
                    {(rows) => (
                        <>
                            <DataTable
                                rows={rows}
                                onRowClick={setDetail}
                                empty={<EmptyState title="No audit entries" />}
                                columns={[
                                    { key: "created_at", label: "When", render: (r) => fmtDateTime(r.created_at) },
                                    { key: "user_name", label: "User", render: (r) => r.user_name || <span className="subtle">system</span> },
                                    { key: "action", label: "Action", render: (r) => <code>{r.action}</code> },
                                    { key: "entity", label: "Entity", render: (r) => `${r.entity}${r.entity_id ? ` #${r.entity_id}` : ""}` },
                                    { key: "ip", label: "IP", render: (r) => <span className="subtle">{r.ip}</span> },
                                ]}
                            />
                            <Pagination meta={logs.meta} onPage={setPage} />
                        </>
                    )}
                </Async>
            </Card>
            <Modal open={!!detail} wide title={detail?.action} onClose={() => setDetail(null)}>
                {detail && (
                    <div className="grid grid-2">
                        <div>
                            <h3 className="mb-1">Before</h3>
                            <pre className="card card-body" style={{ overflow: "auto", fontSize: 12, margin: 0 }}>{JSON.stringify(detail.before_data, null, 2) || "—"}</pre>
                        </div>
                        <div>
                            <h3 className="mb-1">After</h3>
                            <pre className="card card-body" style={{ overflow: "auto", fontSize: 12, margin: 0 }}>{JSON.stringify(detail.after_data, null, 2) || "—"}</pre>
                        </div>
                    </div>
                )}
            </Modal>
        </>
    );
}

function HealthTab() {
    const h = useApi("/system/health");
    return (
        <Async state={h}>
            {(d) => (
                <div className="stack">
                    <div className="grid grid-4">
                        <StatCard icon="check" tone="success" label="API status" value={d.status.toUpperCase()} hint={`v${d.version}`} />
                        <StatCard icon="clock" label="Uptime" value={`${Math.floor(d.uptimeSeconds / 3600)}h ${Math.floor((d.uptimeSeconds % 3600) / 60)}m`} />
                        <StatCard icon="layers" label="DB latency" value={`${d.dbLatencyMs} ms`} hint={`pool ${d.dbPool.total} / idle ${d.dbPool.idle}`} />
                        <StatCard icon="chart" label="Memory" value={`${d.memoryMb} MB`} />
                    </div>
                    <div className="grid grid-3">
                        <StatCard icon="users" label="Active users" value={d.active_users} />
                        <StatCard icon="lock" label="Signed-in sessions" value={d.active_sessions} />
                        <StatCard icon="alert" tone={d.failed_logins_24h > 20 ? "warning" : ""} label="Failed logins (24h)" value={d.failed_logins_24h} />
                    </div>
                    <p className="subtle">Schema version: {d.schema_version}</p>
                </div>
            )}
        </Async>
    );
}

export default function SettingsPage() {
    const { can } = useAuth();
    const tabs = [
        ...(can("system.modules") ? [{ value: "modules", label: "Modules" }] : []),
        ...(can("system.settings") ? [{ value: "settings", label: "Configuration" }] : []),
        ...(can("audit.read") ? [{ value: "audit", label: "Audit log" }] : []),
        ...(can("system.modules") ? [{ value: "health", label: "System health" }] : []),
    ];
    const [tab, setTab] = useState(tabs[0]?.value);
    return (
        <>
            <PageHeader title="Settings" subtitle="Modules, institution configuration, audit trail and system health" />
            <Tabs tabs={tabs} value={tab} onChange={setTab} />
            {tab === "modules" && <ModulesTab />}
            {tab === "settings" && <SettingsTab />}
            {tab === "audit" && <AuditTab />}
            {tab === "health" && <HealthTab />}
        </>
    );
}
