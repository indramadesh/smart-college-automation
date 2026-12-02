// Create / edit an event.
import { useState } from "react";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Button, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { CATEGORIES, toLocalInput } from "./eventsConstants";

const fromEvent = (e) => ({
    title: e?.title || "",
    description: e?.description || "",
    category: e?.category || "technical",
    organizer: e?.organizer || "",
    departmentId: e?.department_id ? String(e.department_id) : "",
    coordinatorUserId: e?.coordinator_user_id ? String(e.coordinator_user_id) : "",
    venue: e?.venue || "",
    startAt: toLocalInput(e?.start_at),
    endAt: toLocalInput(e?.end_at),
    registrationDeadline: toLocalInput(e?.registration_deadline),
    capacity: e?.capacity ? String(e.capacity) : "",
    audience: e?.audience || "all",
    audienceDepartmentId: e?.audience_department_id ? String(e.audience_department_id) : "",
    audienceCourseId: e?.audience_course_id ? String(e.audience_course_id) : "",
    participationCredits: e ? String(Number(e.participation_credits)) : "1",
    winnerCredits1: e ? String(Number(e.winner_credits_1)) : "0",
    winnerCredits2: e ? String(Number(e.winner_credits_2)) : "0",
    winnerCredits3: e ? String(Number(e.winner_credits_3)) : "0",
});

export default function EventFormModal({ event, onClose, onSaved }) {
    const toast = useToast();
    const meta = useApi("/events/meta");
    const [f, setF] = useState(() => fromEvent(event));
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
    const isNew = !event;

    const save = async (publish) => {
        setBusy(true);
        try {
            const num = (v) => (v === "" ? 0 : Number(v));
            const body = {
                title: f.title,
                description: f.description || null,
                category: f.category,
                organizer: f.organizer,
                departmentId: f.departmentId ? Number(f.departmentId) : null,
                coordinatorUserId: f.coordinatorUserId ? Number(f.coordinatorUserId) : null,
                venue: f.venue || null,
                startAt: new Date(f.startAt).toISOString(),
                endAt: new Date(f.endAt).toISOString(),
                registrationDeadline: f.registrationDeadline ? new Date(f.registrationDeadline).toISOString() : null,
                capacity: f.capacity ? Number(f.capacity) : null,
                audience: f.audience,
                audienceDepartmentId: f.audience === "department" ? Number(f.audienceDepartmentId) || null : null,
                audienceCourseId: f.audience === "course" ? Number(f.audienceCourseId) || null : null,
                participationCredits: num(f.participationCredits),
                winnerCredits1: num(f.winnerCredits1),
                winnerCredits2: num(f.winnerCredits2),
                winnerCredits3: num(f.winnerCredits3),
            };
            const saved = isNew ? await api.post("/events", { ...body, publish }) : await api.put(`/events/${event.id}`, body);
            toast.success(isNew ? (publish ? "Event published" : "Draft saved") : "Event updated", isNew && publish ? "Students in the audience have been notified." : undefined);
            onSaved(saved);
        } catch (e) {
            toast.apiError(e, "Could not save event");
        } finally {
            setBusy(false);
        }
    };

    const m = meta.data || { departments: [], courses: [], coordinators: [] };
    const valid = f.title.trim() && f.organizer.trim() && f.startAt && f.endAt;
    return (
        <Modal
            open
            wide
            title={isNew ? "New event" : `Edit: ${event.title}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    {isNew && (
                        <Button loading={busy} disabled={!valid} onClick={() => save(false)}>
                            Save draft
                        </Button>
                    )}
                    <Button variant="primary" loading={busy} disabled={!valid} onClick={() => save(true)}>
                        {isNew ? "Publish" : "Save changes"}
                    </Button>
                </>
            }
        >
            <div className="form-grid">
                <Field label="Title" full>
                    <Input value={f.title} onChange={set("title")} maxLength={200} />
                </Field>
                <Field label="Category">
                    <Select value={f.category} onChange={set("category")} options={CATEGORIES} />
                </Field>
                <Field label="Organizer" hint="Department, club or committee name">
                    <Input value={f.organizer} onChange={set("organizer")} maxLength={200} />
                </Field>
                <Field label="Organising department" hint="Its HOD can also manage the event">
                    <Select value={f.departmentId} onChange={set("departmentId")} placeholder="None (institution-wide)" options={m.departments.map((d) => ({ value: d.id, label: `${d.code} — ${d.name}` }))} />
                </Field>
                <Field label="Coordinator">
                    <Select value={f.coordinatorUserId} onChange={set("coordinatorUserId")} placeholder="Me" options={m.coordinators.map((u) => ({ value: u.id, label: u.full_name }))} />
                </Field>
                <Field label="Venue">
                    <Input value={f.venue} onChange={set("venue")} maxLength={200} />
                </Field>
                <Field label="Capacity" hint="Leave empty for unlimited; extra registrations join the waitlist">
                    <Input type="number" min="1" value={f.capacity} onChange={set("capacity")} />
                </Field>
                <Field label="Starts">
                    <Input type="datetime-local" value={f.startAt} onChange={set("startAt")} />
                </Field>
                <Field label="Ends">
                    <Input type="datetime-local" value={f.endAt} onChange={set("endAt")} />
                </Field>
                <Field label="Registration closes" hint="Defaults to the start time">
                    <Input type="datetime-local" value={f.registrationDeadline} onChange={set("registrationDeadline")} />
                </Field>
                <Field label="Open to">
                    <Select value={f.audience} onChange={set("audience")} options={[{ value: "all", label: "All students" }, { value: "department", label: "One department" }, { value: "course", label: "One course" }]} />
                </Field>
                {f.audience === "department" && (
                    <Field label="Department">
                        <Select value={f.audienceDepartmentId} onChange={set("audienceDepartmentId")} placeholder="Choose…" options={m.departments.map((d) => ({ value: d.id, label: d.code }))} />
                    </Field>
                )}
                {f.audience === "course" && (
                    <Field label="Course">
                        <Select value={f.audienceCourseId} onChange={set("audienceCourseId")} placeholder="Choose…" options={m.courses.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }))} />
                    </Field>
                )}
                <Field label="Participation credits" hint="Awarded to everyone who checks in">
                    <Input type="number" min="0" max="100" step="0.25" value={f.participationCredits} onChange={set("participationCredits")} />
                </Field>
                <Field label="Winner credits (1st / 2nd / 3rd)" hint="Added on top of participation credits">
                    <div className="row">
                        <Input type="number" min="0" step="0.25" value={f.winnerCredits1} onChange={set("winnerCredits1")} aria-label="1st place credits" />
                        <Input type="number" min="0" step="0.25" value={f.winnerCredits2} onChange={set("winnerCredits2")} aria-label="2nd place credits" />
                        <Input type="number" min="0" step="0.25" value={f.winnerCredits3} onChange={set("winnerCredits3")} aria-label="3rd place credits" />
                    </div>
                </Field>
                <Field label="Description" full>
                    <Textarea rows={4} value={f.description} onChange={set("description")} maxLength={5000} />
                </Field>
            </div>
        </Modal>
    );
}
