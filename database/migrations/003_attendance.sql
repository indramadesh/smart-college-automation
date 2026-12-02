-- SCM-ATT-004: smart attendance (rotating QR + face verification)

-- Biometric data: only accessed by the attendance service, never returned by any API.
CREATE TABLE face_embeddings (
    student_id  BIGINT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    descriptor  JSONB NOT NULL,                 -- 128-d face descriptor (mean of samples)
    samples     INT NOT NULL DEFAULT 1,
    consent_at  TIMESTAMPTZ NOT NULL,           -- explicit biometric consent timestamp
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE attendance_sessions (
    id                BIGSERIAL PRIMARY KEY,
    allocation_id     BIGINT NOT NULL REFERENCES subject_allocations(id),
    subject_id        BIGINT NOT NULL REFERENCES subjects(id),
    section_id        BIGINT NOT NULL REFERENCES sections(id),
    faculty_id        BIGINT NOT NULL REFERENCES faculty(id),
    started_by        BIGINT NOT NULL REFERENCES users(id),
    started_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at        TIMESTAMPTZ NOT NULL,
    closed_at         TIMESTAMPTZ,
    status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
    qr_secret         TEXT NOT NULL,             -- per-session HMAC key for rotating QR tokens
    qr_rotate_seconds INT NOT NULL DEFAULT 15 CHECK (qr_rotate_seconds BETWEEN 5 AND 300),
    require_face      BOOLEAN NOT NULL DEFAULT TRUE,
    topic             TEXT
);
-- Only one active session per section at a time.
CREATE UNIQUE INDEX attendance_sessions_one_active ON attendance_sessions (section_id) WHERE status = 'active';
CREATE INDEX attendance_sessions_faculty_idx ON attendance_sessions (faculty_id, started_at DESC);

CREATE TABLE attendance_records (
    id                BIGSERIAL PRIMARY KEY,
    session_id        BIGINT NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id        BIGINT NOT NULL REFERENCES students(id),
    status            TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
    method            TEXT NOT NULL CHECK (method IN ('qr_face', 'qr', 'manual', 'auto_absent')),
    face_distance     NUMERIC(6, 4),
    marked_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    corrected_by      BIGINT REFERENCES users(id),
    correction_reason TEXT,
    corrected_at      TIMESTAMPTZ,
    UNIQUE (session_id, student_id)               -- FR-ATT-07: no duplicate attendance
);
CREATE INDEX attendance_records_student_idx ON attendance_records (student_id);

-- FR-ATT-10: every scan / face attempt, successful or not.
CREATE TABLE attendance_attempts (
    id          BIGSERIAL PRIMARY KEY,
    session_id  BIGINT REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id  BIGINT REFERENCES students(id) ON DELETE CASCADE,
    stage       TEXT NOT NULL CHECK (stage IN ('scan', 'face')),
    success     BOOLEAN NOT NULL,
    reason      TEXT,
    distance    NUMERIC(6, 4),
    ip          TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX attendance_attempts_session_idx ON attendance_attempts (session_id, created_at DESC);
