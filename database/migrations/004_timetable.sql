-- SCM-TIME-005: timetable

CREATE TABLE classrooms (
    id        BIGSERIAL PRIMARY KEY,
    name      TEXT NOT NULL UNIQUE,
    building  TEXT,
    capacity  INT NOT NULL DEFAULT 60 CHECK (capacity > 0),
    type      TEXT NOT NULL DEFAULT 'lecture' CHECK (type IN ('lecture', 'lab', 'seminar'))
);

CREATE TABLE periods (
    id         BIGSERIAL PRIMARY KEY,
    period_no  INT NOT NULL UNIQUE,
    label      TEXT NOT NULL,
    start_time TIME NOT NULL,
    end_time   TIME NOT NULL,
    is_break   BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (end_time > start_time)
);

-- day_of_week: 1 = Monday ... 7 = Sunday
CREATE TABLE timetable_slots (
    id           BIGSERIAL PRIMARY KEY,
    section_id   BIGINT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
    day_of_week  INT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
    period_id    BIGINT NOT NULL REFERENCES periods(id) ON DELETE CASCADE,
    subject_id   BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    faculty_id   BIGINT NOT NULL REFERENCES faculty(id),
    classroom_id BIGINT REFERENCES classrooms(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (section_id, day_of_week, period_id),    -- a section has one class per period
    UNIQUE (faculty_id, day_of_week, period_id)     -- faculty cannot be in two places
);
-- A classroom cannot host two classes at the same time.
CREATE UNIQUE INDEX timetable_slots_room_uq ON timetable_slots (classroom_id, day_of_week, period_id)
    WHERE classroom_id IS NOT NULL;

CREATE TABLE timetable_publications (
    section_id   BIGINT PRIMARY KEY REFERENCES sections(id) ON DELETE CASCADE,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_by BIGINT REFERENCES users(id)
);
