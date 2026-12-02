// "Scan" button that opens the full-screen camera scanner, plus a manual-entry fallback.
// onScan(text) may return { ok, title, message } to show on the scanner's result screen.
import { useState } from "react";
import ScannerSheet from "../../components/ScannerSheet";
import { Button, Input } from "../../components/ui";

export default function QrScanner({ onScan, placeholder = "Paste code or card number", busy, manualLabel = "Submit", continuous = false, title = "Scan QR code", hint, successTitle = "Done" }) {
    const [open, setOpen] = useState(false);
    const [manual, setManual] = useState("");

    const onDetected = async (text) => {
        const r = await onScan(text);
        return r && typeof r === "object" ? r : { ok: true, title: successTitle };
    };

    return (
        <div className="stack" style={{ gap: 10 }}>
            <Button variant="primary" size="lg" icon="qr" onClick={() => setOpen(true)}>
                Scan with camera
            </Button>
            <form
                className="row"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (!manual.trim()) return;
                    onScan(manual.trim());
                    setManual("");
                }}
            >
                <Input placeholder={placeholder} value={manual} onChange={(e) => setManual(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                <Button type="submit" loading={busy} disabled={!manual.trim()}>
                    {manualLabel}
                </Button>
            </form>
            <ScannerSheet open={open} title={title} hint={hint} continuous={continuous} manualPlaceholder={placeholder} onDetected={onDetected} onClose={() => setOpen(false)} />
        </div>
    );
}
