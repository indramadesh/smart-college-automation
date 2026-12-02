-- SCM-COMM-012: announcements and in-app notifications

CREATE TABLE announcements (
    id            BIGSERIAL PRIMARY KEY,
    title         TEXT NOT NULL,
    body          TEXT NOT NULL,
    audience      TEXT NOT NULL DEFAULT 'all'
                  CHECK (audience IN ('all', 'role', 'department', 'section')),
    audience_ref  TEXT,          -- role key / department id / section id
    priority      TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'emergency')),
    created_by    BIGINT NOT NULL REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ
);

CREATE TABLE notifications (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        TEXT NOT NULL,   -- attendance, timetable, assignment, announcement, system
    title       TEXT NOT NULL,
    body        TEXT,
    link        TEXT,
    read_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

-- Per-user opt-out by type and channel (only 'in_app' channel is active today).
CREATE TABLE notification_preferences (
    user_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type     TEXT NOT NULL,
    channel  TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'email', 'sms', 'whatsapp')),
    enabled  BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (user_id, type, channel)
);
