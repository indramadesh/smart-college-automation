-- SCM-STU-002, SCM-FAC-003 and academic configuration

CREATE TABLE departments (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    code        TEXT NOT NULL UNIQUE,
    hod_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE TABLE academic_years (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,          -- e.g. 2026-27
    start_date  DATE NOT NULL,
    end_date    DATE NOT NULL,
    is_current  BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (end_date > start_date)
);
CREATE UNIQUE INDEX academic_years_one_current ON academic_years (is_current) WHERE is_current;

CREATE TABLE courses (
    id                 BIGSERIAL PRIMARY KEY,
    department_id      BIGINT NOT NULL REFERENCES departments(id),
    name               TEXT NOT NULL,          -- e.g. B.Tech Computer Science
    code               TEXT NOT NULL UNIQUE,
    duration_semesters INT NOT NULL DEFAULT 8 CHECK (duration_semesters BETWEEN 1 AND 16),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A section is one class group: course + academic year + semester + section letter.
CREATE TABLE sections (
    id               BIGSERIAL PRIMARY KEY,
    course_id        BIGINT NOT NULL REFERENCES courses(id),
    academic_year_id BIGINT NOT NULL REFERENCES academic_years(id),
    semester         INT NOT NULL CHECK (semester BETWEEN 1 AND 16),
    name             TEXT NOT NULL,            -- e.g. A
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (course_id, academic_year_id, semester, name)
);

CREATE TABLE subjects (
    id             BIGSERIAL PRIMARY KEY,
    course_id      BIGINT NOT NULL REFERENCES courses(id),
    semester       INT NOT NULL CHECK (semester BETWEEN 1 AND 16),
    code           TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    credits        INT NOT NULL DEFAULT 3,
    type           TEXT NOT NULL DEFAULT 'theory' CHECK (type IN ('theory', 'lab')),
    hours_per_week INT NOT NULL DEFAULT 3 CHECK (hours_per_week BETWEEN 0 AND 20),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE students (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT NOT NULL UNIQUE REFERENCES users(id),
    student_code    TEXT NOT NULL UNIQUE,
    admission_no    TEXT NOT NULL UNIQUE,
    date_of_birth   DATE,
    gender          TEXT CHECK (gender IN ('male', 'female', 'other')),
    address         TEXT,
    department_id   BIGINT NOT NULL REFERENCES departments(id),
    course_id       BIGINT NOT NULL REFERENCES courses(id),
    section_id      BIGINT REFERENCES sections(id),
    admission_date  DATE,
    status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'inactive', 'graduated', 'suspended', 'dropped')),
    guardian_name   TEXT,
    guardian_phone  TEXT,
    guardian_email  TEXT,
    guardian_relation TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX students_section_idx ON students (section_id);
CREATE INDEX students_department_idx ON students (department_id);

-- Parent portal: links a parent user account to one or more students.
CREATE TABLE student_guardians (
    student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    relation   TEXT,
    PRIMARY KEY (student_id, user_id)
);

CREATE TABLE faculty (
    id               BIGSERIAL PRIMARY KEY,
    user_id          BIGINT NOT NULL UNIQUE REFERENCES users(id),
    faculty_code     TEXT NOT NULL UNIQUE,
    department_id    BIGINT NOT NULL REFERENCES departments(id),
    designation      TEXT,
    qualification    TEXT,
    joined_on        DATE,
    max_weekly_hours INT NOT NULL DEFAULT 18 CHECK (max_weekly_hours BETWEEN 1 AND 60),
    status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'on_leave')),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX faculty_department_idx ON faculty (department_id);

-- Which faculty teaches which subject to which section.
CREATE TABLE subject_allocations (
    id          BIGSERIAL PRIMARY KEY,
    subject_id  BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    section_id  BIGINT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
    faculty_id  BIGINT NOT NULL REFERENCES faculty(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (subject_id, section_id)
);
CREATE INDEX subject_allocations_faculty_idx ON subject_allocations (faculty_id);
