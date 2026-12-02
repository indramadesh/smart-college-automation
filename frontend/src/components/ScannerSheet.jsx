// Full-screen QR scanner, like a payments app: camera fills the screen, a framed target with a moving
// scan line, torch and gallery buttons, manual entry, vibration, and a big success / failure result.
// The phone's Back button closes it.
//
// <ScannerSheet open title hint continuous onDetected onClose banner manualPlaceholder />
//   onDetected(text) may return:
//     undefined                       -> treated as success
//     { ok: true|false, title, message } -> shown on the result screen
//   or throw (the error message is shown). After a failure scanning resumes automatically.
//   In single mode the sheet closes after a success; in continuous mode it resumes for the next code.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Html5Qrcode } from "html5-qrcode";
import Icon from "./Icon";

const SUCCESS_MS = 1300;
const FAIL_MS = 2200;

function vibrate(pattern) {
    try {
        navigator.vibrate?.(pattern);
    } catch {
        /* not supported */
    }
}

export default function ScannerSheet({
    open,
    title = "Scan QR code",
    hint = "Point the camera at the QR code",
    continuous = false,
    onDetected,
    onClose,
    banner,
    manualPlaceholder = "Type or paste the code",
}) {
    if (!open) return null;
    return createPortal(
        <ScannerScreen
            title={title}
            hint={hint}
            continuous={continuous}
            onDetected={onDetected}
            onClose={onClose}
            banner={banner}
            manualPlaceholder={manualPlaceholder}
        />,
        document.body
    );
}

