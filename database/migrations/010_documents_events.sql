-- SCM-DOC-019: Documents & certificates, and Events & college credits.

/* ======================= Documents & certificates ======================= */

CREATE TABLE certificate_types (
    id             BIGSERIAL PRIMARY KEY,
    key            TEXT NOT NULL UNIQUE,                       -- e.g. bonafide
    code           TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{2,6}$'),  -- used in serial numbers, e.g. BON
    name           TEXT NOT NULL,
    title          TEXT NOT NULL,                              -- heading printed on the certificate
    body_template  TEXT NOT NULL,                              -- with {{placeholders}}
    requires_hod   BOOLEAN NOT NULL DEFAULT FALSE,             -- HOD approval before office review
    fee_paise      BIGINT NOT NULL DEFAULT 0 CHECK (fee_paise >= 0),   -- informational
    is_requestable BOOLEAN NOT NULL DEFAULT TRUE,              -- false = issued by the system only (e.g. event participation)
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE certificate_requests (
    id            BIGSERIAL PRIMARY KEY,
    student_id    BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    type_id       BIGINT NOT NULL REFERENCES certificate_types(id),
    purpose       TEXT NOT NULL CHECK (length(purpose) BETWEEN 3 AND 500),
    details       TEXT,                                        -- extra info (custom certificates)
    status        TEXT NOT NULL DEFAULT 'submitted'
                  CHECK (status IN ('submitted', 'hod_review', 'office_review', 'approved', 'rejected', 'issued', 'cancelled')),
    requested_by  BIGINT NOT NULL REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX certificate_requests_student_idx ON certificate_requests (student_id, created_at DESC);
CREATE INDEX certificate_requests_status_idx ON certificate_requests (status);

-- Workflow history: one row per transition, with remarks.
CREATE TABLE certificate_request_history (
    id           BIGSERIAL PRIMARY KEY,
    request_id   BIGINT NOT NULL REFERENCES certificate_requests(id) ON DELETE CASCADE,
    from_status  TEXT,
    to_status    TEXT NOT NULL,
    action       TEXT NOT NULL,
    remarks      TEXT,
    actor_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX certificate_request_history_req_idx ON certificate_request_history (request_id, id);

-- Sequential serial numbers per type per year (row-locked upsert).
CREATE TABLE certificate_counters (
    type_id   BIGINT NOT NULL REFERENCES certificate_types(id) ON DELETE CASCADE,
    year      INT NOT NULL,
    last_seq  INT NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    PRIMARY KEY (type_id, year)
);

CREATE TABLE certificates (
    id                 BIGSERIAL PRIMARY KEY,
    type_id            BIGINT NOT NULL REFERENCES certificate_types(id),
    student_id         BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    request_id         BIGINT UNIQUE REFERENCES certificate_requests(id) ON DELETE SET NULL,
    event_id           BIGINT,                                 -- participation certificates (FK added below)
    serial_no          TEXT NOT NULL UNIQUE,
    verification_code  TEXT NOT NULL UNIQUE,
    title              TEXT NOT NULL,                          -- rendered snapshot
    body               TEXT NOT NULL,                          -- rendered snapshot (later profile edits don't change it)
    student_name       TEXT NOT NULL,                          -- snapshot
    student_code       TEXT NOT NULL,                          -- snapshot
    status             TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'revoked')),
    issued_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    issued_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at         TIMESTAMPTZ,
    revoked_by         BIGINT REFERENCES users(id) ON DELETE SET NULL,
    revoke_reason      TEXT,
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX certificates_student_idx ON certificates (student_id, issued_at DESC);

-- Who viewed / printed a certificate and when.
CREATE TABLE certificate_print_log (
    id              BIGSERIAL PRIMARY KEY,
    certificate_id  BIGINT NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
    user_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
    action          TEXT NOT NULL DEFAULT 'print' CHECK (action IN ('print', 'download')),
    ip              TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX certificate_print_log_cert_idx ON certificate_print_log (certificate_id, created_at DESC);

-- Student document storage (marksheets, ID proof...), verified by office staff.
CREATE TABLE student_documents (
    id           BIGSERIAL PRIMARY KEY,
    student_id   BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    doc_type     TEXT NOT NULL CHECK (doc_type IN ('marksheet', 'id_proof', 'address_proof', 'photo', 'transfer_certificate',
                                                   'caste_certificate', 'income_certificate', 'medical', 'other')),
    title        TEXT NOT NULL,
    file_path    TEXT NOT NULL,
    file_name    TEXT NOT NULL,
    mime_type    TEXT,
    size_bytes   BIGINT,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
    remarks      TEXT,
    uploaded_by  BIGINT NOT NULL REFERENCES users(id),
    verified_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
    verified_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at   TIMESTAMPTZ
);
CREATE INDEX student_documents_student_idx ON student_documents (student_id) WHERE deleted_at IS NULL;

INSERT INTO certificate_types (key, code, name, title, body_template, requires_hod, fee_paise, is_requestable) VALUES
('bonafide', 'BON', 'Bonafide Certificate', 'BONAFIDE CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a bonafide student of {{institution_name}}, studying in {{course_name}}, class {{section_label}}, during the academic year {{academic_year}}.' || E'\n\n' || 'This certificate is issued on request for the purpose of {{purpose}}.',
 FALSE, 5000, TRUE),
('study_conduct', 'SCC', 'Study & Conduct Certificate', 'STUDY AND CONDUCT CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) has been a student of {{institution_name}} in {{course_name}} ({{department_name}}), class {{section_label}}, during the academic year {{academic_year}}.' || E'\n\n' || 'During this period the student''s conduct and character were found to be good. Issued for the purpose of {{purpose}}.',
 TRUE, 5000, TRUE),
('transfer', 'TC', 'Transfer Certificate', 'TRANSFER CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}, Admission No. {{admission_no}}) was a student of {{institution_name}} in {{course_name}}, class {{section_label}}, academic year {{academic_year}}.' || E'\n\n' || 'The student has paid all dues to the institution and is granted this Transfer Certificate on request for the purpose of {{purpose}}. The student''s conduct during the period of study was good.',
 TRUE, 20000, TRUE),
('noc', 'NOC', 'No Objection Certificate', 'NO OBJECTION CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a student of {{course_name}}, class {{section_label}}, at {{institution_name}} for the academic year {{academic_year}}.' || E'\n\n' || 'The institution has no objection to the student {{purpose}}.',
 TRUE, 10000, TRUE),
('character', 'CHR', 'Character Certificate', 'CHARACTER CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a student of {{institution_name}} in {{course_name}}. To the best of our knowledge, the student bears a good moral character and has not been subject to any disciplinary action.' || E'\n\n' || 'Issued for the purpose of {{purpose}}.',
 FALSE, 5000, TRUE),
('course_completion', 'CCC', 'Course Completion Certificate', 'COURSE COMPLETION CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) has completed the programme {{course_name}} ({{department_name}}) at {{institution_name}}.' || E'\n\n' || 'Issued for the purpose of {{purpose}}.',
 TRUE, 10000, TRUE),
('fee_structure', 'FSL', 'Fee Structure Letter', 'FEE STRUCTURE LETTER',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a student of {{course_name}}, class {{section_label}}, at {{institution_name}} for the academic year {{academic_year}}.' || E'\n\n' || 'The fee structure for the programme is as per the institution''s approved schedule for {{academic_year}}. This letter is issued for the purpose of {{purpose}}.',
 FALSE, 0, TRUE),
('internship', 'INT', 'Internship Letter', 'INTERNSHIP PERMISSION LETTER',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a student of {{course_name}} ({{department_name}}), class {{section_label}}, at {{institution_name}}.' || E'\n\n' || 'The institution permits the student to undertake an internship: {{purpose}}. We request the organisation to extend the necessary cooperation.',
 TRUE, 0, TRUE),
('custom', 'CUS', 'Custom Certificate', 'CERTIFICATE',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) is a student of {{course_name}}, class {{section_label}}, at {{institution_name}}.' || E'\n\n' || '{{details}}' || E'\n\n' || 'Issued for the purpose of {{purpose}}.',
 TRUE, 0, TRUE),
('participation', 'PAR', 'Event Participation Certificate', 'CERTIFICATE OF PARTICIPATION',
 'This is to certify that {{full_name}} (Student ID: {{student_code}}) of {{course_name}}, class {{section_label}}, participated in "{{event_title}}" organised by {{organizer}} at {{institution_name}} on {{event_date}}.{{position_text}}',
 FALSE, 0, FALSE);

/* ======================= Events & college credits ======================= */

CREATE TABLE events (
    id                     BIGSERIAL PRIMARY KEY,
    title                  TEXT NOT NULL,
    description            TEXT,
    category               TEXT NOT NULL CHECK (category IN ('technical', 'cultural', 'sports', 'workshop', 'seminar', 'nss_ncc',
                                                             'hackathon', 'club', 'other')),
    organizer              TEXT NOT NULL,                     -- department or club name
    department_id          BIGINT REFERENCES departments(id), -- organising department (HOD of it may manage)
    coordinator_user_id    BIGINT REFERENCES users(id),
    venue                  TEXT,
    start_at               TIMESTAMPTZ NOT NULL,
    end_at                 TIMESTAMPTZ NOT NULL,
    registration_deadline  TIMESTAMPTZ NOT NULL,
    capacity               INT CHECK (capacity IS NULL OR capacity > 0),
    audience               TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'department', 'course')),
    audience_department_id BIGINT REFERENCES departments(id),
    audience_course_id     BIGINT REFERENCES courses(id),
    participation_credits  NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (participation_credits >= 0),
    winner_credits_1       NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (winner_credits_1 >= 0),
    winner_credits_2       NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (winner_credits_2 >= 0),
    winner_credits_3       NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (winner_credits_3 >= 0),
    status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'completed', 'cancelled')),
    qr_secret              TEXT NOT NULL,                     -- per-event HMAC key for the rotating self check-in QR
    created_by             BIGINT NOT NULL REFERENCES users(id),
    completed_at           TIMESTAMPTZ,
    cancelled_reason       TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_at > start_at),
    CHECK (registration_deadline <= end_at),
    CHECK (audience <> 'department' OR audience_department_id IS NOT NULL),
    CHECK (audience <> 'course' OR audience_course_id IS NOT NULL)
);
CREATE INDEX events_status_start_idx ON events (status, start_at);

