import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Async, Button, Card, ConfirmDialog, PageHeader, Progress } from "../../components/ui";
import { detectFace, loadFaceModels, sleep, startCamera, stopCamera } from "./faceModels";
import { fmtDateTime } from "../../utils/format";

const SAMPLES = 5;

export default function FaceRegisterPage() {
    const { reloadProfile } = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const status = useApi("/attendance/face");
    const videoRef = useRef(null);
    const [consent, setConsent] = useState(false);
    const [phase, setPhase] = useState("idle"); // idle | starting | capturing | saving
    const [hint, setHint] = useState("");
    const [count, setCount] = useState(0);
    const [confirmDelete, setConfirmDelete] = useState(false);

    useEffect(() => {
        const video = videoRef.current;
        return () => stopCamera(video);
    }, []);

    const capture = async () => {
        setPhase("starting");
        setHint("Loading face models…");
        try {
            await loadFaceModels();
            await startCamera(videoRef.current, "user");
            setPhase("capturing");
            const samples = [];
            let tries = 0;
            while (samples.length < SAMPLES && tries < 60) {
                tries++;
                const r = await detectFace(videoRef.current);
                if (r.problem) {
                    setHint(r.problem);
                    await sleep(350);
                    continue;
                }
                samples.push(r.descriptor);
                setCount(samples.length);
                setHint(samples.length < SAMPLES ? "Great — slowly turn your head a little…" : "Done!");
                await sleep(450);
            }
            stopCamera(videoRef.current);
            if (samples.length < SAMPLES) {
                setPhase("idle");
                setCount(0);
                return toast.error("Could not capture your face", "Try again in better light, facing the camera.");
            }
            setPhase("saving");
            await api.post("/attendance/face", { consent: true, descriptors: samples });
            toast.success("Face registered", "You can now mark attendance.");
            await reloadProfile();
            navigate("/attendance");
        } catch (err) {
            stopCamera(videoRef.current);
            setPhase("idle");
            setCount(0);
            toast.apiError(err, "Face registration failed");
        }
    };

    return (
        <>
            <PageHeader title="Face registration" subtitle="Your face is used only to verify attendance in your own classes." back={<Link to="/attendance" className="subtle">← Attendance</Link>} />
            <Async state={status}>
                {(s) =>
                    s.registered ? (
                        <Card>
                            <div className="center">
                                <div className="big-icon success">
                                    <Icon name="check" />
                                </div>
                                <h2>Your face is registered</h2>
                                <p className="muted mt-1">
                                    Registered {fmtDateTime(s.registeredAt)} with {s.samples} samples. Consent given {fmtDateTime(s.consentAt)}.
                                </p>
                                <div className="row mt-2" style={{ justifyContent: "center" }}>
                                    <Link to="/attendance/scan" className="btn btn-primary">
                                        <Icon name="qr" /> Mark attendance
                                    </Link>
                                    <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
                                        Withdraw consent & delete face data
                                    </Button>
                                </div>
                            </div>
                            <ConfirmDialog
                                open={confirmDelete}
                                danger
                                title="Delete your face data?"
                                message="Your biometric data will be permanently deleted. You will not be able to mark attendance by face until an administrator approves a new registration."
                                confirmLabel="Delete permanently"
                                onClose={() => setConfirmDelete(false)}
                                onConfirm={async () => {
                                    await api.del("/attendance/face");
                                    toast.success("Face data deleted");
                                    await reloadProfile();
                                    status.reload();
                                }}
                            />
                        </Card>
                    ) : !s.canEnroll ? (
                        <Card>
                            <div className="alert warning">
                                <Icon name="lock" size={18} /> Face registration is locked for your account. Please contact the administrator to reset it.
                            </div>
                        </Card>
                    ) : (
                        <div className="grid grid-2">
                            <Card title="Camera">
                                <div className="camera">
                                    <video ref={videoRef} playsInline muted />
                                    <div className={`guide ${phase === "capturing" && count > 0 ? "ok" : ""}`} />
                                </div>
                                {phase !== "idle" && (
                                    <div className="mt-2">
                                        <Progress value={(count / SAMPLES) * 100} />
                                        <p className="center muted mt-1">{phase === "saving" ? "Saving securely…" : hint}</p>
                                    </div>
                                )}
                            </Card>
                            <Card title="Before you start">
                                <ul className="stack" style={{ paddingLeft: 18, gap: 8 }}>
                                    <li>Sit in good, even light. Remove sunglasses or masks.</li>
                                    <li>Only your face should be visible in the camera.</li>
                                    <li>We take {SAMPLES} quick samples while you look at the screen.</li>
                                    <li>You can register only once. Changes later need administrator approval.</li>
                                </ul>
                                <div className="alert info mt-2">
                                    <Icon name="shield" size={18} />
                                    <span>
                                        Only a numeric face signature (not your photo) is stored. It is never shown to anyone and is used only to verify your attendance.
                                        You can withdraw consent and delete it at any time.
                                    </span>
                                </div>
                                <label className="checkbox mt-2">
                                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                                    <span>I consent to my facial biometric data being processed for attendance verification.</span>
                                </label>
                                <Button variant="primary" size="lg" className="btn-block mt-2" icon="camera" disabled={!consent} loading={phase !== "idle"} onClick={capture}>
                                    Start face capture
                                </Button>
                            </Card>
                        </div>
                    )
                }
            </Async>
        </>
    );
}
