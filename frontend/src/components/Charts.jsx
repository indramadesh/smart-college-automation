// Lightweight SVG charts (no chart library).
import { Progress } from "./ui";
import { fmtPct } from "../utils/format";

/** Line chart of percentages over days. points: [{ date, percent }] */
export function TrendChart({ points, threshold, height = 180 }) {
    const W = 600;
    const H = height;
    const pad = { l: 34, r: 10, t: 10, b: 24 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const x = (i) => pad.l + (points.length <= 1 ? iw / 2 : (i * iw) / (points.length - 1));
    const y = (v) => pad.t + ih - (v / 100) * ih;
    const valid = points.map((p, i) => ({ ...p, i })).filter((p) => p.percent != null);
    const path = valid.map((p, k) => `${k ? "L" : "M"}${x(p.i)},${y(p.percent)}`).join(" ");
    return (
        <div className="chart">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Attendance trend">
                {[0, 25, 50, 75, 100].map((v) => (
                    <g key={v}>
                        <line className="axis" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} strokeDasharray={v ? "3 4" : ""} />
                        <text x={pad.l - 6} y={y(v) + 4} textAnchor="end">
                            {v}
                        </text>
                    </g>
                ))}
                {threshold != null && (
                    <line x1={pad.l} x2={W - pad.r} y1={y(threshold)} y2={y(threshold)} stroke="var(--warning)" strokeDasharray="6 4" />
                )}
                <path d={path} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinejoin="round" />
                {valid.map((p) => (
                    <circle key={p.i} cx={x(p.i)} cy={y(p.percent)} r="3.5" fill="var(--surface)" stroke="var(--primary)" strokeWidth="2">
                        <title>{`${p.date}: ${p.percent}%`}</title>
                    </circle>
                ))}
                {points.map((p, i) =>
                    i % Math.ceil(points.length / 7) === 0 ? (
                        <text key={i} x={x(i)} y={H - 6} textAnchor="middle">
                            {new Date(p.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                        </text>
                    ) : null
                )}
            </svg>
        </div>
    );
}

/** Horizontal percentage bars: items [{ label, percent, hint }] */
export function PercentBars({ items, threshold }) {
    return (
        <div>
            {items.map((it) => (
                <div className="hbar" key={it.label} title={it.hint}>
                    <span className="label">{it.label}</span>
                    <Progress value={it.percent ?? 0} threshold={threshold} />
                    <span className="right mono">{fmtPct(it.percent)}</span>
                </div>
            ))}
        </div>
    );
}

/** Donut showing a single percentage. */
export function Donut({ percent, size = 120, threshold, label }) {
    const r = 46;
    const c = 2 * Math.PI * r;
    const v = Math.max(0, Math.min(100, Number(percent) || 0));
    const color = threshold == null ? "var(--primary)" : v >= threshold ? "var(--success)" : v >= threshold - 10 ? "var(--warning)" : "var(--danger)";
    return (
        <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={`${label || "Attendance"} ${v}%`}>
            <circle cx="60" cy="60" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="12" />
            <circle cx="60" cy="60" r={r} fill="none" stroke={color} strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 60 60)" />
            <text x="60" y="58" textAnchor="middle" fontSize="22" fontWeight="700" fill="var(--text)">
                {percent == null ? "—" : `${Math.round(v)}%`}
            </text>
            <text x="60" y="78" textAnchor="middle" fontSize="11" fill="var(--text-3)">
                {label || "attendance"}
            </text>
        </svg>
    );
}
