-- Partial covering indexes proved via EXPLAIN (ANALYZE, BUFFERS) on seeded

CREATE INDEX IF NOT EXISTS idx_act_result_created
    ON activity(created_at)
    INCLUDE (input_tokens, output_tokens, cache_read_tokens)
    WHERE kind = 'result';

CREATE INDEX IF NOT EXISTS idx_conv_act_result
    ON conversation_activities(conversation_id)
    INCLUDE (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
    WHERE kind = 'result';

CREATE INDEX IF NOT EXISTS idx_llm_usage_judge_ts
    ON llm_usage(ts)
    INCLUDE (input_tokens, output_tokens, cache_read, cache_write)
    WHERE worker = 'judge';
