// Shared labels for the events module.
export const CATEGORIES = [
    { value: "technical", label: "Technical" },
    { value: "cultural", label: "Cultural" },
    { value: "sports", label: "Sports" },
    { value: "workshop", label: "Workshop" },
    { value: "seminar", label: "Seminar" },
    { value: "nss_ncc", label: "NSS / NCC" },
    { value: "hackathon", label: "Hackathon" },
    { value: "club", label: "Club activity" },
    { value: "other", label: "Other" },
];

export const categoryLabel = (v) => CATEGORIES.find((c) => c.value === v)?.label || v;

export const EVENT_STATUS_TONE = { draft: "", published: "success", completed: "info", cancelled: "danger" };

export const REG_STATUS = {
    registered: { label: "Registered", tone: "success" },
    waitlisted: { label: "Waitlisted", tone: "warning" },
    cancelled: { label: "Cancelled", tone: "" },
};

/** 2 -> "2", 1.5 -> "1.5" */
export const fmtCredits = (c) => {
    const n = Number(c || 0);
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, "");
};

export const POSITIONS = { 1: "1st", 2: "2nd", 3: "3rd" };

export const SOURCE_LABELS = {
    event_participation: "Participation",
    event_position: "Winner",
    manual: "Manual award",
    reversal: "Reversal",
};

/** ISO -> value for <input type="datetime-local"> in local time. */
export const toLocalInput = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
