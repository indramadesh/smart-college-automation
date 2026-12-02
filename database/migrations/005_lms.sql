-- SCM-LMS-006: learning materials, assignments, submissions

CREATE TABLE materials (
    id           BIGSERIAL PRIMARY KEY,
    subject_id   BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    section_id   BIGINT REFERENCES sections(id) ON DELETE CASCADE,   -- NULL = all sections of the subject
    title        TEXT NOT NULL,
    description  TEXT,
    category     TEXT NOT NULL DEFAULT 'notes'
                 CHECK (category IN ('notes', 'slides', 'video', 'reference', 'recording', 'other')),
    file_path    TEXT,          -- stored file name inside UPLOAD_DIR (never exposed directly)
    file_name    TEXT,
    mime_type    TEXT,
    size_bytes   BIGINT,
    external_url TEXT,          -- e.g. video link
    uploaded_by  BIGINT NOT NULL REFERENCES users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at   TIMESTAMPTZ,
    CHECK (file_path IS NOT NULL OR external_url IS NOT NULL)
);
CREATE INDEX materials_subject_idx ON materials (subject_id) WHERE deleted_at IS NULL;

CREATE TABLE assignments (
    id          BIGSERIAL PRIMARY KEY,
    subject_id  BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    section_id  BIGINT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT,
    due_at      TIMESTAMPTZ NOT NULL,
    max_marks   NUMERIC(6, 2) NOT NULL DEFAULT 10 CHECK (max_marks > 0),
    allow_late  BOOLEAN NOT NULL DEFAULT FALSE,
    file_path   TEXT,
    file_name   TEXT,
    mime_type   TEXT,
    created_by  BIGINT NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);
CREATE INDEX assignments_section_idx ON assignments (section_id, due_at) WHERE deleted_at IS NULL;

-- FR-LMS-03: authorized per-student deadline extensions
CREATE TABLE assignment_extensions (
    assignment_id  BIGINT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
    student_id     BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    extended_until TIMESTAMPTZ NOT NULL,
    granted_by     BIGINT NOT NULL REFERENCES users(id),
    PRIMARY KEY (assignment_id, student_id)
);

-- FR-LMS-05: every submission is kept (version increments on resubmission).
CREATE TABLE submissions (
    id            BIGSERIAL PRIMARY KEY,
    assignment_id BIGINT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
    student_id    BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    version       INT NOT NULL DEFAULT 1,
    text_answer   TEXT,
    file_path     TEXT,
    file_name     TEXT,
    mime_type     TEXT,
    submitted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_late       BOOLEAN NOT NULL DEFAULT FALSE,
    marks         NUMERIC(6, 2),
    feedback      TEXT,
    graded_by     BIGINT REFERENCES users(id),
    graded_at     TIMESTAMPTZ,
    UNIQUE (assignment_id, student_id, version),
    CHECK (text_answer IS NOT NULL OR file_path IS NOT NULL)
);
