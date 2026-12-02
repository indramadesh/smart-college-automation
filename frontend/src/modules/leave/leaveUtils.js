// Date helpers for the leave pages (local dates as YYYY-MM-DD).
export const isoDate = (d) => {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const parseIso = (s) => {
    const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d);
};

export const addDays = (s, n) => {
    const d = parseIso(s);
    d.setDate(d.getDate() + n);
    return isoDate(d);
};

/** Monday of the week containing `s` (or today). */
export const mondayOf = (s) => {
    const d = s ? parseIso(s) : new Date();
    const dow = d.getDay() === 0 ? 7 : d.getDay();
    d.setDate(d.getDate() - (dow - 1));
    return isoDate(d);
};

export const todayIso = () => isoDate(new Date());

export const STAGE_LABEL = { hod: "HOD", principal: "Principal", admin: "Administration" };
