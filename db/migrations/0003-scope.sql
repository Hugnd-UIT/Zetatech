-- The coverage target CTE (contextCoverageCTE / covTargetCTE / scopeTargetCTE)
CREATE INDEX IF NOT EXISTS idx_ts_icp ON task_scope(value) WHERE kind = 'icp';
