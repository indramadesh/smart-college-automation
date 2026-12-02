# Smart College Management System

A modular college management platform: rotating-QR + face-verified attendance, timetables, learning management, communication, and role-based administration. It's built as a **modular monolith**: React + Vite on the frontend, Node.js + Express on the backend, and PostgreSQL for data.

This release covers the **MVP defined in the PRD (§18)**:

| Module | What it does |
|---|---|
| Authentication & roles | Login, rotating refresh tokens (httpOnly cookie), password reset, 12 built-in roles, permissions configurable from the UI, login history, audit log |
| Students | Records, auto-generated IDs, class allocation, parent linking, CSV import and export |
| Faculty | Profiles, departments, workload from timetabled periods |
| Departments & academics | Departments, academic years, courses, sections, subjects, faculty allocation |
| Smart attendance | Sessions per subject and section; HMAC-signed QR that rotates every 15 s; server-side face check; duplicate prevention; auto-absent on close; manual fallback; audited corrections; reports; shortage alerts |
| Timetable | Periods and breaks, rooms and labs, conflict-checked editing, automatic generation, validation, publishing with notifications |
| Learning (LMS) | Materials (files and links), assignments, versioned submissions, extensions, grading |
| Communication | Announcements by audience, real-time in-app notifications, user preferences |
| Dashboards | Separate views for admin/principal, HOD, faculty, student and parent |
| Settings | Enable or disable modules, attendance and timetable settings, audit log viewer, system health |
| Examinations | Exam schedules with section, room and invigilator clash checks; hall tickets (attendance and fee eligibility, signed QR); marks entry by the allocated faculty with lock and audited corrections; grades and SGPA; published results and mark sheets; analysis |
| Library | Catalog with copies and accession numbers; issue, return and renew at the desk; reservations queue; overdue fines (pay at the desk or from the wallet); **library pass** (rotating QR); gate entry log; reports |
| Fees & finance | Fee heads and structures; invoice generation per section; scholarships and concessions; payments (cash, UPI, bank, cheque, wallet) with verification of student-submitted references; gap-free receipt numbers; late fees; dues, defaulters and collection reports |
| Campus wallet | Student and staff wallets; counter top-ups; wallet PIN with lockout; single-use QR payment codes at the canteen, store and other vendors; vendor point-of-sale with refunds; daily limits set by parents; freeze; settlement reports. The ledger is the source of truth |
| Events & credits | Events with audience, capacity, waitlist and deadlines; QR check-in (personal pass or rotating event QR); credits for participation and winners in an append-only ledger; credit transcript; leaderboard; participation certificates |
| Certificates & documents | Bonafide, study, TC, NOC, character, course completion and other requests; HOD and office approval; sequential serial numbers; printable certificates with a QR for **public verification** at `/verify/<code>`; document uploads with verification |
| Admissions | Public online application at `/apply` (rate-limited, file checks, honeypot) with status tracking; review workflow; merit list; one-click enrolment that creates the student and parent accounts; a "new student" wizard for staff |
| Leave | Student, faculty and staff leave with quotas, half-days, approval chains (HOD, then principal or admin), substitute faculty suggestions and a leave calendar; approved student leave turns absences into **excused** |
| Staff & ID cards | Non-teaching staff directory (accountant, librarian, lab staff, office staff, exam controller, admissions officer, security, vendor and others) with logins under the matching role; lab assignments; **digital ID card** with a rotating QR, plus a gate verification page for security staff |

Still **planned** (listed in Settings → Modules): hostel, transport, placements, helpdesk, campus infrastructure and the AI assistant. See "Adding a module" below.

### Works on phones, tablets and desktops

