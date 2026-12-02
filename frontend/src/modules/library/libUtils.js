// Library display helpers (not a component module).
export const rupees = (paise) => `₹${(Number(paise || 0) / 100).toFixed(2)}`;

export const COPY_TONES = { available: "success", issued: "info", reserved: "warning", lost: "danger", damaged: "danger", withdrawn: "" };
export const FINE_TONES = { unpaid: "danger", paid: "success", waived: "info" };
