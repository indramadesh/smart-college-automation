import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../app/AuthContext";
import { useToast } from "../app/ToastContext";
import { visibleNav } from "../app/navigation";
import { api } from "../services/api";
import { getSocket } from "../services/socket";
import Icon from "../components/Icon";
import { Button } from "../components/ui";
import { timeAgo, roleLabel } from "../utils/format";

const initials = (name = "") => name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join("");

function useTheme() {
    const [theme, setTheme] = useState(() => {
        try {
            return localStorage.getItem("theme") || "light";
        } catch {
            return "light";
        }
    });
    useEffect(() => {
        document.documentElement.dataset.theme = theme;
        try {
            localStorage.setItem("theme", theme);
        } catch {
            /* storage unavailable */
        }
    }, [theme]);
    return [theme, () => setTheme((t) => (t === "light" ? "dark" : "light"))];
}

function useClickOutside(ref, onOutside) {
    useEffect(() => {
        const h = (e) => ref.current && !ref.current.contains(e.target) && onOutside();
        document.addEventListener("mousedown", h);
        return () => document.removeEventListener("mousedown", h);
    }, [ref, onOutside]);
}

function NotificationBell() {
    const auth = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState([]);
    const [unread, setUnread] = useState(0);
    const ref = useRef(null);
    const close = useCallback(() => setOpen(false), []);
    useClickOutside(ref, close);
    const enabled = auth.moduleEnabled("communication");

    const load = useCallback(() => {
        if (!enabled) return;
        api.page("/communication/notifications?pageSize=8")
            .then(({ data, meta }) => {
                setItems(data);
                setUnread(meta.unread);
            })
            .catch(() => {});
    }, [enabled]);

    useEffect(() => {
        load();
        if (!enabled) return;
        const socket = getSocket();
        const onNew = (n) => {
            setItems((list) => [n, ...list].slice(0, 8));
            setUnread((u) => u + 1);
            toast.info(n.title, n.body);
        };
        socket.on("notification", onNew);
        return () => socket.off("notification", onNew);
    }, [enabled, load, toast]);

    if (!enabled) return null;

    const openItem = async (n) => {
        if (!n.read_at) {
            api.post(`/communication/notifications/${n.id}/read`).catch(() => {});
            setUnread((u) => Math.max(0, u - 1));
            setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
        }
        setOpen(false);
        if (n.link) navigate(n.link);
    };

    return (
        <div className="dropdown" ref={ref}>
            <button className="btn btn-ghost icon-btn" style={{ position: "relative" }} onClick={() => setOpen((o) => !o)} aria-label={`Notifications (${unread} unread)`}>
                <Icon name="bell" />
                {unread > 0 && <span className="count-badge">{unread > 99 ? "99+" : unread}</span>}
            </button>
            {open && (
                <div className="dropdown-menu wide">
                    <div className="card-header">
                        <h3>Notifications</h3>
                        {unread > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => api.post("/communication/notifications/read-all").then(load)}>
                                Mark all read
                            </Button>
                        )}
                    </div>
                    <ul className="list" style={{ maxHeight: 380, overflowY: "auto" }}>
                        {items.length === 0 && <li className="list-item muted">You're all caught up.</li>}
                        {items.map((n) => (
                            <li key={n.id} className={`list-item ${n.read_at ? "" : "unread"}`} style={{ cursor: "pointer" }} onClick={() => openItem(n)}>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <strong style={{ display: "block" }}>{n.title}</strong>
                                    {n.body && <span className="muted" style={{ fontSize: 13 }}>{n.body}</span>}
                                    <div className="subtle">{timeAgo(n.created_at)}</div>
                                </div>
                                {!n.read_at && <span className="dot" />}
                            </li>
                        ))}
                    </ul>
                    <div style={{ padding: 8, borderTop: "1px solid var(--border)" }}>
                        <Link className="dropdown-item" to="/notifications" onClick={() => setOpen(false)}>
                            View all notifications
                        </Link>
                    </div>
                </div>
            )}
        </div>
    );
}

function UserMenu() {
    const { user, logout } = useAuth();
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    const close = useCallback(() => setOpen(false), []);
    useClickOutside(ref, close);
    return (
        <div className="dropdown" ref={ref}>
            <button className="btn btn-ghost" style={{ height: 44 }} onClick={() => setOpen((o) => !o)} aria-haspopup="menu">
                <span className="avatar">{initials(user.fullName)}</span>
                <span style={{ textAlign: "left", lineHeight: 1.2 }} className="hide-sm">
                    <span style={{ display: "block", fontWeight: 600 }}>{user.fullName}</span>
                    <span className="subtle">{roleLabel(user.roles)}</span>
                </span>
            </button>
            {open && (
                <div className="dropdown-menu" role="menu">
                    <div style={{ padding: "8px 10px" }}>
                        <strong>{user.fullName}</strong>
                        <div className="subtle">{user.email}</div>
                    </div>
                    <Link className="dropdown-item" to="/profile" onClick={close}>
                        <Icon name="user" size={16} /> My profile
                    </Link>
                    <button className="dropdown-item" onClick={logout}>
                        <Icon name="logout" size={16} /> Sign out
                    </button>
                </div>
            )}
        </div>
    );
}

