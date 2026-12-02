import { useMemo, useState } from "react";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { api } from "../../services/api";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Tabs } from "../../components/ui";
import { DAYS, fmtDateTime, fmtTime } from "../../utils/format";

const todayDow = () => (new Date().getDay() === 0 ? 7 : new Date().getDay());

/** Phones: one day at a time, as a simple list. Defaults to today (or the first working day). */
function DayView({ periods, days, slots, onCell, show = {} }) {
    const [day, setDay] = useState(() => (days.includes(todayDow()) ? todayDow() : days[0]));
    const bySlot = useMemo(() => new Map(slots.map((s) => [`${s.day_of_week}:${s.period_id}`, s])), [slots]);
    return (
        <div>
            <div className="day-tabs" role="tablist" aria-label="Day">
                {days.map((d) => (
                    <button key={d} role="tab" aria-selected={d === day} className={`day-tab ${d === day ? "active" : ""} ${d === todayDow() ? "today" : ""}`} onClick={() => setDay(d)}>
                        {DAYS[d]}
                    </button>
                ))}
            </div>
            <div className="day-list">
                {periods.map((p) => {
                    if (p.is_break) {
                        return (
                            <div key={p.id} className="day-slot break">
                                <span className="time">{fmtTime(p.start_time)}</span> {p.label}
                            </div>
                        );
                    }
                    const s = bySlot.get(`${day}:${p.id}`);
                    const click = onCell ? () => onCell(day, p, s || null) : undefined;
                    return (
                        <div
                            key={p.id}
                            className={`day-slot ${s ? (s.subject_type === "lab" ? "lab" : "") : "free"}`}
                            onClick={click}
                            role={click ? "button" : undefined}
                            style={click ? { cursor: "pointer" } : undefined}
                        >
                            <span className="time">
                                {fmtTime(p.start_time)}–{fmtTime(p.end_time)}
                            </span>
                            {s ? (
                                <div style={{ minWidth: 0 }}>
                                    <b>{s.subject_code}</b> · {s.subject_name}
                                    <div className="subtle">
                                        {[show.section && s.section_label, show.faculty !== false && s.faculty_name, s.classroom_name].filter(Boolean).join(" · ")}
                                    </div>
                                </div>
                            ) : (
                                <span>{onCell ? "Free — tap to assign" : "Free"}</span>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/** Week grid on larger screens, one day at a time on phones. */
function TimetableGrid(props) {
    const phone = useIsPhone();
    return phone ? <DayView {...props} /> : <WeekGrid {...props} />;
}

/** Grid: rows = periods, columns = working days. */
function WeekGrid({ periods, days, slots, onCell, show = {} }) {
    const bySlot = useMemo(() => {
        const m = new Map();
        for (const s of slots) {
            const k = `${s.day_of_week}:${s.period_id}`;
            m.set(k, [...(m.get(k) || []), s]);
        }
        return m;
    }, [slots]);
    return (
        <div className="table-wrap">
            <table className="tt">
                <thead>
                    <tr>
                        <th className="period" />
                        {days.map((d) => (
                            <th key={d} className={d === todayDow() ? "today" : ""}>
                                {DAYS[d]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {periods.map((p) =>
                        p.is_break ? (
                            <tr key={p.id} className="break">
                                <td className="period">{fmtTime(p.start_time)}</td>
                                <td colSpan={days.length}>
                                    <div className="cell">{p.label}</div>
                                </td>
                            </tr>
                        ) : (
                            <tr key={p.id}>
                                <td className="period">
                                    <strong>{p.label}</strong>
                                    <div>
                                        {fmtTime(p.start_time)}–{fmtTime(p.end_time)}
                                    </div>
                                </td>
                                {days.map((d) => {
                                    const cell = bySlot.get(`${d}:${p.id}`) || [];
                                    const s = cell[0];
                                    return (
                                        <td key={d}>
                                            {s ? (
                                                <div className={`cell ${s.subject_type === "lab" ? "lab" : ""} ${onCell ? "editable" : ""}`} onClick={onCell ? () => onCell(d, p, s) : undefined} title={s.subject_name}>
                                                    <b>{s.subject_code}</b>
                                                    {show.section && <div>{s.section_label}</div>}
                                                    {show.faculty !== false && <div className="subtle">{s.faculty_name}</div>}
                                                    {s.classroom_name && <div className="subtle">{s.classroom_name}</div>}
                                                </div>
                                            ) : (
                                                <div className={`cell empty ${onCell ? "editable" : ""}`} onClick={onCell ? () => onCell(d, p, null) : undefined} />
                                            )}
                                        </td>
                                    );
                                })}
                            </tr>
                        )
                    )}
                </tbody>
            </table>
        </div>
    );
}

function useConfig() {
    const periods = useApi("/timetable/periods");
    const settings = useApi("/system/settings");
    return { periods, days: settings.data?.["timetable.working_days"] || [1, 2, 3, 4, 5, 6] };
}

function MyTimetable() {
    const { periods, days } = useConfig();
    const mine = useApi("/timetable/me");
    return (
        <Async state={mine}>
            {(t) =>
                t.slots.length ? (
                    <Card flush>
                        <div className="card-body">
                            <TimetableGrid periods={periods.data || []} days={days} slots={t.slots} show={{ section: t.kind === "faculty", faculty: t.kind !== "faculty" }} />
                        </div>
                    </Card>
                ) : (
                    <Card>
                        <EmptyState icon="timetable" title="No timetable yet">
                            {t.kind === "student" ? "Your class timetable has not been published yet." : "No classes are scheduled for you."}
                        </EmptyState>
                    </Card>
                )
            }
        </Async>
    );
}

function SlotModal({ target, sectionId, onClose, onSaved }) {
    const toast = useToast();
    const allocs = useApi(`/academics/allocations?sectionId=${sectionId}`);
    const rooms = useApi("/timetable/classrooms");
    const [subjectId, setSubjectId] = useState(target.slot?.subject_id || "");
    const [classroomId, setClassroomId] = useState(target.slot?.classroom_id || "");
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try {
            await api.put("/timetable/slots", {
                sectionId: Number(sectionId),
                dayOfWeek: target.day,
                periodId: target.period.id,
                subjectId: Number(subjectId),
                classroomId: classroomId ? Number(classroomId) : null,
            });
            toast.success("Slot saved");
            onSaved();
            onClose();
        } catch (err) {
            toast.apiError(err, "Cannot schedule");
        } finally {
            setBusy(false);
        }
    };
    const remove = async () => {
        setBusy(true);
        try {
            await api.del(`/timetable/slots/${target.slot.id}`);
            onSaved();
            onClose();
        } catch (err) {
            toast.apiError(err);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            title={`${DAYS[target.day]} · ${target.period.label}`}
            onClose={onClose}
            footer={
                <>
                    {target.slot && (
                        <Button variant="ghost" icon="trash" onClick={remove} disabled={busy} style={{ marginRight: "auto" }}>
                            Clear slot
                        </Button>
                    )}
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} disabled={!subjectId} onClick={save}>
                        Save
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Subject" hint="Faculty comes from the subject allocation. Conflicts are checked when saving.">
                    <Select
                        value={subjectId}
                        placeholder="Select…"
                        onChange={(e) => setSubjectId(e.target.value)}
                        options={(allocs.data || []).map((a) => ({ value: a.subject_id, label: `${a.subject_code} ${a.subject_name} — ${a.faculty_name}` }))}
                    />
                </Field>
                <Field label="Classroom">
                    <Select value={classroomId} placeholder="No room" onChange={(e) => setClassroomId(e.target.value)} options={(rooms.data || []).map((r) => ({ value: r.id, label: `${r.name} (${r.type}, ${r.capacity})` }))} />
                </Field>
            </div>
        </Modal>
    );
}

function TimetableEditor() {
    const toast = useToast();
    const { can } = useAuth();
    const { periods, days } = useConfig();
    const sections = useApi("/academics/sections");
    const [sectionId, setSectionId] = useState("");
    const tt = useApi(sectionId ? `/timetable/sections/${sectionId}` : null);
    const [editing, setEditing] = useState(null);
    const [issues, setIssues] = useState(null);
    const [confirmGen, setConfirmGen] = useState(false);
    const manage = can("timetable.manage");

    const validate = async () => {
        try {
            setIssues(await api.post("/timetable/validate", { sectionId: Number(sectionId) }));
        } catch (e) {
            toast.apiError(e);
        }
    };
    const togglePublish = async (published) => {
        try {
            if (published) await api.del(`/timetable/sections/${sectionId}/publish`);
            else await api.post(`/timetable/sections/${sectionId}/publish`);
            toast.success(published ? "Timetable unpublished" : "Timetable published", published ? "" : "Students and faculty have been notified.");
            tt.reload();
        } catch (e) {
            toast.apiError(e);
        }
    };

    return (
        <>
            <div className="toolbar">
                <Select
                    value={sectionId}
                    placeholder="Select section…"
                    onChange={(e) => {
                        setSectionId(e.target.value);
                        setIssues(null);
                    }}
                    options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))}
                />
                {sectionId && tt.data && (
                    <>
                        {tt.data.published ? <Badge tone="success">Published {fmtDateTime(tt.data.publishedAt)}</Badge> : <Badge tone="warning">Draft</Badge>}
                        <span className="grow" />
                        <Button icon="check" onClick={validate}>
                            Validate
                        </Button>
                        {manage && (
                            <>
                                <Button icon="sparkles" onClick={() => setConfirmGen(true)}>
                                    Auto-generate
                                </Button>
                                <Button variant={tt.data.published ? "" : "primary"} icon="send" onClick={() => togglePublish(tt.data.published)}>
                                    {tt.data.published ? "Unpublish" : "Publish"}
                                </Button>
                            </>
                        )}
                    </>
                )}
            </div>
            {issues && (
                <Card className="mb-2" title={issues.issues.length ? `${issues.issues.length} issue(s) found` : "No issues found"} actions={<Button size="sm" variant="ghost" icon="x" onClick={() => setIssues(null)} aria-label="Dismiss" />}>
                    {issues.issues.length ? (
                        <ul className="stack" style={{ gap: 6, paddingLeft: 0, listStyle: "none" }}>
                            {issues.issues.map((i, k) => (
                                <li key={k} className="row">
                                    <Badge tone={i.severity === "error" ? "danger" : i.severity === "warning" ? "warning" : "info"}>{i.severity}</Badge> {i.message}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="muted">Every subject has its weekly periods, and no faculty is overloaded.</p>
                    )}
                </Card>
            )}
            {!sectionId ? (
                <Card>
                    <EmptyState icon="timetable" title="Choose a section to view or edit its timetable" />
                </Card>
            ) : (
                <Async state={tt}>
                    {(t) => (
                        <Card flush>
                            <div className="card-body">
                                {manage && <p className="subtle mb-1">Click any cell to assign or change a class. Faculty and room clashes are blocked automatically.</p>}
                                <TimetableGrid periods={periods.data || []} days={days} slots={t.slots} onCell={manage ? (day, period, slot) => setEditing({ day, period, slot }) : undefined} />
                            </div>
                        </Card>
                    )}
                </Async>
            )}
            {editing && <SlotModal target={editing} sectionId={sectionId} onClose={() => setEditing(null)} onSaved={tt.reload} />}
            <ConfirmDialog
                open={confirmGen}
                title="Auto-generate timetable?"
                message="This clears the current timetable for this section and builds a new one from subject allocations, respecting faculty availability, workload limits, rooms and lab double-periods."
                confirmLabel="Generate"
                onClose={() => setConfirmGen(false)}
                onConfirm={async () => {
                    try {
                        const r = await api.post("/timetable/generate", { sectionId: Number(sectionId), clearExisting: true });
                        if (r.unplaced.length) toast.warning(`${r.placed} periods placed`, `Could not place: ${r.unplaced.map((u) => `${u.subject} (${u.missingPeriods})`).join(", ")}`);
                        else toast.success("Timetable generated", `${r.placed} periods placed with no conflicts.`);
                        if (r.warnings?.length) toast.info("Please check", r.warnings.join(" "));
                        tt.reload();
                    } catch (e) {
                        toast.apiError(e);
                    }
                }}
            />
        </>
    );
}

function ConfigTab() {
    const toast = useToast();
    const periods = useApi("/timetable/periods");
    const rooms = useApi("/timetable/classrooms");
    const [p, setP] = useState({ periodNo: "", label: "", startTime: "", endTime: "", isBreak: false });
    const [r, setR] = useState({ name: "", building: "", capacity: 60, type: "lecture" });
    const add = async (path, body, reload, reset) => {
        try {
            await api.post(path, body);
            reload();
            reset();
        } catch (e) {
            toast.apiError(e);
        }
    };
    const del = async (path, reload) => {
        try {
            await api.del(path);
            reload();
        } catch (e) {
            toast.apiError(e, "Cannot delete");
        }
    };
    return (
        <div className="grid grid-2">
            <Card title="Periods & breaks" flush>
                <Async state={periods}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            columns={[
                                { key: "period_no", label: "#" },
                                { key: "label", label: "Label", render: (x) => <>{x.label} {x.is_break && <Badge>break</Badge>}</> },
                                { key: "time", label: "Time", render: (x) => `${fmtTime(x.start_time)}–${fmtTime(x.end_time)}` },
                                { key: "x", label: "", render: (x) => <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => del(`/timetable/periods/${x.id}`, periods.reload)} /> },
                            ]}
                        />
                    )}
                </Async>
                <div className="card-body" style={{ borderTop: "1px solid var(--border)" }}>
                    <div className="form-grid">
                        <Field label="Order #"><Input type="number" value={p.periodNo} onChange={(e) => setP({ ...p, periodNo: e.target.value })} /></Field>
                        <Field label="Label"><Input value={p.label} onChange={(e) => setP({ ...p, label: e.target.value })} placeholder="Period 8 / Lunch" /></Field>
                        <Field label="Start"><Input type="time" value={p.startTime} onChange={(e) => setP({ ...p, startTime: e.target.value })} /></Field>
                        <Field label="End"><Input type="time" value={p.endTime} onChange={(e) => setP({ ...p, endTime: e.target.value })} /></Field>
                        <label className="checkbox"><input type="checkbox" checked={p.isBreak} onChange={(e) => setP({ ...p, isBreak: e.target.checked })} /> Break</label>
                        <Button icon="plus" onClick={() => add("/timetable/periods", { ...p, periodNo: Number(p.periodNo) }, periods.reload, () => setP({ periodNo: "", label: "", startTime: "", endTime: "", isBreak: false }))}>Add period</Button>
                    </div>
                </div>
            </Card>
            <Card title="Classrooms & labs" flush>
                <Async state={rooms}>
                    {(rows) => (
                        <DataTable
                            rows={rows}
                            columns={[
                                { key: "name", label: "Room" },
                                { key: "type", label: "Type", render: (x) => <Badge tone={x.type === "lab" ? "info" : ""}>{x.type}</Badge> },
                                { key: "capacity", label: "Capacity" },
                                { key: "building", label: "Building" },
                                { key: "x", label: "", render: (x) => <Button size="sm" variant="ghost" icon="trash" aria-label="Delete" onClick={() => del(`/timetable/classrooms/${x.id}`, rooms.reload)} /> },
                            ]}
                        />
                    )}
                </Async>
                <div className="card-body" style={{ borderTop: "1px solid var(--border)" }}>
                    <div className="form-grid">
                        <Field label="Name"><Input value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} /></Field>
                        <Field label="Building"><Input value={r.building} onChange={(e) => setR({ ...r, building: e.target.value })} /></Field>
                        <Field label="Capacity"><Input type="number" value={r.capacity} onChange={(e) => setR({ ...r, capacity: e.target.value })} /></Field>
                        <Field label="Type"><Select value={r.type} onChange={(e) => setR({ ...r, type: e.target.value })} options={["lecture", "lab", "seminar"].map((v) => ({ value: v, label: v }))} /></Field>
                        <Button icon="plus" onClick={() => add("/timetable/classrooms", { ...r, capacity: Number(r.capacity) }, rooms.reload, () => setR({ name: "", building: "", capacity: 60, type: "lecture" }))}>Add room</Button>
                    </div>
                </div>
            </Card>
        </div>
    );
}

export default function TimetablePage() {
    const { can, user, hasRole } = useAuth();
    const personal = !!(user.student || user.faculty || user.roles.includes("parent"));
    const canBrowse = can("timetable.manage") || hasRole("super_admin", "admin", "principal", "hod");
    const [tab, setTab] = useState(personal ? "mine" : "sections");
    const tabs = [
        ...(personal ? [{ value: "mine", label: "My timetable" }] : []),
        ...(canBrowse ? [{ value: "sections", label: "Section timetables" }] : []),
        ...(can("timetable.manage") ? [{ value: "config", label: "Periods & rooms" }] : []),
    ];
    return (
        <>
            <PageHeader title="Timetable" subtitle={personal && !canBrowse ? "Your weekly class schedule" : "Weekly schedules with automatic conflict detection"} />
            {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
            {tab === "mine" && <MyTimetable />}
            {tab === "sections" && <TimetableEditor />}
            {tab === "config" && <ConfigTab />}
        </>
    );
}
