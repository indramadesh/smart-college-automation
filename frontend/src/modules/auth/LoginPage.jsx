import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import Icon from "../../components/Icon";
import { Button, Field, Input } from "../../components/ui";

export function AuthShell({ children }) {
    return (
        <div className="auth-page">
            <div className="auth-hero">
                <div className="row" style={{ fontWeight: 700, fontSize: 16 }}>
                    <Icon name="faculty" /> Smart College
                </div>
                <div>
                    <h1>One college. One platform. One connected campus.</h1>
                    <p>Attendance, timetables, learning and communication for students, faculty, parents and administrators.</p>
                    <ul>
                        <li><Icon name="qr" size={18} /> Rotating QR + face-verified attendance</li>
                        <li><Icon name="timetable" size={18} /> Conflict-free automatic timetables</li>
                        <li><Icon name="lms" size={18} /> Materials, assignments and grading</li>
                        <li><Icon name="shield" size={18} /> Role-based access and audit trails</li>
                    </ul>
                </div>
                <span style={{ opacity: 0.7, fontSize: 12.5 }}>Smart College Management System</span>
            </div>
            <div className="auth-form-wrap">
                <div className="auth-form">
                    <div className="auth-mobile-brand">
                        <div className="logo">
                            <Icon name="faculty" />
                        </div>
                        <div>
                            Smart College
                            <div className="subtle" style={{ fontWeight: 500 }}>Campus Management</div>
                        </div>
                    </div>
                    {children}
                </div>
            </div>
        </div>
    );
}

export default function LoginPage() {
    const { login } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        setError("");
        setBusy(true);
        try {
            await login(email.trim(), password);
            navigate(location.state?.from || "/", { replace: true });
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthShell>
            <h1 style={{ marginBottom: 6 }}>Sign in</h1>
            <p className="muted mb-2">Use the account provided by your college.</p>
            <form onSubmit={submit} className="stack">
                {error && (
                    <div className="alert danger" role="alert">
                        <Icon name="alert" size={18} /> {error}
                    </div>
                )}
                <Field label="Email">
                    <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
                </Field>
                <Field label="Password">
                    <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                </Field>
                <div className="row between">
                    <span />
                    <Link to="/forgot-password">Forgot password?</Link>
                </div>
                <Button type="submit" variant="primary" size="lg" className="btn-block" loading={busy}>
                    Sign in
                </Button>
            </form>
        </AuthShell>
    );
}
