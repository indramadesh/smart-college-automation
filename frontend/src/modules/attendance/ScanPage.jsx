// Student attendance: 1) scan the rotating QR  2) face verification  3) confirmation.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import ScannerSheet from "../../components/ScannerSheet";
import { Button, Card, PageHeader } from "../../components/ui";
import { detectFace, loadFaceModels, sleep, startCamera, stopCamera } from "./faceModels";

function Steps({ step }) {
    const names = ["Scan QR", "Verify face", "Done"];
    return (
        <div className="steps">
            {names.map((n, i) => (
                <div key={n} className={`step ${step === i ? "active" : step > i ? "done" : ""}`}>
                    <span className="n">{step > i ? "✓" : i + 1}</span> {n}
                    {i < names.length - 1 && <span className="subtle">›</span>}
                </div>
            ))}
        </div>
    );
}

export default function ScanPage() {
    const { user } = useAuth();
    const [step, setStep] = useState(0);
    const [error, setError] = useState("");
    const [scan, setScan] = useState(null); // response from /scan
    const [faceHint, setFaceHint] = useState("");
    const [busy, setBusy] = useState(false);
    const videoRef = useRef(null);
    const pending = useRef(null); // scan result waiting for the scanner to close

    // The scanner is only shown once the student has registered their face.
    const needsFace = !!(user.student && !user.student.faceRegistered);
    // Like a payments app: arriving on this page opens the camera straight away.
    const [scannerOpen, setScannerOpen] = useState(() => !needsFace);

    /** Called by the full-screen scanner for each QR it reads. Throwing shows the error and keeps scanning. */
    const onDetected = useCallback(async (text) => {
        const res = await api.post("/attendance/scan", { qr: text });
        pending.current = res;
        if (!res.marked) loadFaceModels().catch(() => {}); // warm up face models
        return {
            ok: true,
            title: res.marked ? "Attendance marked" : "QR accepted",
            message: `${res.session.subjectCode} · ${res.session.subjectName}${res.marked ? "" : " — now verify your face"}`,
        };
    }, []);

    // Move on only after the scanner has released the back camera (the face step uses the front one).
    const onScannerClose = useCallback(() => {
        setScannerOpen(false);
        const res = pending.current;
        pending.current = null;
        if (res) {
            setError("");
            setScan(res);
            setStep(res.marked ? 2 : 1);
        }
    }, []);

    // Step 1: face camera
    useEffect(() => {
        if (step !== 1) return;
        const video = videoRef.current;
        startCamera(video, "user").catch((e) => setError(e.message));
        return () => stopCamera(video);
    }, [step]);

    const verify = async () => {
        setBusy(true);
        setError("");
        try {
            await loadFaceModels();
            // Take the best of a few detections.
            let best = null;
            for (let i = 0; i < 6 && !(best && best.score > 0.85); i++) {
                const r = await detectFace(videoRef.current);
                if (r.problem) setFaceHint(r.problem);
                else if (!best || r.score > best.score) best = r;
                await sleep(250);
            }
            if (!best) throw new Error("We could not see your face clearly. Adjust your position and try again.");
            setFaceHint("");
            await api.post("/attendance/verify-face", { scanTicket: scan.scanTicket, descriptor: best.descriptor });
            stopCamera(videoRef.current);
            setStep(2);
        } catch (err) {
            setError(err.message);
            if (["TICKET_INVALID", "SESSION_CLOSED", "TOO_MANY_ATTEMPTS"].includes(err.code)) {
                stopCamera(videoRef.current);
            }
        } finally {
            setBusy(false);
        }
    };

    const restart = () => {
        stopCamera(videoRef.current);
        setScan(null);
        setError("");
        setStep(0);
        setScannerOpen(true);
    };

    if (needsFace) {
        return (
            <>
                <PageHeader title="Mark attendance" />
                <Card>
                    <div className="center">
                        <div className="big-icon danger">
                            <Icon name="face" />
                        </div>
                        <h2>Register your face first</h2>
                        <p className="muted mt-1">Attendance requires face verification. It takes less than a minute.</p>
                        <Link to="/attendance/face" className="btn btn-primary mt-2">
                            Register face
                        </Link>
                    </div>
                </Card>
            </>
        );
    }

    return (
        <>
            <PageHeader title="Mark attendance" back={<Link to="/attendance" className="subtle">← Attendance</Link>} />
            <Steps step={step} />
            <Card className="" >
                <div style={{ maxWidth: 480, margin: "0 auto" }}>
                    {error && (
                        <div className="alert danger mb-2" role="alert">
                            <Icon name="alert" size={18} /> {error}
                        </div>
                    )}

                    {step === 0 && (
                        <div className="stack center" style={{ alignItems: "center", padding: "12px 0" }}>
                            <button className="scan-hero" onClick={() => setScannerOpen(true)} aria-label="Open the QR scanner">
                                <Icon name="qr" size={44} />
                            </button>
                            <h2>Scan the class QR code</h2>
                            <p className="muted" style={{ maxWidth: 340 }}>
                                Tap to open the camera and point it at the QR code shown in class. The code changes every few seconds.
                            </p>
                            <Button variant="primary" size="lg" icon="camera" onClick={() => setScannerOpen(true)}>
                                Open scanner
                            </Button>
                        </div>
                    )}
                    <ScannerSheet
                        open={scannerOpen && step === 0}
                        title="Mark attendance"
                        hint="Point at the QR code on the classroom screen"
                        manualPlaceholder="SCM1.…"
                        onDetected={onDetected}
                        onClose={onScannerClose}
                    />

                    {step === 1 && scan && (
                        <div className="stack">
                            <div className="alert info">
                                <Icon name="check" size={18} />
                                <span>
                                    QR accepted for <strong>{scan.session.subjectCode}</strong> · {scan.session.subjectName} ({scan.session.facultyName}). Now verify your face.
                                </span>
                            </div>
                            <div className="camera">
                                <video ref={videoRef} playsInline muted />
                                <div className="guide" />
                            </div>
                            {faceHint && <p className="center muted">{faceHint}</p>}
                            <Button variant="primary" size="lg" className="btn-block" icon="face" loading={busy} onClick={verify}>
                                Verify my face
                            </Button>
                            <Button variant="ghost" onClick={restart}>
                                Scan again
                            </Button>
                        </div>
                    )}

                    {step === 2 && (
                        <div className="center" style={{ padding: "20px 0" }}>
                            <div className="big-icon success">
                                <Icon name="check" />
                            </div>
                            <h2>Attendance marked</h2>
                            <p className="muted mt-1">
                                {scan?.session?.subjectCode} · {scan?.session?.subjectName}
                                <br />
                                {new Date().toLocaleString("en-IN")}
                            </p>
                            <Link to="/attendance" className="btn btn-primary mt-2">
                                View my attendance
                            </Link>
                        </div>
                    )}
                </div>
            </Card>
        </>
    );
}
