#!/usr/bin/env bash
# Applies [harden] intercept rules and skill visibility (idempotent), then restarts zetatech.
# Do not source .env; read POSTGRES_USER and POSTGRES_DB from the postgres container env.
set -euo pipefail
cd "$(dirname "$0")/.."

# Expand container env vars inside the container shell only.
docker compose exec -T postgres sh -c \
  'exec psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < harden/rules.sql

docker compose restart zetatech

docker compose exec -T postgres sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT id, name, action, priority, timeout_seconds, timeout_action
FROM intercept_rules WHERE name LIKE '[harden]%' ORDER BY priority DESC;
SQL
