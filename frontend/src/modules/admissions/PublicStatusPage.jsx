// Public application status check. Route: /apply/status
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../services/api";
import { Button, Card, Field, Input, StatusBadge } from "../../components/ui";
import { fmtDate } from "../../utils/format";

export default function PublicStatusPage() {
    const [applicationNo, setNo] = useState("");
    const [email, setEmail] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [result, setResult] = useState(null);

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        setResult(null);
        try {
            setResult(await api.post("/public/admissions/status", { applicationNo: applicationNo.trim(), email: email.trim() }));
        } catch (err) {
            setError(err.status === 404 ? "No application matches this number and email." : err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div style={{ maxWidth: 560, margin: "24px auto", padding: "0 16px" }}>
            <h1 style={{ marginBottom: 4 }}>Application status</h1>
            <p className="muted" style={{ marginBottom: 16 }}>
                Haven't applied yet? <Link to="/apply">Apply online</Link>
            </p>
            <Card>
                <form onSubmit={submit} className="stack">
                    <Field label="Application number"><Input value={applicationNo} onChange={(e) => setNo(e.target.value)} placeholder="APP-2026-00042" required /></Field>
                    <Field label="Email used in the application"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
                    {error && <div className="alert danger" role="alert">{error}</div>}
                    <div className="row"><Button type="submit" variant="primary" icon="search" loading={busy}>Check status</Button></div>
                </form>
            </Card>
            {result && (
                <div className="mt-1">
                    <Card title={result.applicationNo}>
                        <dl className="kv">
                            <dt>Course</dt><dd>{result.courseName}</dd>
                            <dt>Status</dt><dd><StatusBadge status={result.status} /></dd>
                            <dt>Submitted</dt><dd>{fmtDate(result.submittedAt)}</dd>
                            <dt>Last updated</dt><dd>{fmtDate(result.updatedAt)}</dd>
                            {result.remarks && (<><dt>Remarks</dt><dd>{result.remarks}</dd></>)}
                        </dl>
                    </Card>
                </div>
            )}
        </div>
    );
}
