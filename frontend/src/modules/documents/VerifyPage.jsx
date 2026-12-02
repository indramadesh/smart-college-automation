// PUBLIC certificate verification page (/verify/:code). Must be routed OUTSIDE the authenticated layout.
// Shows only what the public endpoint returns: validity, type, serial, masked name, issue date.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import { Button, Input, Loading } from "../../components/ui";
import { api } from "../../services/api";
import { fmtDate } from "../../utils/format";

function Result({ code }) {
    const [state, setState] = useState({ code: null, data: null, error: null });
    useEffect(() => {
        let alive = true;
        api.get(`/verify/certificate/${encodeURIComponent(code)}`)
            .then((data) => alive && setState({ code, data, error: null }))
            .catch((error) => alive && setState({ code, data: null, error }));
        return () => {
            alive = false;
        };
    }, [code]);
    if (state.code !== code) return <Loading />;
    if (state.error) {
        const notFound = state.error.status === 404 || state.error.status === 400;
        return (
            <div className="empty">
                <Icon name="alert" />
                <h3>{notFound ? "No certificate found" : "Verification unavailable"}</h3>
                <p>{notFound ? `No certificate matches the code ${code}. Check the code and try again.` : state.error.message}</p>
            </div>
        );
    }
    const c = state.data;
    return (
        <div className="stack" style={{ alignItems: "center", textAlign: "center" }}>
            <div className={`badge ${c.valid ? "success" : "danger"}`} style={{ fontSize: 18, padding: "8px 16px" }}>
                <Icon name={c.valid ? "check" : "x"} /> {c.valid ? "Valid certificate" : "This certificate has been REVOKED"}
            </div>
            <div className="kv" style={{ textAlign: "left", minWidth: 280 }}>
                <span>Certificate</span>
                <span>{c.type}</span>
                <span>Serial no.</span>
                <span className="mono">{c.serialNo}</span>
                <span>Issued to</span>
                <span>{c.studentName}</span>
                <span>Issued on</span>
                <span>{fmtDate(c.issueDate)}</span>
                {c.revokedDate && (
                    <>
                        <span>Revoked on</span>
                        <span>{fmtDate(c.revokedDate)}</span>
                    </>
                )}
            </div>
            <p className="subtle">The holder&apos;s name is partly hidden for privacy. Compare the serial number with the printed certificate.</p>
        </div>
    );
}

export default function VerifyPage() {
    const { code } = useParams();
    const [input, setInput] = useState(code || "");
    const [current, setCurrent] = useState(code || "");
    return (
        <div className="auth-page" style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div className="card" style={{ width: "min(560px, 100%)" }}>
                <div className="card-header">
                    <h2>
                        <Icon name="shield" /> Certificate verification
                    </h2>
                </div>
                <div className="card-body stack">
                    <form
                        className="row"
                        onSubmit={(e) => {
                            e.preventDefault();
                            setCurrent(input.trim().toUpperCase());
                        }}
                    >
                        <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Verification code" style={{ flex: 1 }} aria-label="Verification code" />
                        <Button type="submit" variant="primary" disabled={!input.trim()}>
                            Verify
                        </Button>
                    </form>
                    {current ? <Result code={current} /> : <p className="subtle">Enter the code printed under the QR on the certificate, or scan the QR.</p>}
                    <div className="subtle" style={{ textAlign: "center" }}>
                        <Link to="/login">Staff / student login</Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
