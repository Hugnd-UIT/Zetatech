#!/usr/bin/env bash
# ZETATECH dev mode: backend (:8787) + proxy (:8788) + frontend (:3000)

set -euo pipefail
cd "$(dirname "$0")"

cleanup() {
  kill 0 2>/dev/null || true
}
trap cleanup EXIT INT TERM

go run ./cmd/zetatech -addr :8787 -proxy 127.0.0.1:8788 &

( cd client && npm run dev ) &

echo "[dev] backend :8787 / proxy :8788 / frontend http://localhost:3000 (Ctrl-C to exit)"
wait