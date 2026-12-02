import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../../services/api";
import Icon from "../../components/Icon";
import { Button, Field, Input } from "../../components/ui";
import { AuthShell } from "./LoginPage";

export function ForgotPasswordPage() {
    const [email, setEmail] = useState("");
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
            setResult(await api.post("/auth/forgot-password", { email }));
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthShell>
            <h1 style={{ marginBottom: 6 }}>Reset your password</h1>
            <p className="muted mb-2">Enter your email and we will send a reset link.</p>
            {result ? (
                <div className="stack">
                    <div className="alert success">
                        <Icon name="check" size={18} /> {result.message}
                    </div>
                    {result.devResetLink && (
                        <div className="alert info" style={{ wordBreak: "break-all" }}>
                            <span>
                                Development mode (no email provider configured): <a href={result.devResetLink}>open reset link</a>
                            </span>
                        </div>
                    )}
                    <Link to="/login">Back to sign in</Link>
                </div>
            ) : (
                <form onSubmit={submit} className="stack">
                    {error && <div className="alert danger">{error}</div>}
                    <Field label="Email">
                        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
                    </Field>
                    <Button type="submit" variant="primary" size="lg" className="btn-block" loading={busy}>
                        Send reset link
                    </Button>
                    <Link to="/login">Back to sign in</Link>
                </form>
            )}
        </AuthShell>
    );
}

export function ResetPasswordPage() {
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        if (password !== confirm) return setError("Passwords do not match");
        setBusy(true);
        setError("");
        try {
            await api.post("/auth/reset-password", { token: params.get("token"), password });
            setDone(true);
            setTimeout(() => navigate("/login"), 1800);
        } catch (err) {
            setError(err.details?.map((d) => d.message).join(". ") || err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthShell>
            <h1 style={{ marginBottom: 6 }}>Choose a new password</h1>
            <p className="muted mb-2">At least 8 characters, including a letter and a number.</p>
            {done ? (
                <div className="alert success">Password updated. Redirecting to sign in…</div>
            ) : (
                <form onSubmit={submit} className="stack">
                    {error && <div className="alert danger">{error}</div>}
                    <Field label="New password">
                        <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
                    </Field>
                    <Field label="Confirm password">
                        <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
                    </Field>
                    <Button type="submit" variant="primary" size="lg" className="btn-block" loading={busy}>
                        Update password
                    </Button>
                </form>
            )}
        </AuthShell>
    );
}
