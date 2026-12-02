// Centralized API client (PRD 8.1). Access token lives in memory only; the refresh token is an
// httpOnly cookie, so a page reload silently restores the session via /auth/refresh.
const BASE = import.meta.env.VITE_API_URL || "/api/v1";

let accessToken = null;
let refreshPromise = null;
let onSessionLost = () => {};

export const setAccessToken = (t) => {
    accessToken = t;
};
export const getAccessToken = () => accessToken;
export const setSessionLostHandler = (fn) => {
    onSessionLost = fn;
};

export class ApiError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

/** Refresh the access token once, even if several requests fail together. */
export function refreshSession() {
    if (!refreshPromise) {
        refreshPromise = fetch(`${BASE}/auth/refresh`, { method: "POST", credentials: "include" })
            .then(async (res) => {
                const json = await res.json().catch(() => null);
                if (!res.ok || !json?.success) throw new ApiError(res.status, "UNAUTHORIZED", "Session expired");
                accessToken = json.data.accessToken;
                return json.data;
            })
            .finally(() => {
                refreshPromise = null;
            });
    }
    return refreshPromise;
}

async function request(path, { method = "GET", body, form, raw, retry = true, signal } = {}) {
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
    }
    let res;
    try {
        res = await fetch(`${BASE}${path}`, { method, headers, body: payload, credentials: "include", signal });
    } catch (err) {
        if (err.name === "AbortError") throw err;
        throw new ApiError(0, "NETWORK", "Cannot reach the server. Check your connection.");
    }

    if (res.status === 401 && retry && !path.startsWith("/auth/")) {
        try {
            await refreshSession();
        } catch {
            accessToken = null;
            onSessionLost();
            throw new ApiError(401, "UNAUTHORIZED", "Your session has expired. Please log in again.");
        }
        return request(path, { method, body, form, raw, retry: false, signal });
    }
    if (raw) {
        if (!res.ok) {
            const json = await res.json().catch(() => null);
            throw new ApiError(res.status, json?.error?.code, json?.error?.message || "Request failed");
        }
        return res;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
        const e = json?.error || {};
        throw new ApiError(res.status, e.code || "ERROR", e.message || `Request failed (${res.status})`, e.details);
    }
    return json;
}

/** Returns `data`. */
export const api = {
    get: (p, o) => request(p, o).then((j) => j.data),
    /** Returns { data, meta } for paginated lists. */
    page: (p, o) => request(p, o).then((j) => ({ data: j.data, meta: j.meta })),
    post: (p, body, o) => request(p, { ...o, method: "POST", body }).then((j) => j.data),
    put: (p, body, o) => request(p, { ...o, method: "PUT", body }).then((j) => j.data),
    patch: (p, body, o) => request(p, { ...o, method: "PATCH", body }).then((j) => j.data),
    del: (p, o) => request(p, { ...o, method: "DELETE" }).then((j) => j.data),
    upload: (p, form, method = "POST") => request(p, { method, form }).then((j) => j.data),
};

/** Download an authenticated file (CSV export, material, submission). */
export async function download(path, fallbackName = "download") {
    const res = await request(path, { raw: true });
    const cd = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";]+)"?/.exec(cd);
    const name = match ? decodeURIComponent(match[1]) : fallbackName;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Build a query string, skipping empty values. */
export const qs = (params) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") s.set(k, v);
    const str = s.toString();
    return str ? `?${str}` : "";
};
