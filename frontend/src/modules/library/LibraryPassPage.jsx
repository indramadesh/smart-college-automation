// Library pass: a rotating, signed QR (core/pass.js). The code refreshes automatically, so screenshots expire.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import Icon from "../../components/Icon";
import { Async, Badge, Card, PageHeader } from "../../components/ui";
import { fmtDate } from "../../utils/format";

export default function LibraryPassPage() {
    const pass = useApi("/library/my/pass");
    const [now, setNow] = useState(() => Date.now());
    const { reload } = pass;
    const expiresAt = pass.data ? new Date(pass.data.expiresAt).getTime() : null;

    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, []);

    // Refresh ~10 s before expiry.
    useEffect(() => {
        if (!expiresAt) return;
        const t = setTimeout(reload, Math.max(1000, expiresAt - Date.now() - 10000));
        return () => clearTimeout(t);
    }, [expiresAt, reload]);

    const left = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : 0;
    return (
        <>
            <PageHeader back={<Link to="/library" className="subtle">← Library</Link>} title="Library pass" subtitle="Show this at the library gate or desk" />
            <Async state={pass}>
                {(p) => (
                    <Card>
                        <div className="center stack" style={{ maxWidth: 380, margin: "0 auto", alignItems: "center" }}>
                            <h2 style={{ margin: 0 }}>{p.fullName}</h2>
                            <div className="row" style={{ justifyContent: "center" }}>
                                <Badge tone="primary">{p.card.card_no}</Badge>
                                <Badge>{p.card.member_type}</Badge>
                                <Badge tone={p.card.status === "active" ? "success" : "danger"}>{p.card.status}</Badge>
                            </div>
                            <img src={p.image} alt="Library pass QR code" width={300} height={300} style={{ opacity: left > 0 ? 1 : 0.3, borderRadius: 8 }} />
                            <div className="subtle">
                                <Icon name="refresh" size={14} /> {left > 0 ? `Refreshes automatically · valid for ${left}s` : "Refreshing…"}
                            </div>
                            <div className="subtle">Card valid until {fmtDate(p.card.valid_until)}</div>
                            {p.card.status !== "active" && (
                                <div className="alert danger">
                                    <Icon name="alert" size={18} /> Your card is suspended{p.card.status_reason ? `: ${p.card.status_reason}` : ""}. Contact the librarian.
                                </div>
                            )}
                        </div>
                    </Card>
                )}
            </Async>
        </>
    );
}
