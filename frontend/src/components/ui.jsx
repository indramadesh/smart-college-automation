// Reusable UI components (PRD 7.4).
import { useEffect, useId, useState } from "react";
import Icon from "./Icon";

export function PageHeader({ title, subtitle, actions, back }) {
    return (
        <div className="page-header">
            <div>
                {back && <div className="back">{back}</div>}
                <h1>{title}</h1>
                {subtitle && <p>{subtitle}</p>}
            </div>
            {actions && <div className="actions">{actions}</div>}
        </div>
    );
}

export function Card({ title, actions, children, flush, className = "" }) {
    return (
        <div className={`card ${className}`}>
            {(title || actions) && (
                <div className="card-header">
                    {typeof title === "string" ? <h2>{title}</h2> : title}
                    {actions && <div className="row">{actions}</div>}
                </div>
            )}
            <div className={`card-body ${flush ? "flush" : ""}`}>{children}</div>
        </div>
    );
}

export function Button({ variant = "", size = "", icon, loading, children, className = "", ...rest }) {
    return (
        <button
            type="button"
            className={`btn ${variant ? `btn-${variant}` : ""} ${size ? `btn-${size}` : ""} ${!children ? "icon-btn" : ""} ${className}`}
            disabled={loading || rest.disabled}
            {...rest}
        >
            {loading ? <span className="spinner sm" /> : icon && <Icon name={icon} />}
            {children}
        </button>
    );
}

export function Badge({ tone = "", children }) {
    return <span className={`badge ${tone}`}>{children}</span>;
}

const STATUS_TONES = {
    present: "success", active: "success", published: "success", late: "warning", excused: "info",
    absent: "danger", inactive: "", closed: "", suspended: "danger", graduated: "info", dropped: "danger",
    on_leave: "warning", emergency: "danger", important: "warning", normal: "",
};
export const StatusBadge = ({ status }) => <Badge tone={STATUS_TONES[status] ?? ""}>{String(status || "—").replace(/_/g, " ")}</Badge>;

export function Field({ label, hint, error, children, full }) {
    return (
        <div className={`field ${full ? "full" : ""}`}>
            {label && <label>{label}</label>}
            {children}
            {error ? <span className="error">{error}</span> : hint && <span className="hint">{hint}</span>}
        </div>
    );
}

export const Input = ({ className = "", ...props }) => <input className={`input ${className}`} {...props} />;
export const Textarea = ({ className = "", ...props }) => <textarea className={`textarea ${className}`} {...props} />;

export function Select({ options = [], placeholder, className = "", ...rest }) {
    return (
        <select className={`select ${className}`} {...rest}>
            {placeholder !== undefined && <option value="">{placeholder}</option>}
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    );
}

export function Spinner({ small }) {
    return <span className={`spinner ${small ? "sm" : ""}`} role="status" aria-label="Loading" />;
}

export const Loading = () => (
    <div className="loading">
        <Spinner />
    </div>
);

export function EmptyState({ icon = "layers", title, children, action }) {
    return (
        <div className="empty">
            <Icon name={icon} />
            <h3>{title}</h3>
            {children && <p>{children}</p>}
            {action && <div className="mt-2">{action}</div>}
        </div>
    );
}

export function ErrorState({ error, onRetry }) {
    return (
        <div className="empty">
            <Icon name="alert" />
            <h3>Could not load data</h3>
            <p>{error?.message}</p>
            {onRetry && (
                <div className="mt-2">
                    <Button icon="refresh" onClick={onRetry}>
                        Try again
                    </Button>
                </div>
            )}
        </div>
    );
}

/** Renders loading / error / children for a useApi() result. */
export function Async({ state, children, empty }) {
    if (state.loading && state.data == null) return <Loading />;
    if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
    if (empty && (!state.data || (Array.isArray(state.data) && !state.data.length))) return empty;
    return children(state.data);
}