CREATE TABLE event_registrations (
    id              BIGSERIAL PRIMARY KEY,
    event_id        BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    student_id      BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    status          TEXT NOT NULL CHECK (status IN ('registered', 'waitlisted', 'cancelled')),
    queued_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),     -- waitlist order
    attended_at     TIMESTAMPTZ,
    checkin_method  TEXT CHECK (checkin_method IN ('pass', 'code', 'self_qr')),
    checked_in_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    position        INT CHECK (position BETWEEN 1 AND 3),   -- winners
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, student_id),
    CHECK (attended_at IS NULL OR status = 'registered'),
    CHECK (position IS NULL OR attended_at IS NOT NULL)
);
CREATE INDEX event_registrations_student_idx ON event_registrations (student_id);
CREATE UNIQUE INDEX event_registrations_position_uq ON event_registrations (event_id, position) WHERE position IS NOT NULL;

-- Immutable credit ledger: corrections are reversal entries, never updates or deletes.
CREATE TABLE credit_ledger (
    id           BIGSERIAL PRIMARY KEY,
    student_id   BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    event_id     BIGINT REFERENCES events(id),
    source       TEXT NOT NULL CHECK (source IN ('event_participation', 'event_position', 'manual', 'reversal')),
    category     TEXT NOT NULL,
    credits      NUMERIC(6,2) NOT NULL CHECK (credits <> 0),
    reason       TEXT NOT NULL,
    awarded_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
    reverses_id  BIGINT UNIQUE REFERENCES credit_ledger(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((source = 'reversal') = (reverses_id IS NOT NULL)),
    CHECK (source NOT IN ('event_participation', 'event_position') OR event_id IS NOT NULL)
);
CREATE INDEX credit_ledger_student_idx ON credit_ledger (student_id);
-- Each event awards a student participation credit at most once, and position credit at most once.
CREATE UNIQUE INDEX credit_ledger_event_once_uq ON credit_ledger (event_id, student_id, source)
    WHERE source IN ('event_participation', 'event_position');

CREATE FUNCTION credit_ledger_immutable() RETURNS trigger AS $$
BEGIN
    -- Escape hatch for test cleanup / data erasure only: SET LOCAL app.allow_ledger_delete = 'on'.
    IF TG_OP = 'DELETE' AND current_setting('app.allow_ledger_delete', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'credit_ledger is append-only (use a reversal entry)';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER credit_ledger_no_update_delete
    BEFORE UPDATE OR DELETE ON credit_ledger
    FOR EACH ROW EXECUTE FUNCTION credit_ledger_immutable();

ALTER TABLE certificates
    ADD CONSTRAINT certificates_event_fk FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX certificates_event_student_uq ON certificates (event_id, student_id) WHERE event_id IS NOT NULL;
