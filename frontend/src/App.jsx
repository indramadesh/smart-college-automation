import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./app/AuthContext";
import { ToastProvider } from "./app/ToastContext";
import AppLayout from "./layouts/AppLayout";
import { EmptyState, Loading } from "./components/ui";
import LoginPage from "./modules/auth/LoginPage";
import { ForgotPasswordPage, ResetPasswordPage } from "./modules/auth/PasswordPages";

// Modules are code-split so each loads on demand.
const page = (loader) => lazy(loader);
const P = {
    Dashboard: page(() => import("./modules/dashboard/DashboardPage")),
    AttendanceHome: page(() => import("./modules/attendance/AttendanceHome")),
    Scan: page(() => import("./modules/attendance/ScanPage")),
    FaceRegister: page(() => import("./modules/attendance/FaceRegisterPage")),
    LiveSession: page(() => import("./modules/attendance/LiveSessionPage")),
    AttendanceReports: page(() => import("./modules/attendance/ReportsPage")),
    Timetable: page(() => import("./modules/timetable/TimetablePage")),
    Lms: page(() => import("./modules/lms/LmsPage")),
    Subject: page(() => import("./modules/lms/SubjectPage")),
    Assignment: page(() => import("./modules/lms/AssignmentPage")),
    Students: page(() => import("./modules/students/StudentsPage")),
    StudentDetail: page(() => import("./modules/students/StudentDetailPage")),
    Faculty: page(() => import("./modules/faculty/FacultyPage")),
    Academics: page(() => import("./modules/academics/AcademicsPage")),
    Announcements: page(() => import("./modules/communication/AnnouncementsPage")),
    Notifications: page(() => import("./modules/communication/NotificationsPage")),
    Users: page(() => import("./modules/users/UsersPage")),
    Settings: page(() => import("./modules/settings/SettingsPage")),
    Profile: page(() => import("./modules/profile/ProfilePage")),
    // Examinations & library
    Exams: page(() => import("./modules/examinations/ExamsPage")),
    ExamDetail: page(() => import("./modules/examinations/ExamDetailPage")),
    HallTicket: page(() => import("./modules/examinations/HallTicketPage")),
    MarkSheet: page(() => import("./modules/examinations/MarkSheetPage")),
    MarksEntry: page(() => import("./modules/examinations/MarksEntryPage")),
    Library: page(() => import("./modules/library/LibraryPage")),
    LibraryPass: page(() => import("./modules/library/LibraryPassPage")),
    LibraryDesk: page(() => import("./modules/library/LibraryDeskPage")),
    LibraryManage: page(() => import("./modules/library/LibraryManagePage")),
    // Finance & wallet
    Fees: page(() => import("./modules/finance/FeesPage")),
    Invoice: page(() => import("./modules/finance/InvoicePage")),
    Receipt: page(() => import("./modules/finance/ReceiptPage")),
    Wallet: page(() => import("./modules/wallet/WalletPage")),
    Pos: page(() => import("./modules/wallet/PosPage")),
    WalletAdmin: page(() => import("./modules/wallet/WalletAdminPage")),
    // Documents & events
    Documents: page(() => import("./modules/documents/DocumentsPage")),
    DocRequest: page(() => import("./modules/documents/RequestDetailPage")),
    Certificate: page(() => import("./modules/documents/CertificatePage")),
    VerifyCertificate: page(() => import("./modules/documents/VerifyPage")),
    Events: page(() => import("./modules/events/EventsPage")),
    Credits: page(() => import("./modules/events/CreditsPage")),
    Leaderboard: page(() => import("./modules/events/LeaderboardPage")),
    EventReports: page(() => import("./modules/events/EventReportsPage")),
    SelfCheckin: page(() => import("./modules/events/SelfCheckinPage")),
    EventDetail: page(() => import("./modules/events/EventDetailPage")),
    EventCheckin: page(() => import("./modules/events/CheckinPage")),
    // Admissions, leave, staff, ID card
    PublicApply: page(() => import("./modules/admissions/PublicApplyPage")),
    PublicStatus: page(() => import("./modules/admissions/PublicStatusPage")),
    Admissions: page(() => import("./modules/admissions/AdmissionsPage")),
    Application: page(() => import("./modules/admissions/ApplicationDetailPage")),
    NewStudent: page(() => import("./modules/admissions/NewStudentWizard")),
    Leave: page(() => import("./modules/leave/LeavePage")),
    Staff: page(() => import("./modules/staff/StaffPage")),
    MyLabs: page(() => import("./modules/staff/MyLabsPage")),
    IdCard: page(() => import("./modules/staff/IdCardPage")),
    VerifyId: page(() => import("./modules/staff/VerifyIdPage")),
    ScanCheck: page(() => import("./modules/staff/ScanCheckPage")),
};

