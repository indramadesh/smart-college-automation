import { createContext, useCallback, useContext, useMemo, useState } from "react";

const ToastContext = createContext(null);
let nextId = 1;

export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);

    const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

    const push = useCallback(
        (type, title, message, ms = 4500) => {
            const id = nextId++;
            setToasts((t) => [...t.slice(-3), { id, type, title, message }]);
            setTimeout(() => dismiss(id), ms);
        },
        [dismiss]
    );

    const value = useMemo(
        () => ({
            success: (title, message) => push("success", title, message),
            error: (title, message) => push("error", title, message, 6500),
            info: (title, message) => push("info", title, message),
            warning: (title, message) => push("warning", title, message, 6000),
            /** Show an API error nicely, including field validation details. */
            apiError: (err, title = "Something went wrong") => {
                // "body.endDate" → "End date"; zod's "Invalid input" style messages read better with the field name first.
                const label = (f) => {
                    const s = String(f || "").split(".").pop().replace(/Id$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
                    return s ? s[0].toUpperCase() + s.slice(1) : "";
                };
                const details = err?.details?.map?.((d) => (label(d.field) ? `${label(d.field)}: ${d.message}` : d.message)).join("; ");
                const generic = !err?.message || /^validation failed|invalid request/i.test(err.message);
                const msg = err?.status === 0 || err?.message === "Failed to fetch" ? "Cannot reach the server. Check your connection and try again." : err?.message;
                push("error", title, details ? (generic ? details : `${msg} — ${details}`) : msg, 6500);
            },
        }),
        [push]
    );

    return (
        <ToastContext.Provider value={value}>
            {children}
            <div className="toasts" role="status" aria-live="polite">
                {toasts.map((t) => (
                    <div key={t.id} className={`toast ${t.type}`} onClick={() => dismiss(t.id)}>
                        <strong>{t.title}</strong>
                        {t.message && <span className="muted">{t.message}</span>}
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}

// eslint-disable-next-line react-refresh/only-export-components
export const useToast = () => useContext(ToastContext);
