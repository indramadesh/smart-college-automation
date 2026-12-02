// Display formatting helpers.
export const ROLE_LABELS = {
    super_admin: "Super Admin", admin: "Administrator", principal: "Principal", hod: "HOD", faculty: "Faculty",
    student: "Student", parent: "Parent", librarian: "Librarian", accountant: "Accountant",
    transport_manager: "Transport", hostel_warden: "Warden", placement_officer: "Placements",
    lab_staff: "Lab Staff", exam_controller: "Exam Controller", admissions_officer: "Admissions", office_staff: "Office Staff",
    vendor: "Vendor", security: "Security",
};
export const roleLabel = (roles = []) => roles.map((r) => ROLE_LABELS[r] || r).join(", ");

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
export const fmtDateTime = (d) =>
    d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtTime = (t) => (t ? String(t).slice(0, 5) : "");
export const fmtPct = (v) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1)}%`);
export const fmtSize = (b) => (!b ? "" : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
export const timeAgo = (d) => {
    const s = Math.round((Date.now() - new Date(d)) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return fmtDate(d);
};
export const DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** First name for greetings, skipping titles ("Dr. Meera Iyer" -> "Meera", "Mr. Sharma (Parent)" -> "Sharma"). */
export const firstName = (full = "") => {
    const words = full.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
    const TITLES = /^(dr|mr|mrs|ms|miss|prof|sri|smt|shri)\.?$/i;
    return words.find((w) => !TITLES.test(w)) || words[0] || "";
};
