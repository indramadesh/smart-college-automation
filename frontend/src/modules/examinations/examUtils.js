// Shared labels/helpers for the examinations pages (not a component module).
export const EXAM_TYPES = {
    internal_1: "Internal 1",
    internal_2: "Internal 2",
    midterm: "Mid-term",
    semester_end: "Semester end",
    practical: "Practical",
    supplementary: "Supplementary",
};
export const typeLabel = (t) => EXAM_TYPES[t] || t;

export const STATUS = {
    draft: { label: "Draft", tone: "" },
    scheduled: { label: "Schedule published", tone: "info" },
    results_published: { label: "Results published", tone: "success" },
};

export const fmtMarks = (v) => (v === null || v === undefined ? "—" : Number(v) % 1 === 0 ? String(Number(v)) : Number(v).toFixed(2));

export const gradeTone = (grade) => (!grade ? "" : grade === "F" || grade === "AB" ? "danger" : ["O", "A+", "A"].includes(grade) ? "success" : "info");