function ScannerScreen({ title, hint, continuous, onDetected, onClose, banner, manualPlaceholder }) {
    const rawId = useId();
    const viewId = `scan-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
    const scannerRef = useRef(null);
    const busyRef = useRef(false);
    const lastRef = useRef({ text: "", at: 0 });
    const detectRef = useRef(onDetected);
    const closeRef = useRef(onClose);
    const pushedRef = useRef(false);
    const fileRef = useRef(null);

    const [phase, setPhase] = useState("starting"); // starting | scanning | checking | success | error | nocamera
    const [result, setResult] = useState(null); // { title, message }
    const [torch, setTorch] = useState({ supported: false, on: false });
    const [manualOpen, setManualOpen] = useState(false);
    const [manual, setManual] = useState("");
    const [cameraError, setCameraError] = useState("");
    const [restart, setRestart] = useState(0);

    useEffect(() => {
        detectRef.current = onDetected;
        closeRef.current = onClose;
    }, [onDetected, onClose]);

    // Close = go back in history (so the phone's Back button and the ✕ behave the same).
    const close = useCallback(() => {
        if (window.history.state?.scanner) window.history.back();
        else closeRef.current?.();
    }, []);

    useEffect(() => {
        // One history entry while the scanner is open, so the phone's Back button closes it.
        // Idempotent (React may mount effects twice in development) and never navigates during cleanup.
        if (!window.history.state?.scanner) window.history.pushState({ ...(window.history.state || {}), scanner: true }, "");
        pushedRef.current = true;
        const onPop = () => {
            if (!window.history.state?.scanner) closeRef.current?.();
        };
        window.addEventListener("popstate", onPop);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKey = (e) => e.key === "Escape" && close();
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("popstate", onPop);
            window.removeEventListener("keydown", onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [close]);

    const handle = useCallback(
        async (text) => {
            const code = String(text || "").trim();
            if (!code || busyRef.current) return;
            const now = performance.now();
            if (code === lastRef.current.text && now - lastRef.current.at < 3000) return;
            lastRef.current = { text: code, at: now };
            busyRef.current = true;
            vibrate(40);
            try {
                scannerRef.current?.pause?.(true);
            } catch {
                /* not running */
            }
            setPhase("checking");
            setManualOpen(false);
            let r;
            try {
                r = (await detectRef.current?.(code)) || { ok: true };
            } catch (e) {
                r = { ok: false, title: "Couldn't use this code", message: e?.message };
            }
            const ok = r.ok !== false;
            setResult({ title: r.title || (ok ? "Done" : "Couldn't use this code"), message: r.message || "" });
            setPhase(ok ? "success" : "error");
            vibrate(ok ? [30, 40, 30] : [120, 60, 120]);
            setTimeout(
                () => {
                    if (ok && !continuous) {
                        close();
                        return;
                    }
                    busyRef.current = false;
                    setResult(null);
                    setPhase("scanning");
                    try {
                        scannerRef.current?.resume?.();
                    } catch {
                        /* not paused */
                    }
                },
                ok ? SUCCESS_MS : FAIL_MS
            );
        },
        [continuous, close]
    );

    // Start the camera. Starts and stops are queued one after another so a quick close/re-open
    // (or React's double mount in development) can never run two camera streams at once.
    const cameraQueue = useRef(Promise.resolve());
    useEffect(() => {
        let cancelled = false;
        let scanner = null;
        cameraQueue.current = cameraQueue.current.then(async () => {
            if (cancelled) return;
            scanner = new Html5Qrcode(viewId, { verbose: false });
            scannerRef.current = scanner;
            try {
                await scanner.start({ facingMode: "environment" }, { fps: 12, aspectRatio: window.innerHeight / window.innerWidth }, (text) => handle(text), () => {});
                if (cancelled) return;
                setPhase((p) => (p === "starting" ? "scanning" : p));
                try {
                    const t = scanner.getRunningTrackCameraCapabilities?.().torchFeature?.();
                    if (t?.isSupported()) setTorch({ supported: true, on: false });
                } catch {
                    /* torch not available */
                }
            } catch (err) {
                if (cancelled) return;
                setCameraError(String(err?.message || err || "Camera unavailable"));
                setPhase("nocamera");
            }
        });
        return () => {
            cancelled = true;
            scannerRef.current = null;
            cameraQueue.current = cameraQueue.current.then(async () => {
                if (!scanner) return;
                try {
                    if (scanner.isScanning) await scanner.stop();
                    scanner.clear();
                } catch {
                    /* already stopped */
                }
            });
        };
    }, [viewId, handle, restart]);

    const toggleTorch = async () => {
        try {
            const t = scannerRef.current?.getRunningTrackCameraCapabilities?.().torchFeature?.();
            await t?.apply(!torch.on);
            setTorch((s) => ({ ...s, on: !s.on }));
        } catch {
            setTorch({ supported: false, on: false });
        }
    };

    // Scan a QR code from a photo / screenshot.
    const fromGallery = async (file) => {
        if (!file) return;
        const s = scannerRef.current;
        try {
            if (s?.isScanning) await s.stop();
            const text = await s.scanFile(file, false);
            await handle(text);
        } catch {
            setResult({ title: "No QR code found", message: "Try a clearer photo or screenshot." });
            setPhase("error");
            vibrate([120, 60, 120]);
            setTimeout(() => {
                setResult(null);
                setPhase("starting");
            }, FAIL_MS);
        } finally {
            if (fileRef.current) fileRef.current.value = "";
            // Restart the camera after a gallery scan (unless we are closing).
            setTimeout(() => setRestart((n) => n + 1), 50);
        }
    };

    const submitManual = (e) => {
        e.preventDefault();
        if (manual.trim()) {
            lastRef.current = { text: "", at: 0 };
            handle(manual.trim());
            setManual("");
        }
    };

    return (
        <div className="scanner" role="dialog" aria-modal="true" aria-label={title}>
            <div id={viewId} className="scanner-view" />

            {phase !== "nocamera" && (
                <div className="scanner-mask" aria-hidden="true">
                    <div className={`scanner-frame ${phase}`}>
                        <span className="c tl" />
                        <span className="c tr" />
                        <span className="c bl" />
                        <span className="c br" />
                        {phase === "scanning" && <span className="scanner-line" />}
                    </div>
                </div>
            )}

            <div className="scanner-top">
                <button className="scanner-icon-btn" onClick={close} aria-label="Close scanner">
                    <Icon name="x" />
                </button>
                <div className="scanner-title">{title}</div>
                {torch.supported ? (
                    <button className={`scanner-icon-btn ${torch.on ? "on" : ""}`} onClick={toggleTorch} aria-label={torch.on ? "Turn torch off" : "Turn torch on"}>
                        <Icon name="sun" />
                    </button>
                ) : (
                    <span style={{ width: 44 }} />
                )}
            </div>

            {banner && <div className="scanner-banner">{banner}</div>}

            {phase === "nocamera" && (
                <div className="scanner-nocam">
                    <Icon name="camera" size={40} />
                    <h2>Camera not available</h2>
                    <p>{/permission|notallowed/i.test(cameraError) ? "Allow camera access for this site in your browser settings, then try again." : "Use the gallery or type the code instead."}</p>
                    <button className="scanner-pill" onClick={() => { setPhase("starting"); setCameraError(""); setRestart((n) => n + 1); }}>
                        Try again
                    </button>
                </div>
            )}

            {(phase === "checking" || phase === "success" || phase === "error") && (
                <div className={`scanner-result ${phase}`} role="status" aria-live="assertive">
                    <div className="scanner-result-icon">
                        {phase === "checking" ? <span className="spinner" /> : <Icon name={phase === "success" ? "check" : "x"} size={44} />}
                    </div>
                    <h2>{phase === "checking" ? "Checking…" : result?.title}</h2>
                    {phase !== "checking" && result?.message && <p>{result.message}</p>}
                </div>
            )}

            <div className="scanner-bottom">
                {phase === "scanning" && <div className="scanner-hint">{hint}</div>}
                {manualOpen ? (
                    <form className="scanner-manual" onSubmit={submitManual}>
                        <input autoFocus value={manual} onChange={(e) => setManual(e.target.value)} placeholder={manualPlaceholder} aria-label="Code" autoComplete="off" />
                        <button type="submit" className="scanner-pill primary" disabled={!manual.trim()}>
                            Go
                        </button>
                    </form>
                ) : (
                    <div className="scanner-actions">
                        <label className="scanner-action">
                            <span className="scanner-action-icon">
                                <Icon name="upload" />
                            </span>
                            Gallery
                            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => fromGallery(e.target.files?.[0])} />
                        </label>
                        <button className="scanner-action" onClick={() => setManualOpen(true)}>
                            <span className="scanner-action-icon">
                                <Icon name="edit" />
                            </span>
                            Enter code
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
