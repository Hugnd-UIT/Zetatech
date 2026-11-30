-- Activities that could not be inserted (the exploration row was missing, or
CREATE TABLE IF NOT EXISTS activity_outbox (
    id BIGSERIAL PRIMARY KEY,
    exploration_id BIGINT NOT NULL,
    payload JSONB NOT NULL,
    last_error TEXT,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activity_outbox_exploration_idx
    ON activity_outbox (exploration_id, id);
