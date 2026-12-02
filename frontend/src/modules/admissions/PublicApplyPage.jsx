// Public online admission form (no login). Route: /apply
import { useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { Button, Card, EmptyState, Field, FileInput, Input, Select, Textarea } from "../../components/ui";
import { fmtDate } from "../../utils/format";

const EMPTY = {
    courseId: "", fullName: "", dateOfBirth: "", gender: "", email: "", phone: "", address: "",
    guardianName: "", guardianRelation: "", guardianPhone: "", guardianEmail: "",
    previousSchool: "", previousBoard: "", marksPercent: "", website: "",
};

export default function PublicApplyPage() {
    const courses = useApi("/public/admissions/courses");
    const [f, setF] = useState(EMPTY);
    const [photo, setPhoto] = useState(null);
    const [marksheet, setMarksheet] = useState(null);
    const [declaration, setDeclaration] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [result, setResult] = useState(null);
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const fieldErr = (k) => error?.details?.find((d) => d.field === k)?.message;

    const submit = async (e) => {
        e.preventDefault();
        setError(null);
        if (!photo || !marksheet) return setError({ message: "Please attach your photo and marksheet." });
        if (!declaration) return setError({ message: "Please accept the declaration." });
        setBusy(true);
        try {
            const form = new FormData();
            for (const [k, v] of Object.entries(f)) form.append(k, v);
            form.append("declaration", "true");
            form.append("photo", photo);
            form.append("marksheet", marksheet);
            setResult(await api.upload("/public/admissions/apply", form));
        } catch (err) {
            setError(err);
        } finally {
            setBusy(false);
        }
    };

    const wrap = (children) => (
        <div style={{ maxWidth: 860, margin: "24px auto", padding: "0 16px" }}>
            <h1 style={{ marginBottom: 4 }}>Online admission application</h1>
            <p className="muted" style={{ marginBottom: 16 }}>
                Already applied? <Link to="/apply/status">Check your application status</Link>
            </p>
            {children}
        </div>
    );

    if (result)
        return wrap(
            <Card>
                <div className="stack">
                    <h2>Application submitted</h2>
                    {result.applicationNo ? (
                        <>
                            <p>Your application number is:</p>
                            <p className="mono" style={{ fontSize: 24, fontWeight: 700 }}>{result.applicationNo}</p>
                            <p className="muted">Keep this number. You will need it with your email address to check the status.</p>
                        </>
                    ) : (
                        <p>{result.message}</p>
                    )}
                    <div className="row">
                        <Link className="btn btn-primary" to="/apply/status">Check status</Link>
                    </div>
                </div>
            </Card>
        );

    if (courses.error) return wrap(<EmptyState icon="alert" title="Online admissions are not available right now" />);
    if (courses.data && !courses.data.length) return wrap(<EmptyState icon="students" title="Admissions are currently closed">Please check back later.</EmptyState>);

    return wrap(
        <form onSubmit={submit} className="stack" noValidate>
            <Card title="Course">
                <div className="form-grid">
                    <Field label="Course applying for" error={fieldErr("courseId")} full>
                        <Select
                            value={f.courseId}
                            onChange={set("courseId")}
                            placeholder="Select a course…"
                            options={(courses.data || []).map((c) => ({
                                value: c.id,
                                label: `${c.name} (${c.department_name})${c.last_date ? ` — apply by ${fmtDate(c.last_date)}` : ""}`,
                            }))}
                        />
                    </Field>
                </div>
            </Card>
            <Card title="Applicant details">
                <div className="form-grid">
                    <Field label="Full name" error={fieldErr("fullName")}><Input value={f.fullName} onChange={set("fullName")} required /></Field>
                    <Field label="Date of birth" error={fieldErr("dateOfBirth")}><Input type="date" value={f.dateOfBirth} onChange={set("dateOfBirth")} required /></Field>
                    <Field label="Gender" error={fieldErr("gender")}>
                        <Select value={f.gender} onChange={set("gender")} placeholder="Select…" options={["male", "female", "other"].map((g) => ({ value: g, label: g }))} />
                    </Field>
                    <Field label="Email" error={fieldErr("email")}><Input type="email" value={f.email} onChange={set("email")} required /></Field>
                    <Field label="Phone" error={fieldErr("phone")}><Input value={f.phone} onChange={set("phone")} required /></Field>
                    <Field label="Address" error={fieldErr("address")} full><Textarea rows={2} value={f.address} onChange={set("address")} /></Field>
                </div>
            </Card>
            <Card title="Parent / guardian">
                <div className="form-grid">
                    <Field label="Guardian name" error={fieldErr("guardianName")}><Input value={f.guardianName} onChange={set("guardianName")} /></Field>
                    <Field label="Relation"><Input value={f.guardianRelation} onChange={set("guardianRelation")} placeholder="Father / Mother / …" /></Field>
                    <Field label="Guardian phone" error={fieldErr("guardianPhone")}><Input value={f.guardianPhone} onChange={set("guardianPhone")} /></Field>
                    <Field label="Guardian email (optional)" error={fieldErr("guardianEmail")}><Input type="email" value={f.guardianEmail} onChange={set("guardianEmail")} /></Field>
                </div>
            </Card>
            <Card title="Previous education">
                <div className="form-grid">
                    <Field label="Previous school / college" error={fieldErr("previousSchool")}><Input value={f.previousSchool} onChange={set("previousSchool")} /></Field>
                    <Field label="Board" error={fieldErr("previousBoard")}><Input value={f.previousBoard} onChange={set("previousBoard")} placeholder="CBSE / State board / …" /></Field>
                    <Field label="Marks (%)" error={fieldErr("marksPercent")}><Input type="number" min="0" max="100" step="0.01" value={f.marksPercent} onChange={set("marksPercent")} /></Field>
                </div>
            </Card>
            <Card title="Documents">
                <div className="form-grid">
                    <Field label="Passport photo" hint="JPG or PNG, max 2 MB"><FileInput accept=".jpg,.jpeg,.png" onChange={setPhoto} label="Choose photo" /></Field>
                    <Field label="Marksheet" hint="PDF, JPG or PNG, max 2 MB"><FileInput accept=".pdf,.jpg,.jpeg,.png" onChange={setMarksheet} label="Choose marksheet" /></Field>
                </div>
            </Card>
            {/* Honeypot: hidden from people, bots fill it in. */}
            <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
                <label>
                    Website
                    <input name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} />
                </label>
            </div>
            <Card>
                <label className="checkbox">
                    <input type="checkbox" checked={declaration} onChange={(e) => setDeclaration(e.target.checked)} />
                    <span>I declare that the information given is true and complete, and I consent to the college processing it for admission.</span>
                </label>
                {error && (
                    <div className="alert danger mt-1" role="alert">
                        {error.message}
                        {error.details?.length ? ` — ${error.details.map((d) => `${d.field}: ${d.message}`).join("; ")}` : ""}
                    </div>
                )}
                <div className="row mt-1">
                    <Button type="submit" variant="primary" icon="send" loading={busy}>Submit application</Button>
                </div>
            </Card>
        </form>
    );
}
