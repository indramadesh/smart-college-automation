import { useApi } from "../../hooks/useApi";
import { Field, Input, Select, Textarea } from "../../components/ui";

export default function StudentForm({ value, onChange, errors = {}, editing }) {
    const depts = useApi("/academics/departments");
    const courses = useApi(value.departmentId ? `/academics/courses?departmentId=${value.departmentId}` : null);
    const sections = useApi(value.courseId ? `/academics/sections?courseId=${value.courseId}` : null);
    const set = (k) => (e) => {
        const next = { ...value, [k]: e.target.value };
        if (k === "departmentId") Object.assign(next, { courseId: "", sectionId: "" });
        if (k === "courseId") next.sectionId = "";
        onChange(next);
    };
    return (
        <div className="form-grid">
            <Field label="Full name" error={errors.fullName}>
                <Input value={value.fullName} onChange={set("fullName")} required />
            </Field>
            <Field label="Email (login)" error={errors.email}>
                <Input type="email" value={value.email} onChange={set("email")} required />
            </Field>
            <Field label="Admission number" error={errors.admissionNo}>
                <Input value={value.admissionNo} onChange={set("admissionNo")} required />
            </Field>
            <Field label="Phone">
                <Input value={value.phone} onChange={set("phone")} />
            </Field>
            <Field label="Date of birth">
                <Input type="date" value={value.dateOfBirth} onChange={set("dateOfBirth")} />
            </Field>
            <Field label="Gender">
                <Select value={value.gender} placeholder="—" onChange={set("gender")} options={["male", "female", "other"].map((g) => ({ value: g, label: g }))} />
            </Field>
            <Field label="Department" error={errors.departmentId}>
                <Select value={value.departmentId} placeholder="Select…" onChange={set("departmentId")} options={(depts.data || []).map((d) => ({ value: d.id, label: d.name }))} />
            </Field>
            <Field label="Course" error={errors.courseId}>
                <Select value={value.courseId} placeholder="Select…" onChange={set("courseId")} options={(courses.data || []).map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <Field label="Section / class">
                <Select value={value.sectionId} placeholder="Not assigned" onChange={set("sectionId")} options={(sections.data || []).map((s) => ({ value: s.id, label: `${s.label} (${s.academic_year_name})` }))} />
            </Field>
            <Field label="Admission date">
                <Input type="date" value={value.admissionDate} onChange={set("admissionDate")} />
            </Field>
            {editing && (
                <Field label="Status">
                    <Select value={value.status} onChange={set("status")} options={["active", "inactive", "suspended", "graduated", "dropped"].map((s) => ({ value: s, label: s }))} />
                </Field>
            )}
            <Field label="Address" full>
                <Textarea rows={2} value={value.address} onChange={set("address")} />
            </Field>
            <Field label="Guardian name">
                <Input value={value.guardianName} onChange={set("guardianName")} />
            </Field>
            <Field label="Guardian relation">
                <Input value={value.guardianRelation} onChange={set("guardianRelation")} placeholder="Father / Mother / …" />
            </Field>
            <Field label="Guardian phone">
                <Input value={value.guardianPhone} onChange={set("guardianPhone")} />
            </Field>
            <Field label="Guardian email">
                <Input type="email" value={value.guardianEmail} onChange={set("guardianEmail")} />
            </Field>
        </div>
    );
}
