// Faculty live session: rotating QR (refreshes each window), live roster via websocket, manual fallback.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { getSocket } from "../../services/socket";
import Icon from "../../components/Icon";
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, Field, Input, Modal, PageHeader, Progress, Select, StatCard, StatusBadge, Textarea } from "../../components/ui";
import { fmtDateTime, timeAgo } from "../../utils/format";

function useCountdown(until) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, []);
    const s = Math.max(0, Math.round((new Date(until) - now) / 1000));
    return { seconds: s, label: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` };
}

function QrPanel({ sessionId, expiresAt, onEnded }) {
    const [qr, setQr] = useState(null);
    const [left, setLeft] = useState(0);
    const [full, setFull] = useState(false);
    const remaining = useCountdown(expiresAt);

    // Poll loop: fetch the code, then fetch the next one just as the current window ends.
    useEffect(() => {
        let timer;
        let cancelled = false;
        const next = async () => {
            try {
                const d = await api.get(`/attendance/sessions/${sessionId}/qr`);
                if (cancelled) return;
                setQr(d);
                setLeft(d.secondsLeft);
                timer = setTimeout(next, Math.max(1, d.secondsLeft) * 1000 + 150);
            } catch (err) {
                if (cancelled) return;
                if (err.code === "SESSION_CLOSED") onEnded();
                else timer = setTimeout(next, 3000);
            }
        };
        next();
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [sessionId, onEnded]);

    useEffect(() => {
        const t = setInterval(() => setLeft((l) => Math.max(0, l - 1)), 1000);
        return () => clearInterval(t);
    }, []);

    if (!qr) return <div className="qr-stage"><span className="spinner" /></div>;
    const pct = qr.rotateSeconds ? (left / qr.rotateSeconds) * 100 : 0;
    return (
        <>
            <div className="qr-stage">
                <img src={qr.image} alt="Attendance QR code" />
                <div style={{ width: "min(420px, 100%)" }}>
                    <Progress value={pct} />
                </div>
                <div className="row" style={{ justifyContent: "center" }}>
                    <span className="subtle">New code in {left}s</span>·<span className="subtle">Session closes in <strong className="countdown-ring">{remaining.label}</strong></span>
                </div>
                <Button icon="maximize" onClick={() => setFull(true)}>
                    Full screen for projector
                </Button>
            </div>
            {full && (
                <div className="qr-fullscreen" onClick={() => setFull(false)}>
                    <h1 style={{ color: "#111" }}>Scan to mark attendance</h1>
                    <img src={qr.image} alt="Attendance QR code" />
                    <div style={{ fontSize: 18 }}>
                        New code in {left}s · closes in {remaining.label} · click to exit
                    </div>
                </div>
            )}
        </>
    );
}

function ManualMarkModal({ student, sessionId, onClose, onDone }) {
    const toast = useToast();
    const [status, setStatus] = useState("present");
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    if (!student) return null;
    const save = async () => {
        setBusy(true);
        try {
            if (student.record_id && student.closed) {
                await api.patch(`/attendance/records/${student.record_id}`, { status, reason });
            } else {
                await api.post(`/attendance/sessions/${sessionId}/mark`, { studentId: student.student_id, status, reason: reason || undefined });
            }
            toast.success("Attendance updated", `${student.full_name}: ${status}`);
            onDone();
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
            title={`${student.closed ? "Correct" : "Mark"} attendance — ${student.full_name}`}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button variant="primary" loading={busy} onClick={save} disabled={student.closed && reason.trim().length < 3}>
                        Save
                    </Button>
                </>
            }
        >
            <div className="stack">
                <Field label="Status">
                    <Select value={status} onChange={(e) => setStatus(e.target.value)} options={["present", "late", "absent", "excused"].map((v) => ({ value: v, label: v }))} />
                </Field>
                <Field label={`Reason${student.closed ? " (required, recorded in audit log)" : ""}`}>
                    <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Camera failure, medical certificate…" />
                </Field>
            </div>
        </Modal>
    );
}

export default function LiveSessionPage() {
    const { id } = useParams();
    const { can } = useAuth();
    const toast = useToast();
    const state = useApi(`/attendance/sessions/${id}`);
    const [marking, setMarking] = useState(null);
    const [confirmClose, setConfirmClose] = useState(false);
    const [discarding, setDiscarding] = useState(false);
    const [discardReason, setDiscardReason] = useState("");
    const navigate = useNavigate();
    const { reload } = state;

    // Live updates
    useEffect(() => {
        const socket = getSocket();
        const watch = () => socket.emit("session:watch", Number(id));
        watch();
        socket.on("connect", watch);
        const onMarked = () => reload();
        socket.on("attendance:marked", onMarked);
        socket.on("attendance:closed", onMarked);
        return () => {
            socket.emit("session:unwatch", Number(id));
            socket.off("connect", watch);
            socket.off("attendance:marked", onMarked);
            socket.off("attendance:closed", onMarked);
        };
    }, [id, reload]);

    const ended = useCallback(() => reload(), [reload]);

    return (
        <Async state={state}>
            {({ session, roster, failedAttempts }) => {
                const active = session.status === "active" && new Date(session.expires_at) > new Date();
                const present = roster.filter((r) => r.status === "present" || r.status === "late").length;
                const manage = can("attendance.session_manage");
                return (
                    <>
                        <PageHeader
                            back={<Link to="/attendance" className="subtle">← Sessions</Link>}
                            title={`${session.subject_code} · ${session.subject_name}`}
                            subtitle={`${session.section_label} · ${session.faculty_name} · started ${fmtDateTime(session.started_at)}${session.topic ? ` · ${session.topic}` : ""}`}
                            actions={
                                <>
                                    <StatusBadge status={active ? "active" : "closed"} />
                                    {manage && (active || (session.closed_at && new Date() - new Date(session.closed_at) < 30 * 60000)) && (
                                        <Button variant="ghost" icon="trash" onClick={() => setDiscarding(true)} title="Started by mistake? Remove this session without marking anyone absent">
                                            Discard
                                        </Button>
                                    )}
                                    {active && manage && (
                                        <Button variant="danger" icon="x" onClick={() => setConfirmClose(true)}>
                                            End session
                                        </Button>
                                    )}
                                </>
                            }
                        />
                        <div className="grid grid-4 mb-2">
                            <StatCard icon="check" tone="success" label="Present" value={present} />
                            <StatCard icon="students" label="Enrolled" value={session.enrolled} />
                            <StatCard icon="chart" label="Attendance" value={session.enrolled ? `${Math.round((present / session.enrolled) * 100)}%` : "—"} />
                            <StatCard icon="shield" tone={failedAttempts.length ? "warning" : ""} label="Failed attempts" value={failedAttempts.length} />
                        </div>
                        <div className="grid grid-2">
                            {active && manage ? (
                                <Card title="Show this QR code to the class">
                                    <QrPanel sessionId={session.id} expiresAt={session.expires_at} onEnded={ended} />
                                    {!session.require_face && <div className="alert warning">Face verification is off for this session.</div>}
                                </Card>
                            ) : (
                                <Card title="Session summary">
                                    <p className="muted">
                                        {active ? "This session is running." : `Closed ${fmtDateTime(session.closed_at || session.expires_at)}. Students who did not mark were recorded as absent.`}
                                    </p>
                                    {failedAttempts.length > 0 && (
                                        <>
                                            <h3 className="mt-2 mb-1">Failed verification attempts</h3>
                                            <ul className="list">
                                                {failedAttempts.map((a, i) => (
                                                    <li key={i} className="list-item">
                                                        <div style={{ flex: 1 }}>
                                                            <strong>{a.full_name}</strong> <span className="subtle">{a.student_code}</span>
                                                            <div className="subtle">
                                                                {a.stage}: {a.reason.replace(/_/g, " ")}
                                                                {a.distance ? ` (distance ${a.distance})` : ""} · {timeAgo(a.created_at)}
                                                            </div>
                                                        </div>
                                                    </li>
                                                ))}
                                            </ul>
                                        </>
                                    )}
                                </Card>
                            )}
                            <Card title={`Roster (${roster.length})`} flush actions={<Button size="sm" icon="refresh" onClick={reload} aria-label="Refresh roster" />}>
                                <div style={{ maxHeight: 560, overflowY: "auto" }}>
                                    <DataTable
                                        rowKey="student_id"
                                        rows={roster}
                                        columns={[
                                            { key: "student_code", label: "ID", render: (r) => <span className="mono subtle">{r.student_code}</span> },
                                            { key: "full_name", label: "Student", render: (r) => <>{r.full_name} {!r.face_registered && <Badge tone="warning">no face</Badge>}</> },
                                            { key: "status", label: "Status", render: (r) => (r.status ? <StatusBadge status={r.status} /> : <span className="subtle">waiting…</span>) },
                                            { key: "method", label: "Via", render: (r) => <span className="subtle">{r.method ? r.method.replace("qr_face", "QR + face").replace("auto_absent", "auto") : ""}</span> },
                                            {
                                                key: "act",
                                                label: "",
                                                render: (r) =>
                                                    manage || can("attendance.correct") ? (
                                                        <Button size="sm" variant="ghost" icon="edit" aria-label="Mark manually" onClick={() => setMarking({ ...r, closed: !active })} />
                                                    ) : null,
                                            },
                                        ]}
                                    />
                                </div>
                            </Card>
                        </div>
                        <Modal
                            open={discarding}
                            title="Discard this session?"
                            onClose={() => setDiscarding(false)}
                            footer={
                                <>
                                    <Button onClick={() => setDiscarding(false)}>Keep session</Button>
                                    <Button
                                        variant="danger"
                                        disabled={discardReason.trim().length < 3}
                                        onClick={async () => {
                                            try {
                                                await api.post(`/attendance/sessions/${session.id}/discard`, { reason: discardReason.trim() });
                                                toast.success("Session discarded", "No attendance was recorded and nobody was marked absent.");
                                                navigate("/attendance");
                                            } catch (e) {
                                                toast.apiError(e, "Could not discard");
                                            }
                                        }}
                                    >
                                        Discard session
                                    </Button>
                                </>
                            }
                        >
                            <div className="stack">
                                <p>Use this only if the session was started by mistake. It is removed completely: no one is marked present or absent and parents are not alerted. The action is recorded in the audit log.</p>
                                <Field label="Reason">
                                    <Input value={discardReason} onChange={(e) => setDiscardReason(e.target.value)} placeholder="e.g. Started for the wrong class" />
                                </Field>
                            </div>
                        </Modal>
                        <ManualMarkModal student={marking} sessionId={session.id} onClose={() => setMarking(null)} onDone={reload} />
                        <ConfirmDialog
                            open={confirmClose}
                            title="End this session?"
                            message="Students who have not marked attendance will be recorded as absent, and they and their parents will be notified."
                            confirmLabel="End session"
                            danger
                            onClose={() => setConfirmClose(false)}
                            onConfirm={async () => {
                                await api.post(`/attendance/sessions/${session.id}/close`).catch((e) => toast.apiError(e));
                                reload();
                            }}
                        />
                    </>
                );
            }}
        </Async>
    );
}
