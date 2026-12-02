import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../app/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Async, Button, Card, DataTable, Field, Input, PageHeader } from "../../components/ui";
import { roleLabel, fmtDateTime } from "../../utils/format";

export default function ProfilePage() {
    const { user, reloadProfile, moduleEnabled } = useAuth();
    const toast = useToast();
    const [params] = useSearchParams();
    const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirm: "" });
    const [busy, setBusy] = useState(false);
    const history = useApi("/auth/login-history");
    const prefs = useApi(moduleEnabled("communication") ? "/communication/preferences" : null);

    const change = async (e) => {
        e.preventDefault();
        if (form.newPassword !== form.confirm) return toast.error("Passwords do not match");
        setBusy(true);
        try {
            await api.post("/auth/change-password", { currentPassword: form.currentPassword, newPassword: form.newPassword });
            toast.success("Password changed");
            setForm({ currentPassword: "", newPassword: "", confirm: "" });
            await reloadProfile();
        } catch (err) {
            toast.apiError(err, "Could not change password");
        } finally {
            setBusy(false);
        }
    };

    const togglePref = async (type, enabled) => {
        prefs.setData((list) => list.map((p) => (p.type === type ? { ...p, enabled } : p)));
        await api.put("/communication/preferences", { preferences: [{ type, enabled }] }).catch((e) => toast.apiError(e));
    };

    return (
        <>
            <PageHeader title="My profile" subtitle="Account details, password and notification preferences" />
            {(user.mustChangePassword || params.get("changePassword")) && user.mustChangePassword && (
                <div className="alert warning mb-2">You are using a temporary password. Please set a new password to continue.</div>
            )}
            <div className="grid grid-2">
                <Card title="Account">
                    <dl className="kv">
                        <dt>Name</dt>
                        <dd>{user.fullName}</dd>
                        <dt>Email</dt>
                        <dd>{user.email}</dd>
                        <dt>Role</dt>
                        <dd>{roleLabel(user.roles)}</dd>
                        {user.student && (
                            <>
                                <dt>Student ID</dt>
                                <dd className="mono">{user.student.code}</dd>
                                <dt>Face registered</dt>
                                <dd>{user.student.faceRegistered ? "Yes" : "No"}</dd>
                            </>
                        )}
                        {user.faculty && (
                            <>
                                <dt>Faculty ID</dt>
                                <dd className="mono">{user.faculty.code}</dd>
                            </>
                        )}
                        <dt>Last login</dt>
                        <dd>{fmtDateTime(user.lastLoginAt)}</dd>
                    </dl>
                </Card>
                <Card title="Change password">
                    <form onSubmit={change} className="stack">
                        <Field label="Current password">
                            <Input type="password" autoComplete="current-password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} required />
                        </Field>
                        <Field label="New password" hint="At least 8 characters with a letter and a number">
                            <Input type="password" autoComplete="new-password" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} required minLength={8} />
                        </Field>
                        <Field label="Confirm new password">
                            <Input type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} required />
                        </Field>
                        <div>
                            <Button type="submit" variant="primary" loading={busy}>
                                Update password
                            </Button>
                        </div>
                    </form>
                </Card>
                {prefs.data && (
                    <Card title="Notification preferences">
                        <div className="stack">
                            {prefs.data.map((p) => (
                                <label key={p.type} className="checkbox">
                                    <input type="checkbox" checked={p.enabled} onChange={(e) => togglePref(p.type, e.target.checked)} />
                                    <span style={{ textTransform: "capitalize" }}>{p.type} notifications</span>
                                </label>
                            ))}
                        </div>
                    </Card>
                )}
                <Card title="Recent sign-ins" flush>
                    <Async state={history}>
                        {(rows) => (
                            <DataTable
                                rowKey="created_at"
                                rows={rows}
                                columns={[
                                    { key: "created_at", label: "When", render: (r) => fmtDateTime(r.created_at) },
                                    { key: "success", label: "Result", render: (r) => (r.success ? "Success" : `Failed (${r.reason})`) },
                                    { key: "ip", label: "IP" },
                                ]}
                            />
                        )}
                    </Async>
                </Card>
            </div>
        </>
    );
}
