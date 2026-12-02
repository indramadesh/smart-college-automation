// "Scan" button that opens the full-screen camera scanner.
// onScan(text) may return { ok, title, message } to show on the scanner's result screen.
// continuous: keep scanning after each success (e.g. checking a queue of students in at the door).
import { useState } from "react";
import ScannerSheet from "../../components/ScannerSheet";
import { Button } from "../../components/ui";

export default function QrScanner({ onScan, active = true, continuous = false, title = "Scan QR code", hint, label = "Open scanner" }) {
    const [open, setOpen] = useState(false);
    const onDetected = async (text) => {
        const r = await onScan(text);
        return r && typeof r === "object" ? r : { ok: true, title: "Done" };
    };
    return (
        <>
            <Button variant="primary" size="lg" icon="qr" className="btn-block" disabled={!active} onClick={() => setOpen(true)}>
                {label}
            </Button>
            <ScannerSheet open={open && active} title={title} hint={hint} continuous={continuous} onDetected={onDetected} onClose={() => setOpen(false)} />
        </>
    );
}