/** Persisted boolean/set preferences (per browser). */
function useStoredState(key, initial) {
    const [value, setValue] = useState(() => {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? initial : JSON.parse(raw);
        } catch {
            return initial;
        }
    });
    const set = useCallback(
        (v) =>
            setValue((prev) => {
                const next = typeof v === "function" ? v(prev) : v;
                try {
                    localStorage.setItem(key, JSON.stringify(next));
                } catch {
                    /* storage unavailable */
                }
                return next;
            }),
        [key]
    );
    return [value, set];
}

/** Turn the flat nav list into [{ section, items }]. */
function groupNav(nav) {
    const groups = [];
    for (const n of nav) {
        if (n.section) groups.push({ section: n.section, items: [] });
        else if (!groups.length) groups.push({ section: null, items: [n] });
        else groups[groups.length - 1].items.push(n);
    }
    return groups;
}

/** Best nav match for the current path (longest matching prefix). */
function currentNavItem(nav, pathname) {
    let best = null;
    for (const n of nav) {
        if (n.section) continue;
        const hit = n.to === "/" ? pathname === "/" : pathname === n.to || pathname.startsWith(`${n.to}/`);
        if (hit && (!best || n.to.length > best.to.length)) best = n;
    }
    return best;
}

/** Ctrl/⌘ + K quick search: jump to any page the user can open. */
function QuickSearch({ open, onClose, items }) {
    const navigate = useNavigate();
    const [q, setQ] = useState("");
    const [active, setActive] = useState(0);
    if (!open) return null;
    const needle = q.trim().toLowerCase();
    const results = items.filter((i) => !needle || `${i.label} ${i.group || ""}`.toLowerCase().includes(needle)).slice(0, 30);
    const go = (i) => {
        onClose();
        setQ("");
        setActive(0);
        navigate(i.to);
    };
    const onKey = (e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, results.length - 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
        } else if (e.key === "Enter" && results[active]) go(results[active]);
    };
    // Show a group header before the first result of each group.
    const headers = results.map((r, i) => (i === 0 || results[i - 1].group !== r.group ? r.group : null));
    return (
        <div className="cmdk-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="cmdk" role="dialog" aria-modal="true" aria-label="Quick search">
                <div className="cmdk-input">
                    <Icon name="search" />
                    <input
                        autoFocus
                        value={q}
                        placeholder="Where do you want to go?"
                        onChange={(e) => {
                            setQ(e.target.value);
                            setActive(0);
                        }}
                        onKeyDown={onKey}
                        aria-label="Search pages"
                    />
                    <Button variant="ghost" size="sm" onClick={onClose}>
                        Esc
                    </Button>
                </div>
                <div className="cmdk-list" role="listbox">
                    {results.length === 0 && <div className="cmdk-empty">No page matches “{q}”.</div>}
                    {results.map((i, idx) => {
                        const header = headers[idx];
                        return (
                            <div key={i.to}>
                                {header && <div className="cmdk-group">{header}</div>}
                                <button
                                    className={`cmdk-item ${idx === active ? "active" : ""}`}
                                    role="option"
                                    aria-selected={idx === active}
                                    onMouseEnter={() => setActive(idx)}
                                    onClick={() => go(i)}
                                >
                                    <Icon name={i.icon} />
                                    {i.label}
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

export default function AppLayout() {
    const auth = useAuth();
    const [theme, toggleTheme] = useTheme();
    const location = useLocation();
    const navigate = useNavigate();
    // The drawer is open only on the page where it was opened, so navigating closes it.
    const [menuPath, setMenuPath] = useState(null);
    const menuOpen = menuPath === location.pathname;
    const setMenuOpen = (open) => setMenuPath(open ? location.pathname : null);
    const [collapsed, setCollapsed] = useStoredState("sidebar-collapsed", false);
    const [closedSections, setClosedSections] = useStoredState("nav-closed-sections", []);
    const [searchOpen, setSearchOpen] = useState(false);

    const nav = visibleNav(auth);
    const groups = groupNav(nav);
    const current = currentNavItem(nav, location.pathname);
    const pageTitle = location.pathname === "/profile" ? "My profile" : current?.label || "Smart College";

    // Bottom tab bar (phones): Home + up to 3 of the person's main duties + "More".
    const workGroup = groups.find((g) => g.section === "My work");
    // Raised centre "Scan" button, like payments apps: students mark attendance, vendors collect, staff check IDs.
    const scanTarget =
        auth.can("attendance.mark") && auth.moduleEnabled("attendance")
            ? { to: "/attendance/scan", label: "Scan" }
            : auth.can("wallet.pos") && auth.moduleEnabled("wallet")
              ? { to: "/wallet/pos", label: "Collect" }
              : auth.can("idcard.lookup", "events.checkin") && auth.moduleEnabled("idcard")
                ? { to: "/scan", label: "Scan" }
                : null;
    const poolSize = scanTarget ? 2 : 3;
    const pool = (workGroup?.items.length ? workGroup.items : nav.filter((n) => !n.section && n.to !== "/"))
        .filter((n) => n.to !== scanTarget?.to)
        .slice(0, poolSize);
    const tabs = [{ to: "/", label: "Home", icon: "home", exact: true }, ...pool.map((n) => ({ ...n, label: n.short || n.label }))];
    if (scanTarget) tabs.splice(2, 0, { ...scanTarget, icon: "qr", fab: true });
    const searchItems = groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.section || "Overview" })));

    useEffect(() => {
        if (auth.user?.mustChangePassword && location.pathname !== "/profile") navigate("/profile?changePassword=1");
    }, [auth.user, location.pathname, navigate]);

    useEffect(() => {
        const onKey = (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setSearchOpen((o) => !o);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    useEffect(() => {
        document.title = `${pageTitle} · Smart College`;
    }, [pageTitle]);

    const toggleSection = (name) => setClosedSections((list) => (list.includes(name) ? list.filter((s) => s !== name) : [...list, name]));
    const isActiveTab = (t) => (t.exact ? location.pathname === t.to : location.pathname === t.to || location.pathname.startsWith(`${t.to}/`));

    return (
        <div className={`app ${collapsed ? "collapsed" : ""}`}>
            <aside className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Main navigation">
                <div className="sidebar-brand">
                    <div className="logo">
                        <Icon name="faculty" size={19} />
                    </div>
                    <div className="brand-text">
                        Smart College
                        <small>Campus Management</small>
                    </div>
                </div>
                <nav>
                    {groups.map((g, gi) => {
                        const closed = g.section && g.section !== "My work" && closedSections.includes(g.section) && !collapsed;
                        return (
                            <div key={g.section || `g${gi}`}>
                                {g.section && (
                                    <button
                                        className={`nav-section ${g.section === "My work" ? "work" : ""} ${closed ? "collapsed" : ""}`}
                                        onClick={() => g.section !== "My work" && toggleSection(g.section)}
                                        aria-expanded={!closed}
                                    >
                                        <span>{g.section}</span>
                                        {g.section !== "My work" && <Icon name="chevronDown" />}
                                    </button>
                                )}
                                {!closed &&
                                    g.items.map((n) => (
                                        <NavLink
                                            key={n.to}
                                            to={n.to}
                                            end={n.exact}
                                            title={collapsed ? n.label : undefined}
                                            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
                                            onClick={() => setMenuOpen(false)}
                                        >
                                            <Icon name={n.icon} />
                                            <span className="label">{n.label}</span>
                                        </NavLink>
                                    ))}
                            </div>
                        );
                    })}
                </nav>
                <div className="sidebar-foot">
                    <Button
                        variant="ghost"
                        size="sm"
                        icon="sidebar"
                        className="collapse-btn"
                        onClick={() => setCollapsed((c) => !c)}
                        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                    />
                    <Button variant="ghost" size="sm" icon={theme === "light" ? "moon" : "sun"} onClick={toggleTheme} aria-label="Toggle dark mode" title="Dark mode" />
                </div>
            </aside>
            <div className={`backdrop ${menuOpen ? "show" : ""}`} onClick={() => setMenuOpen(false)} />

            <div className="main">
                <header className="topbar">
                    <Button variant="ghost" icon="menu" className="menu-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu" />
                    <div className="topbar-title">{pageTitle}</div>
                    <button className="search-trigger" onClick={() => setSearchOpen(true)} aria-label="Search pages (Ctrl+K)">
                        <Icon name="search" />
                        <span className="search-label">Search pages…</span>
                        <kbd>Ctrl K</kbd>
                    </button>
                    <div className="spacer" />
                    <NotificationBell />
                    <UserMenu />
                </header>
                <main className="content" id="main">
                    <Outlet />
                </main>
            </div>

            <nav className="bottom-nav" aria-label="Quick navigation">
                {tabs.map((t) =>
                    t.fab ? (
                        <Link key={t.to} to={t.to} className={`scan-fab ${isActiveTab(t) ? "active" : ""}`} aria-label={t.label}>
                            <span className="fab">
                                <Icon name="qr" />
                            </span>
                            <span className="label">{t.label}</span>
                        </Link>
                    ) : (
                        <Link key={t.to} to={t.to} className={isActiveTab(t) ? "active" : ""} aria-current={isActiveTab(t) ? "page" : undefined}>
                            <Icon name={t.icon} />
                            <span className="label">{t.label}</span>
                        </Link>
                    )
                )}
                <button onClick={() => setMenuOpen(true)} className={menuOpen ? "active" : ""} aria-label="More pages">
                    <Icon name="grid" />
                    <span className="label">More</span>
                </button>
            </nav>

            <QuickSearch open={searchOpen} onClose={() => setSearchOpen(false)} items={searchItems} />
        </div>
    );
}
