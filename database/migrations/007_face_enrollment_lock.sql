-- Re-registration control for face data.
-- After a student's first enrollment (or after they withdraw consent), a new enrollment
-- requires an administrator to unlock it. This stops a student from enrolling someone else's
-- face later to enable proxy attendance.
ALTER TABLE students ADD COLUMN face_enrollment_locked BOOLEAN NOT NULL DEFAULT FALSE;
