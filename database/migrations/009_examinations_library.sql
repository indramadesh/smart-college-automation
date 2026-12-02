-- PRD Module 07 (Examinations) and Module 09 (Library + library pass)

/* =========================== EXAMINATIONS =========================== */

-- Configurable grade scale (FR-EXAM: grade per paper, SGPA from credits).
CREATE TABLE exam_grade_scale (
    id          BIGSERIAL PRIMARY KEY,
    grade       TEXT NOT NULL UNIQUE,
    min_percent NUMERIC(5, 2) NOT NULL UNIQUE CHECK (min_percent BETWEEN 0 AND 100),
    grade_point NUMERIC(4, 2) NOT NULL CHECK (grade_point BETWEEN 0 AND 10),
    is_pass     BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO exam_grade_scale (grade, min_percent, grade_point, is_pass) VALUES
    ('O', 90, 10, TRUE), ('A+', 80, 9, TRUE), ('A', 70, 8, TRUE), ('B+', 60, 7, TRUE),
    ('B', 55, 6, TRUE), ('C', 50, 5, TRUE), ('P', 40, 4, TRUE), ('F', 0, 0, FALSE);

CREATE TABLE exams (
    id                    BIGSERIAL PRIMARY KEY,
    name                  TEXT NOT NULL,
    type                  TEXT NOT NULL CHECK (type IN ('internal_1', 'internal_2', 'midterm', 'semester_end', 'practical', 'supplementary')),
    academic_year_id      BIGINT NOT NULL REFERENCES academic_years(id),
    semester              INT CHECK (semester BETWEEN 1 AND 16),
    description           TEXT,
    status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'results_published')),
    created_by            BIGINT REFERENCES users(id),
    schedule_published_at TIMESTAMPTZ,
    schedule_published_by BIGINT REFERENCES users(id),
    results_published_at  TIMESTAMPTZ,
    results_published_by  BIGINT REFERENCES users(id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sections that sit the exam.
CREATE TABLE exam_sections (
    exam_id    BIGINT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    section_id BIGINT NOT NULL REFERENCES sections(id),
    PRIMARY KEY (exam_id, section_id)
);
CREATE INDEX exam_sections_section_idx ON exam_sections (section_id);

-- One paper per subject per exam. It applies to every exam section where the subject is allocated.
CREATE TABLE exam_papers (
    id          BIGSERIAL PRIMARY KEY,
    exam_id     BIGINT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    subject_id  BIGINT NOT NULL REFERENCES subjects(id),
    exam_date   DATE NOT NULL,
    start_time  TIME NOT NULL,
    end_time    TIME NOT NULL,
    max_marks   NUMERIC(6, 2) NOT NULL CHECK (max_marks > 0),
    pass_marks  NUMERIC(6, 2) NOT NULL CHECK (pass_marks >= 0),
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_time > start_time),
    CHECK (pass_marks <= max_marks),
    UNIQUE (exam_id, subject_id)
);
CREATE INDEX exam_papers_date_idx ON exam_papers (exam_date);

-- Rooms used by a paper, with the invigilator for each room (optionally the section seated there).
CREATE TABLE exam_paper_rooms (
    id             BIGSERIAL PRIMARY KEY,
    paper_id       BIGINT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
    classroom_id   BIGINT NOT NULL REFERENCES classrooms(id),
    invigilator_id BIGINT REFERENCES faculty(id),
    section_id     BIGINT REFERENCES sections(id),
    UNIQUE (paper_id, classroom_id)
);
CREATE INDEX exam_paper_rooms_invigilator_idx ON exam_paper_rooms (invigilator_id);

-- FR-EXAM-02: marks per student per paper. Absent rows carry no marks.
CREATE TABLE exam_marks (
    id          BIGSERIAL PRIMARY KEY,
    paper_id    BIGINT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
    student_id  BIGINT NOT NULL REFERENCES students(id),
    marks       NUMERIC(6, 2) CHECK (marks >= 0),
    is_absent   BOOLEAN NOT NULL DEFAULT FALSE,
    entered_by  BIGINT REFERENCES users(id),
    entered_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (paper_id, student_id),
    CHECK ((is_absent AND marks IS NULL) OR (NOT is_absent AND marks IS NOT NULL))
);
CREATE INDEX exam_marks_student_idx ON exam_marks (student_id);

-- FR-EXAM-04: every change to a mark, with who/why.
CREATE TABLE exam_marks_history (
    id          BIGSERIAL PRIMARY KEY,
    paper_id    BIGINT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
    student_id  BIGINT NOT NULL REFERENCES students(id),
    old_marks   NUMERIC(6, 2),
    old_absent  BOOLEAN,
    new_marks   NUMERIC(6, 2),
    new_absent  BOOLEAN NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('entry', 'correction')),
    reason      TEXT,
    changed_by  BIGINT REFERENCES users(id),
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX exam_marks_history_idx ON exam_marks_history (paper_id, student_id, changed_at DESC);

-- Marks lock: a paper's marks for one section are locked once the faculty submits them.
CREATE TABLE exam_mark_submissions (
    paper_id     BIGINT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
    section_id   BIGINT NOT NULL REFERENCES sections(id),
    submitted_by BIGINT REFERENCES users(id),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (paper_id, section_id)
);