| Device | Layout |
|---|---|
| **Phone** (< 640 px) | Top bar with the page title; **bottom tab bar** (Home + the person's main duties + More); tables turn into readable cards; dialogs slide up as bottom sheets; timetable shows one day at a time with today selected; touch-sized controls and 16 px inputs, so iPhones don't zoom in |
| **Tablet** (< 1024 px) | Navigation opens as a drawer; two-column layouts; any table narrower than 480 px switches to cards automatically |
| **Desktop** | Sidebar with collapsible sections; it can shrink to icons only (remembered per browser). **Quick search** with `Ctrl + K` jumps to any page |

Every page has a dark mode (moon icon in the sidebar).

### Roles

There are 18 built-in roles:

- **Leadership and teaching:** super admin, college administrator, principal, HOD, faculty.
- **Students and families:** student, parent/guardian.
- **Staff:** accountant, librarian, lab staff, exam controller, admissions officer, office staff, vendor (canteen or store), security, hostel warden, transport manager, placement officer.

Each role gets only what its job needs. For example, librarians, accountants, lab, office, vendor and security staff don't get timetables or a wallet by default; teachers and students do.

**Main duty first.** Each person's sidebar starts with a **My work** section holding their own tools: the library desk for a librarian, Fees for an accountant, Point of sale for a vendor, Verify ID for security. The dashboard opens with **Your work**, which counts pending tasks: payments to verify, overdue books, certificate requests, marks to enter, leave to approve, today's sales.

**The super admin decides who gets what.**
- **Per role:** Users & Roles → Roles & permissions. Grant or remove a whole feature in one click ("Give all" / "Remove all"), or tick individual permissions. Edited built-in roles show as *customised* and can be **reset to defaults**. **New role** creates custom roles (for example "Canteen Manager"), optionally copying an existing role's permissions first.
- **Per person:** the **Access** button on the Users tab (or the Staff page) gives one person a feature their role lacks (say, the wallet for one lab assistant) or removes one (say, the timetable for one teacher). The role itself is unchanged. Changes apply on the person's next action and are recorded in the audit log.

Commands:
- `npm run roles:apply-defaults` adds any missing defaults and never removes anything.
- `npm run roles:reset-defaults` puts **every** built-in role back to its defaults, removing customisations.

## Quick start

Prerequisites: Node.js 20 or later, and PostgreSQL 14 or later running locally.

```bash
# 1. Backend
cd backend
npm install
cp .env.example .env        # then fill in DB_PASSWORD and the three secrets
npm run setup               # creates the database, runs migrations, seeds demo data
npm run dev                 # API on http://localhost:5000/api/v1

# 2. Frontend (new terminal)
cd frontend
npm install
npm run dev                 # http://localhost:5173 (proxies /api and /socket.io to :5000)
```

Use `npm run seed -- --minimal` instead of `setup` if you want only a super-admin account and no demo data.

### Demo accounts (password `Password@123`)

| Role | Email |
|---|---|
| Super admin | admin@college.edu |
| College administrator | registrar@college.edu |
| Principal | principal@college.edu |
| HOD (CSE) | hod.cse@college.edu |
| Faculty | ravi@college.edu, priya@college.edu, kiran@college.edu |
| Students | student1@college.edu … student28@college.edu |
| Parent | parent@college.edu (linked to student1) |
| Accountant | accounts@college.edu |
| Librarian | library@college.edu |
| Exam controller | exams@college.edu |
| Office staff (certificates) | office@college.edu |
| Admissions officer | admissions@college.edu |
| Lab staff | lab@college.edu |
| Security (ID verification) | security@college.edu |
| Vendors (point of sale) | canteen@college.edu, store@college.edu |

Students 1–10 have money in their wallets, and their **wallet PIN is `2580`**.

Public pages need no login:
- `/apply`: admission application form
- `/apply/status`: check an application's status
- `/verify/<code>`: verify a certificate

### Try the wallet

1. Sign in as **student1@college.edu**. Go to Wallet → Pay, enter PIN `2580`, and a single-use QR code appears.
2. In another browser, sign in as **canteen@college.edu** and open Point of sale. Scan the code (or paste it), enter an amount and charge.
3. The student is notified straight away. The vendor can refund within 24 hours.

### Try the attendance flow

1. Sign in as **student2@college.edu**. Go to Attendance → Face registration, give consent and capture your face.
2. In another browser or profile, sign in as **ravi@college.edu**. Go to Attendance → Start session → BTCSE-S3-A · CS301. The rotating QR appears.
3. As the student, go to Mark attendance, scan the QR (or paste the code under "enter manually"), then verify your face.
4. The faculty roster updates live. When the faculty clicks **End session**, everyone who hasn't marked is recorded absent, and they and their parents are notified.

> **Phones:** browsers only allow the camera on `https://` or `localhost`. To test from a phone on your network, serve the frontend over HTTPS, for example behind a reverse proxy with a certificate, or with a locally trusted certificate from `mkcert`.

## How attendance stays honest

- **The QR can't be forged or reused.** It contains `SCM1.<session>.<window>.<HMAC>`. The key is generated per session and never leaves the server. Each code is valid for its 15-second window plus one more, so a photo of the QR sent to friends expires almost at once.
- **The QR and the face check are tied together on the server.** A valid scan returns a short-lived *scan ticket* bound to that student and session. The record is written only by `/attendance/verify-face`, after the server compares the face with the stored one. There's no endpoint that marks attendance without these steps, apart from the faculty's audited manual marking.
- **Biometric data stays on the server.** No API ever returns the stored face descriptor. Registration requires explicit consent and checks that all samples are the same person. After the first registration, re-registering needs an administrator reset, which stops a student registering someone else's face. Students can withdraw consent and delete their data at any time.
- Every failed scan or face attempt is logged and shown to the faculty. The face step allows 5 attempts per session.
- **Known limitation (PRD §4):** face matching alone doesn't prove the person is physically there. Liveness detection to stop photo or video spoofing is the next item on the roadmap. Face descriptors are computed in the browser, so the server trusts the client's camera pipeline.

## Architecture

```
backend/
  src/
    app.js, server.js          Express app, Socket.IO, session auto-close sweeper
    config/env.js              Environment configuration (fails fast if secrets are missing)
    db/                        Pool, migration runner, database creation, seed
    core/                      RBAC and scoping, module registry, audit, notifications, settings, validation, CSV
    middleware/                authenticate, authorize (permissions, module gate, scope), uploads, errors
    modules/<name>/index.js    One folder per module: manifest + router (+ service)
  tests/                       End-to-end API tests (node:test)
database/migrations/           Versioned SQL migrations (NNN_name.sql)
frontend/src/
  app/                         Auth and toast contexts, navigation config
  services/                    API client (auto token refresh), socket
  components/                  UI kit, icons, SVG charts
  layouts/                     App shell (sidebar, notifications, user menu, dark mode)
  modules/<name>/              Pages for each module
storage/uploads/               Uploaded files (served only through authorized download endpoints)
legacy/                        The original prototype, kept for reference
```

- **API:** REST under `/api/v1`. Responses use the shape `{ success, data, meta? }` or `{ success: false, error: { code, message, details? } }`. All input is validated with zod.
- **Authorization:** checks are permission-based (`attendance.read_all`, `lms.manage`, …), plus *data scope*:
  - admin and principal see everything
  - an HOD sees their department
  - faculty see the sections they teach
  - students see their own data
  - parents see their linked children
- **Module independence:** a disabled module's routes return `MODULE_DISABLED` and it disappears from navigation. Other modules keep working. This is covered by a test.

### Adding a module

1. Add `database/migrations/NNN_<module>.sql`.
2. Create `backend/src/modules/<module>/index.js`, exporting `{ key, name, basePath, router, permissions: [...] }`.
3. Register it in `backend/src/modules/index.js`. On startup, its permissions and module entry register themselves, and super admin gets them automatically.
4. Add pages under `frontend/src/modules/<module>/`, a route in `App.jsx`, and a nav entry in `app/navigation.js`.
5. Grant the new permissions to roles in Users & Roles → Roles & permissions.

## Scripts

| Where | Command | Purpose |
|---|---|---|
| backend | `npm run dev` | API with auto-reload |
| backend | `npm run migrate` | Apply pending migrations |
| backend | `npm run seed` | Demo data (`-- --minimal` for super admin only) |
| backend | `npm test` | End-to-end tests (needs the seeded database) |
| frontend | `npm run dev` / `build` / `lint` | Dev server / production build / ESLint |

## Production notes

- Set `NODE_ENV=production` (refresh cookies become `Secure`), serve over HTTPS, and set `CORS_ORIGINS` and `PUBLIC_APP_URL`.
- Serve `frontend/dist` behind the same origin as the API, or set `VITE_API_URL` at build time.
- Password reset links are only printed to the server log, because no email provider is configured yet. Plug one in at `forgotPassword` in `modules/auth/auth.service.js`.
- Back up PostgreSQL daily, and keep `storage/uploads` on durable storage.
- Behind a reverse proxy (nginx or a load balancer), set `TRUST_PROXY=1` so rate limits see the real client IP. Leave it unset otherwise; trusting `X-Forwarded-For` without a proxy lets clients dodge every rate limit.
- **No online payment gateway is connected.** Online fee payment and wallet top-up return `501 GATEWAY_NOT_CONFIGURED`. `backend/src/modules/finance/gateway.js` explains how to add one (Razorpay, PayU, UPI) through a signed webhook. For now, all money comes in through the accountant's counter or as student-submitted references that the accountant verifies.
- Applicants and parents get no email or SMS; notifications are in-app only. Those channels plug in at `core/notify.js`.
