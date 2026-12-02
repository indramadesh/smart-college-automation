// Student form value helpers.
export const emptyStudent = {
    fullName: "", email: "", phone: "", admissionNo: "", dateOfBirth: "", gender: "", address: "",
    departmentId: "", courseId: "", sectionId: "", admissionDate: "", status: "active",
    guardianName: "", guardianPhone: "", guardianEmail: "", guardianRelation: "",
};

/** Map an API student row to form values. */
export const studentToForm = (s) => ({
    fullName: s.full_name, email: s.email, phone: s.phone || "", admissionNo: s.admission_no, dateOfBirth: s.date_of_birth || "",
    gender: s.gender || "", address: s.address || "", departmentId: String(s.department_id), courseId: String(s.course_id),
    sectionId: s.section_id ? String(s.section_id) : "", admissionDate: s.admission_date || "", status: s.status,
    guardianName: s.guardian_name || "", guardianPhone: s.guardian_phone || "", guardianEmail: s.guardian_email || "", guardianRelation: s.guardian_relation || "",
});

/** Convert form values to the API payload (ids as numbers, blanks dropped). */
export function formToPayload(f, { partial } = {}) {
    const out = {};
    for (const [k, v] of Object.entries(f)) {
        if (v === "" && !(partial && k === "sectionId")) continue;
        out[k] = ["departmentId", "courseId", "sectionId"].includes(k) ? (v === "" ? null : Number(v)) : v;
    }
    return out;
}
