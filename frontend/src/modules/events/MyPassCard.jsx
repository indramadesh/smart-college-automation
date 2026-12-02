// Student's personal, short-lived event pass QR. Refreshes itself so screenshots stop working.
import { useEffect, useState } from "react";
import { api } from "../../services/api";
import { Card, Loading } from "../../components/ui";

const REFRESH_MS = 90 * 1000;

export default function MyPassCard() {
    const [pass, setPass] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
        let alive = true;
        const load = () =>
            api
                .get("/events/my-pass")
                .then((p) => {
                    if (!alive) return;
                    setPass(p);
                    setError(null);
                })
                .catch((e) => alive && setError(e.message));
        load();
        const timer = setInterval(load, REFRESH_MS);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, []);
    return (
        <Card title="My event pass">
            <div className="qr-stage" style={{ padding: 0 }}>
                {error ? <p className="muted">{error}</p> : pass ? <img src={pass.image} alt="Personal event pass QR" style={{ width: 220 }} /> : <Loading />}
                <p className="subtle" style={{ textAlign: "center" }}>
                    Show this at the venue to check in. It refreshes automatically — screenshots expire within two minutes.
                </p>
            </div>
        </Card>
    );
}