-- Hall-ticket eligibility override per student per exam (audited, with reason).
CREATE TABLE exam_eligibility_overrides (
    exam_id     BIGINT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id  BIGINT NOT NULL REFERENCES students(id),
    eligible    BOOLEAN NOT NULL,
    reason      TEXT NOT NULL,
    set_by      BIGINT REFERENCES users(id),
    set_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (exam_id, student_id)
);

/* =========================== LIBRARY =========================== */

-- Borrowing rules by member type (fine in paise per overdue day).
CREATE TABLE library_policies (
    member_type   TEXT PRIMARY KEY CHECK (member_type IN ('student', 'faculty', 'staff')),
    max_books     INT NOT NULL CHECK (max_books BETWEEN 0 AND 100),
    loan_days     INT NOT NULL CHECK (loan_days BETWEEN 1 AND 365),
    max_renewals  INT NOT NULL DEFAULT 2 CHECK (max_renewals BETWEEN 0 AND 10),
    fine_per_day_paise BIGINT NOT NULL DEFAULT 200 CHECK (fine_per_day_paise >= 0)
);
INSERT INTO library_policies (member_type, max_books, loan_days, max_renewals, fine_per_day_paise) VALUES
    ('student', 3, 14, 2, 200), ('faculty', 10, 60, 2, 200), ('staff', 5, 30, 2, 200);

CREATE TABLE library_books (
    id             BIGSERIAL PRIMARY KEY,
    isbn           TEXT,
    title          TEXT NOT NULL,
    authors        TEXT,
    publisher      TEXT,
    publish_year   INT CHECK (publish_year BETWEEN 1400 AND 2100),
    category       TEXT,
    shelf_location TEXT,
    description    TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX library_books_isbn_uq ON library_books (isbn) WHERE isbn IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX library_books_title_idx ON library_books (LOWER(title));

CREATE TABLE library_copies (
    id            BIGSERIAL PRIMARY KEY,
    book_id       BIGINT NOT NULL REFERENCES library_books(id),
    accession_no  TEXT NOT NULL UNIQUE,
    status        TEXT NOT NULL DEFAULT 'available'
                  CHECK (status IN ('available', 'issued', 'reserved', 'lost', 'damaged', 'withdrawn')),
    note          TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX library_copies_book_idx ON library_copies (book_id);

-- Library card per member (user account).
CREATE TABLE library_cards (
    id           BIGSERIAL PRIMARY KEY,
    user_id      BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    card_no      TEXT NOT NULL UNIQUE,
    member_type  TEXT NOT NULL REFERENCES library_policies(member_type),
    valid_until  DATE NOT NULL,
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    status_reason TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE library_loans (
    id            BIGSERIAL PRIMARY KEY,
    copy_id       BIGINT NOT NULL REFERENCES library_copies(id),
    user_id       BIGINT NOT NULL REFERENCES users(id),
    issued_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    due_date      DATE NOT NULL,
    renew_count   INT NOT NULL DEFAULT 0 CHECK (renew_count >= 0),
    returned_at   TIMESTAMPTZ,
    issued_by     BIGINT REFERENCES users(id),
    returned_by   BIGINT REFERENCES users(id),
    lost          BOOLEAN NOT NULL DEFAULT FALSE
);
-- A copy can only be out on one open loan (concurrency guard on top of row locks).
CREATE UNIQUE INDEX library_loans_open_copy_uq ON library_loans (copy_id) WHERE returned_at IS NULL;
CREATE INDEX library_loans_user_idx ON library_loans (user_id, issued_at DESC);
CREATE INDEX library_loans_due_idx ON library_loans (due_date) WHERE returned_at IS NULL;

CREATE TABLE library_fines (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users(id),
    loan_id       BIGINT REFERENCES library_loans(id),
    kind          TEXT NOT NULL CHECK (kind IN ('overdue', 'lost', 'damaged', 'other')),
    amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),
    days_overdue  INT,
    status        TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'waived')),
    paid_method   TEXT CHECK (paid_method IN ('cash', 'wallet')),
    paid_at       TIMESTAMPTZ,
    collected_by  BIGINT REFERENCES users(id),
    waived_by     BIGINT REFERENCES users(id),
    waive_reason  TEXT,
    waived_at     TIMESTAMPTZ,
    note          TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (status <> 'waived' OR waive_reason IS NOT NULL)
);
CREATE UNIQUE INDEX library_fines_overdue_uq ON library_fines (loan_id) WHERE kind = 'overdue';
CREATE INDEX library_fines_user_idx ON library_fines (user_id, status);

-- Holds queue on books whose copies are all out.
CREATE TABLE library_reservations (
    id           BIGSERIAL PRIMARY KEY,
    book_id      BIGINT NOT NULL REFERENCES library_books(id),
    user_id      BIGINT NOT NULL REFERENCES users(id),
    status       TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ready', 'fulfilled', 'cancelled', 'expired')),
    copy_id      BIGINT REFERENCES library_copies(id),
    ready_until  DATE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX library_reservations_open_uq ON library_reservations (book_id, user_id) WHERE status IN ('waiting', 'ready');
CREATE INDEX library_reservations_queue_idx ON library_reservations (book_id, created_at) WHERE status = 'waiting';

-- Entry/exit gate log (library pass scanned at the gate).
CREATE TABLE library_gate_logs (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id),
    direction   TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    scanned_by  BIGINT REFERENCES users(id),
    scanned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX library_gate_logs_day_idx ON library_gate_logs (scanned_at DESC);
CREATE INDEX library_gate_logs_user_idx ON library_gate_logs (user_id, scanned_at DESC);
