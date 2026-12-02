// Shared labels for the documents module.
export const REQUEST_STATUS = {
    submitted: { label: "Submitted", tone: "" },
    hod_review: { label: "Awaiting HOD", tone: "warning" },
    office_review: { label: "Office review", tone: "warning" },
    approved: { label: "Approved", tone: "info" },
    rejected: { label: "Rejected", tone: "danger" },
    issued: { label: "Issued", tone: "success" },
    cancelled: { label: "Cancelled", tone: "" },
};

export const DOC_STATUS = {
    pending: { label: "Pending verification", tone: "warning" },
    verified: { label: "Verified", tone: "success" },
    rejected: { label: "Rejected", tone: "danger" },
};

export const DOC_TYPES = [
    { value: "marksheet", label: "Marksheet" },
    { value: "id_proof", label: "ID proof" },
    { value: "address_proof", label: "Address proof" },
    { value: "photo", label: "Photograph" },
    { value: "transfer_certificate", label: "Transfer certificate (previous institution)" },
    { value: "caste_certificate", label: "Caste certificate" },
    { value: "income_certificate", label: "Income certificate" },
    { value: "medical", label: "Medical certificate" },
    { value: "other", label: "Other" },
];

export const docTypeLabel = (v) => DOC_TYPES.find((d) => d.value === v)?.label || v;

/** Paise -> "₹1,234.00" */
export const rupees = (paise) => `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const PLACEHOLDERS = [
    "full_name", "student_code", "admission_no", "course_name", "department_name", "section_label",
    "academic_year", "purpose", "details", "date", "institution_name",
];
