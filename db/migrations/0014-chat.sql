-- Inbound chat bridges (issue #5): an operator drives ZETATECH from a chat app.
CREATE TABLE IF NOT EXISTS chat_bridges (
    id             BIGSERIAL PRIMARY KEY,
    kind           TEXT NOT NULL UNIQUE,
    enabled        BOOLEAN NOT NULL DEFAULT false,
    config         JSONB NOT NULL DEFAULT '{}'::jsonb,
    allowed_chats  JSONB NOT NULL DEFAULT '[]'::jsonb,
    poll_offset    BIGINT NOT NULL DEFAULT 0,
    config_version BIGINT NOT NULL DEFAULT 1,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Chat bridge, part 2 (issue #5): per-user access in groups, and the task each
ALTER TABLE chat_bridges ADD COLUMN IF NOT EXISTS allowed_users JSONB NOT NULL DEFAULT '[]'::jsonb;

-- chat_bridge_chats keeps the task a chat selected with /task, so the
CREATE TABLE IF NOT EXISTS chat_bridge_chats (
    kind       TEXT NOT NULL REFERENCES chat_bridges(kind) ON DELETE CASCADE,
    chat_id    TEXT NOT NULL,
    task_id    BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (kind, chat_id)
);
CREATE INDEX IF NOT EXISTS chat_bridge_chats_task_idx ON chat_bridge_chats(task_id);

-- Chat bridge (issue #5): what may leave ZETATECH as free-form text.
ALTER TABLE chat_bridges ADD COLUMN IF NOT EXISTS share_text BOOLEAN NOT NULL DEFAULT false;

-- Chat bridge, part 3 (issue #5): approval requests pushed to chats with
CREATE TABLE IF NOT EXISTS chat_bridge_approvals (
    id           BIGSERIAL PRIMARY KEY,
    kind         TEXT NOT NULL REFERENCES chat_bridges(kind) ON DELETE CASCADE,
    chat_id      TEXT NOT NULL,
    pending_id   BIGINT NOT NULL REFERENCES intercept_pending(id) ON DELETE CASCADE,
    nonce_hash   TEXT NOT NULL UNIQUE,
    message_id   TEXT NOT NULL DEFAULT '',
    message_text TEXT NOT NULL DEFAULT '',
    expires_at   TIMESTAMPTZ NOT NULL,
    closed_at    TIMESTAMPTZ,
    closed_by    TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (kind, chat_id, pending_id)
);
CREATE INDEX IF NOT EXISTS chat_bridge_approvals_open_idx ON chat_bridge_approvals(kind) WHERE closed_at IS NULL;

-- The chat type decides whether a chat can act on a push: a group needs at
ALTER TABLE chat_bridge_chats ADD COLUMN IF NOT EXISTS chat_type TEXT NOT NULL DEFAULT '';