const EXAM = ["exam.read", "exam.marks_entry", "exam.analysis", "exam.manage"];
const FIN = ["finance.read_own", "finance.read_all", "finance.manage", "finance.collect"];
const DOCS = ["documents.request", "documents.approve", "documents.process", "documents.manage"];
const EV_READ = ["events.read", "events.participate", "events.manage"];
const ADM = ["admissions.read", "admissions.manage", "admissions.enroll"];
const LEAVE = ["leave.apply", "leave.approve", "leave.read_all", "leave.read_children", "leave.manage"];

// [path, page, module key, permissions (any of) | null]
// Order matters only for readability; React Router ranks static segments above params.
const ROUTES = [
    ["attendance", "AttendanceHome", "attendance", null],
    ["attendance/scan", "Scan", "attendance", ["attendance.mark"]],
    ["attendance/face", "FaceRegister", "attendance", ["attendance.face_register"]],
    ["attendance/sessions/:id", "LiveSession", "attendance", ["attendance.session_manage", "attendance.read_all"]],
    ["attendance/reports", "AttendanceReports", "attendance", ["attendance.read_all"]],
    ["timetable", "Timetable", "timetable", ["timetable.read", "timetable.manage"]],
    ["lms", "Lms", "lms", ["lms.read", "lms.manage"]],
    ["lms/subjects/:subjectId/:sectionId", "Subject", "lms", ["lms.read", "lms.manage"]],
    ["lms/assignments/:id", "Assignment", "lms", ["lms.read", "lms.manage"]],
    ["students", "Students", "students", ["students.read", "students.manage"]],
    ["students/:id", "StudentDetail", "students", ["students.read", "students.manage"]],
    ["faculty", "Faculty", "faculty", ["faculty.read", "faculty.manage"]],
    ["academics", "Academics", "academics", ["academics.read", "academics.manage"]],
    ["announcements", "Announcements", "communication", ["communication.read", "communication.announce"]],
    ["notifications", "Notifications", "communication", null],
    ["users", "Users", "users", ["users.read", "users.manage", "roles.manage"]],
    ["settings", "Settings", "system", ["system.modules", "system.settings", "audit.read"]],
    // Examinations & library
    ["examinations", "Exams", "examinations", EXAM],
    ["examinations/:id", "ExamDetail", "examinations", EXAM],
    ["examinations/:id/hall-ticket", "HallTicket", "examinations", ["exam.read", "exam.manage"]],
    ["examinations/:id/results/:studentId", "MarkSheet", "examinations", EXAM],
    ["examinations/papers/:paperId/sections/:sectionId", "MarksEntry", "examinations", ["exam.marks_entry", "exam.analysis", "exam.manage"]],
    ["library", "Library", "library", ["library.use", "library.manage"]],
    ["library/pass", "LibraryPass", "library", ["library.use", "library.manage"]],
    ["library/desk", "LibraryDesk", "library", ["library.manage"]],
    ["library/manage", "LibraryManage", "library", ["library.manage"]],
    // Finance & wallet
    ["fees", "Fees", "finance", FIN],
    ["fees/invoices/:id", "Invoice", "finance", FIN],
    ["fees/receipts/:id", "Receipt", "finance", FIN],
    ["wallet", "Wallet", "wallet", ["wallet.use", "wallet.guardian", "wallet.pos", "wallet.manage", "wallet.topup"]],
    ["wallet/pos", "Pos", "wallet", ["wallet.pos", "wallet.manage"]],
    ["wallet/admin", "WalletAdmin", "wallet", ["wallet.manage", "wallet.topup"]],
    // Documents & events
    ["documents", "Documents", "documents", DOCS],
    ["documents/requests/:id", "DocRequest", "documents", DOCS],
    ["documents/certificates/:id", "Certificate", "documents", DOCS],
    ["events", "Events", "events", EV_READ],
    ["events/credits", "Credits", "events", [...EV_READ, "events.reports", "events.credits_manage"]],
    ["events/leaderboard", "Leaderboard", "events", [...EV_READ, "events.reports"]],
    ["events/reports", "EventReports", "events", ["events.reports"]],
    ["events/checkin", "SelfCheckin", "events", ["events.participate"]],
    ["events/:id", "EventDetail", "events", EV_READ],
    ["events/:id/checkin", "EventCheckin", "events", ["events.manage"]],
    // Admissions, leave, staff, ID card
    ["admissions", "Admissions", "admissions", ADM],
    ["admissions/applications/:id", "Application", "admissions", ADM],
    ["admissions/new-student", "NewStudent", "students", ["students.manage"]],
    ["leave", "Leave", "leave", LEAVE],
    ["staff", "Staff", "staff", ["staff.read", "staff.manage"]],
    ["staff/my-labs", "MyLabs", "staff", ["staff.self"]],
    ["id-card", "IdCard", "idcard", ["idcard.view"]],
    ["id-card/verify", "VerifyId", "idcard", ["idcard.verify"]],
    ["scan", "ScanCheck", null, ["idcard.lookup", "events.checkin"]],
];