export function Modal({ open, title, onClose, children, footer, wide }) {
    useEffect(() => {
        if (!open) return;
        const onKey = (e) => e.key === "Escape" && onClose?.();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);
    if (!open) return null;
    return (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
            <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
                <div className="modal-header">
                    <h2>{title}</h2>
                    <Button variant="ghost" icon="x" onClick={onClose} aria-label="Close" />
                </div>
                <div className="modal-body">{children}</div>
                {footer && <div className="modal-footer">{footer}</div>}
            </div>
        </div>
    );
}

export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", danger, onConfirm, onClose }) {
    const [busy, setBusy] = useState(false);
    return (
        <Modal
            open={open}
            title={title}
            onClose={onClose}
            footer={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant={danger ? "danger" : "primary"}
                        loading={busy}
                        onClick={async () => {
                            setBusy(true);
                            try {
                                await onConfirm();
                                onClose();
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            <p>{message}</p>
        </Modal>
    );
}

export function Tabs({ tabs, value, onChange }) {
    return (
        <div className="tabs" role="tablist">
            {tabs.map((t) => (
                <button key={t.value} role="tab" aria-selected={value === t.value} className={`tab ${value === t.value ? "active" : ""}`} onClick={() => onChange(t.value)}>
                    {t.label}
                </button>
            ))}
        </div>
    );
}

export function StatCard({ icon, label, value, tone = "", hint }) {
    return (
        <div className={`card stat ${tone}`}>
            <div className="icon">
                <Icon name={icon} />
            </div>
            <div>
                <div className="value">{value ?? "—"}</div>
                <div className="label">{label}</div>
                {hint && <div className="subtle">{hint}</div>}
            </div>
        </div>
    );
}

export function Progress({ value, threshold }) {
    const v = Math.max(0, Math.min(100, Number(value) || 0));
    const tone = threshold == null ? "" : v >= threshold ? "success" : v >= threshold - 10 ? "warning" : "danger";
    return (
        <div className={`progress ${tone}`} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${v}%` }} />
        </div>
    );
}

/**
 * Data table. columns: [{ key, label, render?(row), className? }]
 */
// On phones the table turns into stacked cards: one column becomes the card title, the others
// become "label: value" lines, and unlabeled action columns sit at the bottom.
const TITLE_KEYS = ["full_name", "name", "title", "student", "subject", "subject_code", "label", "book"];

/**
 * Data table. columns: [{ key, label, render?(row), className?, mobileTitle?, hideOnMobile? }]
 */
export function DataTable({ columns, rows, onRowClick, rowKey = "id", empty }) {
    if (!rows?.length) return empty || <EmptyState title="Nothing here yet" />;
    const titleKey = (columns.find((c) => c.mobileTitle) || columns.find((c) => TITLE_KEYS.includes(c.key)) || columns[0])?.key;
    const cellClass = (c) =>
        [
            c.className,
            c.key === titleKey ? "cell-title" : "",
            !c.label && c.key !== titleKey ? "cell-actions" : "",
            c.hideOnMobile ? "hide-sm" : "",
        ]
            .filter(Boolean)
            .join(" ");
    return (
        <div className="table-wrap responsive">
            <table className="table">
                <thead>
                    <tr>
                        {columns.map((c) => (
                            <th key={c.key} className={[c.className, c.hideOnMobile ? "hide-sm" : ""].filter(Boolean).join(" ") || undefined}>
                                {c.label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, i) => (
                        <tr key={r[rowKey] ?? i} className={onRowClick ? "clickable" : ""} onClick={onRowClick ? () => onRowClick(r) : undefined}>
                            {columns.map((c) => (
                                <td key={c.key} className={cellClass(c) || undefined} data-label={typeof c.label === "string" ? c.label : ""}>
                                    {c.render ? c.render(r) : (r[c.key] ?? "—")}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function Pagination({ meta, onPage }) {
    if (!meta || meta.totalPages <= 1) return meta ? <div className="pagination">{meta.total} record(s)</div> : null;
    return (
        <div className="pagination">
            <span>
                Page {meta.page} of {meta.totalPages} · {meta.total} records
            </span>
            <div className="row">
                <Button size="sm" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>
                    Previous
                </Button>
                <Button size="sm" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)}>
                    Next
                </Button>
            </div>
        </div>
    );
}

export function FileInput({ onChange, accept, label = "Choose file" }) {
    const id = useId();
    const [name, setName] = useState("");
    return (
        <div className="row">
            <label htmlFor={id} className="btn btn-sm">
                <Icon name="upload" /> {label}
            </label>
            <input
                id={id}
                type="file"
                accept={accept}
                style={{ display: "none" }}
                onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setName(f?.name || "");
                    onChange(f);
                }}
            />
            <span className="subtle">{name || "No file selected"}</span>
        </div>
    );
}
