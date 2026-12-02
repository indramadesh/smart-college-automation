-- 011: Admissions (online applications, merit list, enrollment), Leave management,
-- non-teaching Staff directory, and Digital ID card verification log.

/* ---------------- Staff directory ---------------- */
CREATE TABLE staff_members (
    id                      BIGSERIAL PRIMARY KEY,
    user_id                 BIGINT NOT NULL UNIQUE REFERENCES users(id),
    employee_code           TEXT NOT NULL UNIQUE,
    staff_type              TEXT NOT NULL CHECK (staff_type IN (
                                'accountant', 'librarian', 'lab_staff', 'office_staff', 'exam_controller',
                                'admissions_officer', 'hostel_warden', 'transport_manager', 'placement_officer',
                                'security', 'vendor', 'other')),
    department_id           BIGINT REFERENCES departments(id) ON DELETE SET NULL,
    designation             TEXT,
    joining_date            DATE,
    blood_group             TEXT CHECK (blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
    emergency_contact_name  TEXT,
    emergency_contact_phone TEXT,
    status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'on_leave')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX staff_members_type_idx ON staff_members (staff_type);
CREATE INDEX staff_members_department_idx ON staff_members (department_id);

-- Lab staff <-> lab classrooms
CREATE TABLE staff_lab_assignments (
    staff_id     BIGINT NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
    classroom_id BIGINT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
    assigned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (staff_id, classroom_id)
);

/* ---------------- Digital ID card: gate / verification log ---------------- */
CREATE TABLE id_verifications (
    id              BIGSERIAL PRIMARY KEY,
    verified_by     BIGINT NOT NULL REFERENCES users(id),
    subject_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    result          TEXT NOT NULL CHECK (result IN ('valid', 'invalid', 'inactive')),
    reason          TEXT,
    location        TEXT,
    ip              TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX id_verifications_created_idx ON id_verifications (created_at DESC);
CREATE INDEX id_verifications_subject_idx ON id_verifications (subject_user_id, created_at DESC);

/* ---------------- Admissions ---------------- */
CREATE TABLE admission_settings (
    course_id        BIGINT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
    is_open          BOOLEAN NOT NULL DEFAULT FALSE,
    intake_capacity  INT CHECK (intake_capacity IS NULL OR intake_capacity > 0),
    last_date        DATE,
    notes            TEXT,
    updated_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sequential application numbers per year (APP-2026-00042), incremented under row lock.
CREATE TABLE admission_counters (
    year     INT PRIMARY KEY,
    last_seq INT NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

CREATE TABLE admission_applications (
    id                   BIGSERIAL PRIMARY KEY,
    application_no       TEXT NOT NULL UNIQUE,
    course_id            BIGINT NOT NULL REFERENCES courses(id),
    full_name            TEXT NOT NULL,
    date_of_birth        DATE NOT NULL,
    gender               TEXT NOT NULL CHECK (gender IN ('male', 'female', 'other')),
    email                TEXT NOT NULL,
    phone                TEXT NOT NULL,
    address              TEXT NOT NULL,
    guardian_name        TEXT NOT NULL,
    guardian_relation    TEXT,
    guardian_phone       TEXT NOT NULL,
    guardian_email       TEXT,
    previous_school      TEXT NOT NULL,
    previous_board       TEXT NOT NULL,
    marks_percent        NUMERIC(5, 2) NOT NULL CHECK (marks_percent BETWEEN 0 AND 100),
    photo_path           TEXT,
    photo_name           TEXT,
    photo_mime           TEXT,
    marksheet_path       TEXT,
    marksheet_name       TEXT,
    marksheet_mime       TEXT,
    declaration_accepted BOOLEAN NOT NULL CHECK (declaration_accepted),
    status               TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN (
                             'submitted', 'under_review', 'shortlisted', 'approved', 'rejected', 'waitlisted', 'enrolled')),
    remarks              TEXT,
    docs_verified        JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewed_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at          TIMESTAMPTZ,
    student_id           BIGINT UNIQUE REFERENCES students(id),
    enrolled_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    enrolled_at          TIMESTAMPTZ,
    submitted_ip         TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status = 'enrolled') = (student_id IS NOT NULL))
);
CREATE INDEX admission_applications_course_status_idx ON admission_applications (course_id, status);
CREATE INDEX admission_applications_email_idx ON admission_applications (LOWER(email));

CREATE TABLE admission_status_history (
    id             BIGSERIAL PRIMARY KEY,
    application_id BIGINT NOT NULL REFERENCES admission_applications(id) ON DELETE CASCADE,
    from_status    TEXT,
    to_status      TEXT NOT NULL,
    remarks        TEXT,
    changed_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX admission_status_history_app_idx ON admission_status_history (application_id, created_at);

/* ---------------- Leave management ---------------- */
CREATE TABLE leave_types (
    id                BIGSERIAL PRIMARY KEY,
    code              TEXT NOT NULL UNIQUE,
    name              TEXT NOT NULL,
    applies_to        TEXT NOT NULL CHECK (applies_to IN ('staff', 'student')),  -- staff = faculty + non-teaching
    annual_quota      NUMERIC(5, 1) CHECK (annual_quota IS NULL OR annual_quota >= 0), -- NULL = unlimited
    is_paid           BOOLEAN NOT NULL DEFAULT TRUE,
    requires_document BOOLEAN NOT NULL DEFAULT FALSE,
    is_active         BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order        INT NOT NULL DEFAULT 100
);

INSERT INTO leave_types (code, name, applies_to, annual_quota, is_paid, requires_document, sort_order) VALUES
    ('CL', 'Casual leave', 'staff', 12, TRUE, FALSE, 1),
    ('SL', 'Sick leave', 'staff', 10, TRUE, FALSE, 2),
    ('EL', 'Earned leave', 'staff', 15, TRUE, FALSE, 3),
    ('OD', 'On duty', 'staff', NULL, TRUE, FALSE, 4),
    ('LOP', 'Loss of pay', 'staff', NULL, FALSE, FALSE, 5),
    ('ST_MED', 'Medical leave', 'student', NULL, TRUE, FALSE, 11),
    ('ST_PER', 'Personal leave', 'student', NULL, TRUE, FALSE, 12),
    ('ST_OD', 'On duty / event', 'student', NULL, TRUE, FALSE, 13);

CREATE TABLE leave_requests (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT NOT NULL REFERENCES users(id),
    applicant_kind    TEXT NOT NULL CHECK (applicant_kind IN ('student', 'faculty', 'staff')),
    student_id        BIGINT REFERENCES students(id),
    faculty_id        BIGINT REFERENCES faculty(id),
    staff_id          BIGINT REFERENCES staff_members(id),
    department_id     BIGINT REFERENCES departments(id),
    leave_type_id     BIGINT NOT NULL REFERENCES leave_types(id),
    start_date        DATE NOT NULL,
    end_date          DATE NOT NULL,
    half_day          BOOLEAN NOT NULL DEFAULT FALSE,
    half_day_session  TEXT CHECK (half_day_session IN ('morning', 'afternoon')),
    days              NUMERIC(5, 1) NOT NULL CHECK (days > 0),
    reason            TEXT NOT NULL,
    document_path     TEXT,
    document_name     TEXT,
    document_mime     TEXT,
    status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    current_stage     TEXT CHECK (current_stage IN ('hod', 'principal', 'admin')),
    decided_by        BIGINT REFERENCES users(id) ON DELETE SET NULL,
    decided_at        TIMESTAMPTZ,
    decision_remarks  TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_date >= start_date),
    CHECK (NOT half_day OR (start_date = end_date AND half_day_session IS NOT NULL)),
    CHECK ((status = 'pending') = (current_stage IS NOT NULL)),
    CHECK ((applicant_kind = 'student') = (student_id IS NOT NULL))
);
CREATE INDEX leave_requests_user_idx ON leave_requests (user_id, start_date DESC);
CREATE INDEX leave_requests_student_idx ON leave_requests (student_id, start_date) WHERE student_id IS NOT NULL;
CREATE INDEX leave_requests_pending_idx ON leave_requests (current_stage, department_id) WHERE status = 'pending';
CREATE INDEX leave_requests_dates_idx ON leave_requests (start_date, end_date);

CREATE TABLE leave_actions (
    id          BIGSERIAL PRIMARY KEY,
    request_id  BIGINT NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    stage       TEXT,
    action      TEXT NOT NULL CHECK (action IN ('submitted', 'forwarded', 'approved', 'rejected', 'cancelled')),
    remarks     TEXT,
    acted_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX leave_actions_request_idx ON leave_actions (request_id, created_at);
