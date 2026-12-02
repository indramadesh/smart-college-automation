# Brief for module builders (shared by all parallel builders)

You are adding module(s) to an existing, working Smart College Management System
(modular monolith). Project root: `c:\Users\mades\Downloads\csp\project\smart-classroom`.
Read `README.md` first. Then study these as templates before writing anything:

- Backend module pattern: `backend/src/modules/lms/index.js` (routes, scoping, uploads, notifications),
  `backend/src/modules/attendance/` (service split, transactions, audit, reports, CSV export),
  `backend/src/modules/academics/index.js` (`mountCrud` helper for simple tables).
- Core helpers (USE them, do not re-implement): `backend/src/core/` —
  `validate.js` (zod `validate({body,query,params})`; parsed query lands in `req.validQuery`),
  `http.js` (`ok`, `created`, `paginate`, `pageMeta`), `errors.js` (`badRequest`, `forbidden`, `notFound`, `conflict`, `AppError`),
  `audit.js` (`audit(req, {action, entity, entityId, before, after}, db?)` — call for every sensitive write),
  `notify.js` (`notifyUsers(userIds, {type,title,body,link})`), `rbac.js` (`resolveScope`, `studentScopeSql`, `canAccessStudent`),
  `settings.js` (`getSetting`/`DEFAULTS` — you may NOT edit it; keep module settings in the `modules.settings` JSONB or constants),
  `csv.js`, `crud.js`, `pass.js` (`issuePass(userId)` / `verifyPass(token)` — signed short-lived personal QR used for ID card,
  library pass and event check-in), `db/index.js` (`query`, `withTransaction`).
- Middleware: `requirePermission(...)`, `withScope` (sets `req.scope`: `{all, departmentIds, facultyId, sectionIds, studentId, childStudentIds}`),
  `upload`/`removeFile`/`filePathFor` from `middleware/upload.js`.
- Frontend patterns: `frontend/src/modules/lms/*.jsx`, `frontend/src/modules/attendance/AttendanceHome.jsx`,
  `frontend/src/modules/students/StudentsPage.jsx`. UI kit: `frontend/src/components/ui.jsx`
  (PageHeader, Card, Button, Badge, StatusBadge, Field, Input, Select, Textarea, Modal, ConfirmDialog, Tabs, StatCard,
  DataTable, Pagination, Async, EmptyState, FileInput, Progress). Formatters: `frontend/src/utils/format.js`.
  Icons: `frontend/src/components/Icon.jsx` (already includes wallet, receipt, certificate, award, event, book, exam,
  idcard, leave, inbox, store, rupee, printer, qr, camera…). Data: `useApi(path, {paged})`, `api.get/post/put/patch/del/upload`,
  `download()`, `qs()` from `services/api.js`. Auth: `useAuth()` → `{user, can(...perms), hasRole(...), moduleEnabled}`.
  QR rendering in the browser: the backend `qrcode` package returns data URLs (see attendance `/sessions/:id/qr`) — do the same.
  QR scanning in the browser: `html5-qrcode` (see `frontend/src/modules/attendance/ScanPage.jsx`); always also offer manual code entry.
  CSS classes live in `frontend/src/index.css` (do not edit; use existing classes + small inline styles).
  Printable documents (receipts, hall tickets, certificates): render a print-friendly page/modal and call `window.print()`;
  wrap the printable area in an element with `className="printable"` — the integrator adds print CSS. No PDF libraries.

## Conventions (must follow)
- API under `/api/v1/<basePath>`; standard response shapes via `ok/created`; validate every input with zod.
- Every route: `requirePermission(...)`; data scoping so users only see what they are allowed to (students: own; parents: linked
  children via `req.scope.childStudentIds`; faculty: their sections; HOD: their departments; `scope.all` for admin/principal).
- Money is stored as integer **paise** (`BIGINT`), never floats. Display with ₹ and 2 decimals.
- Use transactions + `SELECT … FOR UPDATE` wherever balances/counters/stock change. Use DB constraints (UNIQUE, CHECK, FK).
- Audit every create/update/delete of sensitive records. Notify users on relevant events (best-effort).
- Each module manifest: `{ key, name, description, sortOrder, basePath, router, permissions: [{key, description}] }`
  (module key must match the `planned` key if it exists in `backend/src/modules/index.js`: finance, examinations, library,
  leave, documents — events, wallet, admissions are new keys). One folder may export an array of manifests (see `modules/users/index.js`).
