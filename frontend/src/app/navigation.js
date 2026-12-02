// Sidebar navigation. An item shows only if its module is enabled AND the user has one of its permissions
// (PRD 7.3: hidden or disabled modules must not appear as active features).
export const NAV = [
    { section: "Overview" },
    { to: "/", label: "Dashboard", icon: "dashboard", module: "dashboard", exact: true },
    { to: "/id-card", label: "My ID card", short: "ID card", icon: "idcard", module: "idcard", perms: ["idcard.view"], exact: true },

    { section: "Academics" },
    { to: "/attendance", label: "Attendance", icon: "attendance", module: "attendance", perms: ["attendance.mark", "attendance.read_own", "attendance.session_manage", "attendance.read_all"] },
    { to: "/timetable", label: "Timetable", icon: "timetable", module: "timetable", perms: ["timetable.read", "timetable.manage"] },
    { to: "/lms", label: "Learning", icon: "lms", module: "lms", perms: ["lms.read", "lms.manage"] },
    { to: "/examinations", label: "Examinations", short: "Exams", icon: "exam", module: "examinations", perms: ["exam.read", "exam.marks_entry", "exam.analysis", "exam.manage"] },
    { to: "/events", label: "Events & credits", short: "Events", icon: "award", module: "events", perms: ["events.read", "events.participate", "events.manage"] },
    { to: "/library", exact: true, label: "Library", icon: "book", module: "library", perms: ["library.use", "library.manage"] },

    { section: "Services" },
    { to: "/fees", label: "Fees", icon: "receipt", module: "finance", perms: ["finance.read_own", "finance.read_all", "finance.manage", "finance.collect"] },
    { to: "/wallet", label: "Wallet", icon: "wallet", module: "wallet", perms: ["wallet.use", "wallet.guardian"], exact: true },
    { to: "/wallet/pos", label: "Point of sale", short: "Sell", icon: "store", module: "wallet", perms: ["wallet.pos"] },
    { to: "/documents", label: "Certificates", short: "Certificates", icon: "certificate", module: "documents", perms: ["documents.request", "documents.approve", "documents.process", "documents.manage"] },
    { to: "/leave", label: "Leave", icon: "leave", module: "leave", perms: ["leave.apply", "leave.approve", "leave.read_all", "leave.read_children", "leave.manage"] },
    { to: "/scan", label: "Scan & check", short: "Scan", icon: "qr", module: "idcard", perms: ["idcard.lookup", "events.checkin"] },
    { to: "/id-card/verify", label: "Verify ID", icon: "qr", module: "idcard", perms: ["idcard.verify"] },
    { to: "/staff/my-labs", label: "My labs", icon: "building", module: "staff", perms: ["staff.self"], roles: ["lab_staff"] },

    { section: "Administration" },
    { to: "/admissions", label: "Admissions", short: "Admissions", icon: "inbox", module: "admissions", perms: ["admissions.read", "admissions.manage", "admissions.enroll"] },
    { to: "/students", label: "Students", icon: "students", module: "students", perms: ["students.read", "students.manage"] },
    { to: "/faculty", label: "Faculty", icon: "faculty", module: "faculty", perms: ["faculty.read", "faculty.manage"] },
    { to: "/staff", label: "Staff", icon: "users", module: "staff", perms: ["staff.read", "staff.manage"], exact: true },
    { to: "/academics", label: "Departments & courses", short: "Courses", icon: "academics", module: "academics", perms: ["academics.read", "academics.manage"] },
    { to: "/library/desk", label: "Library desk", short: "Desk", icon: "qr", module: "library", perms: ["library.manage"] },
    { to: "/wallet/admin", label: "Wallet admin", short: "Wallet", icon: "wallet", module: "wallet", perms: ["wallet.manage", "wallet.topup"] },

    { section: "Communication" },
    { to: "/announcements", label: "Announcements", short: "News", icon: "megaphone", module: "communication", perms: ["communication.read", "communication.announce"] },
    { to: "/notifications", label: "Notifications", icon: "bell", module: "communication" },

    { section: "System" },
    { to: "/users", label: "Users & Roles", short: "Users", icon: "users", module: "users", perms: ["users.read", "users.manage", "roles.manage"] },
    { to: "/settings", label: "Settings", icon: "settings", module: "system", perms: ["system.modules", "system.settings", "audit.read"] },
];

// Each role's main duty, in order. These pages are pulled to the top of the sidebar under "My work",
// so a librarian sees the library desk first, an accountant sees fees first, and so on.
// (Visibility is still decided by permissions; this only orders what the user can already see.)
export const WORKSPACES = {
    super_admin: ["/settings", "/users", "/students", "/staff"],
    admin: ["/students", "/faculty", "/staff", "/admissions", "/academics", "/timetable"],
    principal: ["/attendance", "/examinations", "/fees", "/leave"],
    hod: ["/attendance", "/examinations", "/leave", "/documents", "/students", "/faculty"],
    faculty: ["/attendance", "/timetable", "/lms", "/examinations", "/events"],
    student: ["/attendance", "/timetable", "/lms", "/examinations", "/fees", "/wallet"],
    parent: ["/attendance", "/examinations", "/fees", "/wallet"],
    librarian: ["/library/desk", "/library"],
    accountant: ["/fees", "/wallet/admin"],
    exam_controller: ["/examinations"],
    admissions_officer: ["/admissions", "/students"],
    office_staff: ["/documents", "/admissions", "/scan"],
    lab_staff: ["/staff/my-labs", "/scan"],
    vendor: ["/wallet/pos"],
    security: ["/id-card/verify", "/scan"],
};

const canSee = (auth, n) =>
    auth.moduleEnabled(n.module) && (!n.perms || auth.can(...n.perms)) && (!n.roles || auth.hasRole(...n.roles));

/**
 * Sidebar for this user: "My work" (their role's duties) first, then everything else they may see.
 * Section headers with nothing under them are dropped.
 */
export function visibleNav(auth) {
    const roles = auth.user?.roles || [];
    const workPaths = [...new Set(roles.flatMap((r) => WORKSPACES[r] || []))];
    const work = workPaths.map((p) => NAV.find((n) => n.to === p)).filter((n) => n && canSee(auth, n));
    const workSet = new Set(work.map((n) => n.to));

    // Dashboard always stays first, then the person's own work, then everything else.
    const home = NAV.filter((n) => n.to === "/" && canSee(auth, n));
    const rest = NAV.filter((n) => n.section || (canSee(auth, n) && !workSet.has(n.to) && n.to !== "/"));
    const items = [...home, ...(work.length ? [{ section: "My work" }, ...work] : []), ...rest];
    return items.filter((n, i) => !n.section || (items[i + 1] && !items[i + 1].section));
}
