-- Per-user access overrides on top of role permissions.
-- 'grant' gives one person a feature their role lacks (e.g. wallet for a lab assistant);
-- 'deny' removes a feature their role has (e.g. no timetable for one staff member).
CREATE TABLE user_permission_overrides (
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission_id BIGINT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    effect        TEXT NOT NULL CHECK (effect IN ('grant', 'deny')),
    granted_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, permission_id)
);

-- Track whether a role's permissions were customised by an administrator (vs. built-in defaults).
ALTER TABLE roles ADD COLUMN customized_at TIMESTAMPTZ;