- Unauthenticated public endpoints (only where specified) go on a separate manifest with `public: true` and must be rate-limited
  with `express-rate-limit` (see `modules/auth/index.js`).

## Files you OWN (only create/edit these)
- `database/migrations/<your numbers>_*.sql` — your assigned numbers only.
- `backend/src/modules/<your module folders>/**` (including a `demo.js`, see below)
- `backend/tests/<your module>.test.js`
- `frontend/src/modules/<your module folders>/**`

## Files you must NOT edit (the integrator owns them)
`backend/src/modules/index.js`, `backend/src/app.js`, `backend/src/server.js`, `backend/src/core/**`, `backend/src/middleware/**`,
`backend/src/db/**`, `backend/src/modules/<other existing modules>/**`, `frontend/src/App.jsx`, `frontend/src/app/**`,
`frontend/src/components/**`, `frontend/src/index.css`, `frontend/src/layouts/**`, package.json files, other builders' files.
Do not install packages. If you truly need a change in a shared file, describe it in your final report instead.

## Migrations (other builders run migrations concurrently — be careful)
1. Write your SQL first as `database/migrations/NNN_name.sql.draft` (the runner ignores `.draft`).
2. Validate it inside a rolled-back transaction, e.g. a small node script using `backend/src/db` that runs
   `BEGIN; <sql>; ROLLBACK;`. Fix until it passes.
3. Rename to `.sql`, then `cd backend && npm run migrate`.
4. If you must change it after it was applied: drop only YOUR tables, `DELETE FROM schema_migrations WHERE version='<file>'`, re-run migrate.
The database is `smart_college` (local PostgreSQL, credentials in `backend/.env`). It contains seeded demo data (see README accounts;
password `Password@123`). Don't delete or modify other modules' data except via your own tests' cleanup of rows they created.

## Testing
- Write `backend/tests/<module>.test.js` in the style of `backend/tests/api.e2e.test.js` (in-process `createApp().listen(0)`).
  To mount your module in tests WITHOUT editing shared files, build a tiny express app in the test that mounts your router behind
  `authenticate` (see `app.js`) — or require your manifest and mount it the same way `app.js` does — plus the auth router for login.
  Your permissions won't be granted to roles yet: in the test's `before`, insert them into `permissions` (if missing) and
  grant them to the intended roles via `role_permissions`, and call `invalidateRoleCache()` from `core/rbac.js`.
  (The integrator will make this permanent.)
- Run ONLY your test: `cd backend && node --test --test-concurrency=1 tests/<module>.test.js`. Tests must pass and be re-runnable.
- Frontend: run `cd frontend && npx eslint src/modules/<your folders>` — must report 0 problems
  (rules include react-hooks v7 compiler rules: no setState synchronously inside useEffect, no impure calls like Date.now()
  during render, no referencing a callback before declaration, component files export only components).
  Do NOT run `vite build` or start servers on ports 5000/5173 (they're in use).

## demo.js
Export `async function seedDemo({ query, withTransaction, adminId, log })` that inserts a small, realistic demo dataset for your
module, idempotent (skip if already present). Use the existing demo data (students `student1..28@college.edu`, faculty
`ravi/priya/kiran@college.edu`, HOD `hod.cse@college.edu`, sections BTCSE-S3-A/B, BTECE-S3-A, subjects CS301-CS305, EC301-EC304).
Run it once yourself against the DB to make sure it works.

## Final report (your last message) must contain
1. Files created.
2. Manifest(s) and their permissions, plus the DEFAULT role → permissions mapping you recommend
   (roles: super_admin, admin, principal, hod, faculty, student, parent, librarian, accountant, vendor, … ).
3. Frontend routes to add (path → component file, required module key + permissions) and sidebar nav entries
   (label, icon name, path, module, perms, which nav section).
4. Any public (unauthenticated) routes and why.
5. Cross-module hooks you recommend the integrator add (exact function + where).
6. Test results (paste the summary lines) and eslint result.
7. Known limitations.
Keep the report concise and factual.
