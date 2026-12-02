// Money helpers (kept in sync with finance/money.js so each module stays independent). Amounts travel as integer paise; never use floats for arithmetic.

/** 123456 -> "₹1,234.56" */
export function fmtMoney(paise) {
    if (paise === null || paise === undefined || paise === "") return "—";
    const n = Number(paise);
    const sign = n < 0 ? "-" : "";
    const abs = Math.abs(n);
    const rupees = Math.floor(abs / 100).toLocaleString("en-IN");
    return `${sign}₹${rupees}.${String(abs % 100).padStart(2, "0")}`;
}

/** "1,234.5" -> 123450 (integer paise) or null if invalid. Parses the string, no float multiplication. */
export function toPaise(input) {
    const s = String(input ?? "").replace(/[,\s₹]/g, "");
    const m = /^(\d{1,10})(?:\.(\d{0,2}))?$/.exec(s);
    if (!m) return null;
    const paise = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(paise) ? paise : null;
}

/** 123456 -> "1234.56" (for prefilling inputs) */
export const paiseToInput = (paise) => (Number(paise) / 100).toFixed(2);

/** A fresh idempotency key for one logical submission. */
export const newKey = () =>
    typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
const three = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : "", two(n % 100)].filter(Boolean).join(" ");

/** Indian numbering: 123456 paise -> "Rupees One Thousand Two Hundred Thirty Four and Fifty Six Paise Only" */
export function amountInWords(paise) {
    const p = Math.abs(Math.round(Number(paise) || 0));
    let r = Math.floor(p / 100);
    const ps = p % 100;
    const parts = [];
    const crore = Math.floor(r / 10000000);
    r %= 10000000;
    const lakh = Math.floor(r / 100000);
    r %= 100000;
    const thousand = Math.floor(r / 1000);
    r %= 1000;
    if (crore) parts.push(`${three(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (r) parts.push(three(r));
    const words = parts.join(" ") || "Zero";
    return `Rupees ${words}${ps ? ` and ${two(ps)} Paise` : ""} Only`;
}