function RequireAuth({ children }) {
    const { status } = useAuth();
    const location = useLocation();
    if (status === "loading") return <Loading />;
    if (status !== "authenticated") return <Navigate to="/login" replace state={{ from: location.pathname }} />;
    return children;
}

/** Route guard: module enabled + any of the permissions. */
function Guard({ module, perms, children }) {
    const auth = useAuth();
    if (module && !auth.moduleEnabled(module)) return <EmptyState icon="lock" title="Module not enabled">This feature is turned off for your institution.</EmptyState>;
    if (perms && !auth.can(...perms)) return <EmptyState icon="lock" title="Access denied">You do not have permission to view this page.</EmptyState>;
    return children;
}

function AppRoutes() {
    const { status } = useAuth();
    return (
        <Suspense fallback={<Loading />}>
            <Routes>
                {/* Public pages (no login) */}
                <Route path="/login" element={status === "authenticated" ? <Navigate to="/" replace /> : <LoginPage />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route path="/apply" element={<P.PublicApply />} />
                <Route path="/apply/status" element={<P.PublicStatus />} />
                <Route path="/verify" element={<P.VerifyCertificate />} />
                <Route path="/verify/:code" element={<P.VerifyCertificate />} />

                <Route
                    element={
                        <RequireAuth>
                            <AppLayout />
                        </RequireAuth>
                    }
                >
                    <Route index element={<P.Dashboard />} />
                    {ROUTES.map(([path, name, module, perms]) => {
                        const Page = P[name];
                        return (
                            <Route
                                key={path}
                                path={path}
                                element={
                                    <Guard module={module} perms={perms}>
                                        <Page />
                                    </Guard>
                                }
                            />
                        );
                    })}
                    <Route path="profile" element={<P.Profile />} />
                    <Route path="*" element={<EmptyState icon="search" title="Page not found" />} />
                </Route>
            </Routes>
        </Suspense>
    );
}

export default function App() {
    return (
        <BrowserRouter>
            <ToastProvider>
                <AuthProvider>
                    <AppRoutes />
                </AuthProvider>
            </ToastProvider>
        </BrowserRouter>
    );
}
