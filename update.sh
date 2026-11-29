#!/usr/bin/env bash
# Zetatech update script: 
#   (1) Docker update 
#   (2) Local update

set -euo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"

info(){ printf '\033[36m[*]\033[0m %s\n' "$*"; }
ok(){   printf '\033[32m[+]\033[0m %s\n' "$*"; }
warn(){ printf '\033[33m[!]\033[0m %s\n' "$*"; }
die(){  printf '\033[31m[x]\033[0m %s\n' "$*" >&2; exit 1; }
ask(){  local p="$1" d="${2:-}" a; read -rp "$p${d:+ [$d]}: " a; echo "${a:-$d}"; }

BUILD_VERSION="dev"
BUILD_REVISION=""

set_env(){
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" '
    $0 ~ "^" k "=" { print k "=" v; found=1; next }
    { print }
    END { if (!found) print k "=" v }
  ' .env > "$tmp"
  chmod --reference=.env "$tmp" 2>/dev/null || true
  mv "$tmp" .env
}

stamp_version(){
  if ! command -v git >/dev/null 2>&1 || ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    warn "not a git working copy: leaving ZETATECH_VERSION in .env unchanged"
    return 0
  fi
  
  BUILD_VERSION="$(git describe --tags --always --dirty 2>/dev/null || git rev-parse --short HEAD)"
  BUILD_REVISION="$(git rev-parse HEAD 2>/dev/null || true)"
  
  if [ -f .env ]; then
    set_env ZETATECH_VERSION "$BUILD_VERSION"
    [ -n "$BUILD_REVISION" ] && set_env ZETATECH_REVISION "$BUILD_REVISION"
  fi

  ok "Build identity: ${BUILD_VERSION}${BUILD_REVISION:+ ${BUILD_REVISION:0:12}}"
}

sync_repo(){
  [ -d .git ] && command -v git >/dev/null 2>&1 || { warn "not a git working copy, skipping git pull"; return 0; }
  if [ "$(ask 'Pull the latest code? (y/n)' y)" = y ]; then
    if ! git pull --ff-only; then
      cat >&2 <<'RECOVER'
      [!] Git pull failed: local changes detected or outdated repository history. Recover your checkout, then rerun this script.
RECOVER
      die "Aborting: nothing was rebuilt"
    fi
  fi
}

# ── Docker update ───────────────────────────────
update_docker(){
  command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 \
    || die "Docker / Docker compose not detected; install and deploy with ./install.sh first"
  docker buildx version >/dev/null 2>&1 \
    || die "Docker buildx not detected; the image build needs it"
  [ -f .env ] || die ".env not found; run ./install.sh first to complete the initial deployment"

  info "Building the image from this checkout…"
  docker compose build zetatech

  info "Recreating zetatech …"
  docker compose up -d zetatech
  
  ok "Update complete → http://localhost:8787"
  
  info "View logs: docker compose logs -f zetatech"
  info "Clean up old images (optional): docker image prune -f"
}

# ── Local update ──────────────────────────────
update_local(){
  command -v go >/dev/null 2>&1 || die "Go (>=1.26) not detected: https://go.dev/dl/"
  [ -f config.json ] || warn "config.json not found — use ./install.sh instead for a first-time deployment"
  ok "Go: $(go version)"
  LDFLAGS="-X main.version=${BUILD_VERSION}"
  [ -n "${BUILD_REVISION}" ] && LDFLAGS="${LDFLAGS} -X main.revision=${BUILD_REVISION}"

  if command -v npm >/dev/null 2>&1; then
    info "Rebuilding frontend …"
    ( cd client && npm ci --ignore-scripts && npm run build:static )
    rm -rf server/webui/dist && mkdir -p server/webui && cp -r client/out server/webui/dist
    info "Recompiling the embedded single binary version ${BUILD_VERSION} …"
    CGO_ENABLED=0 go build -tags embedui -trimpath -ldflags "${LDFLAGS}" -o zetatech ./cmd/zetatech
  else
    warn "npm not detected: building a backend **without the embedded frontend**"
    CGO_ENABLED=0 go build -ldflags "${LDFLAGS}" -o zetatech ./cmd/zetatech
  fi
  
  ok "Build complete → ./zetatech"
  warn "Restart the running zetatech process to take effect"
}

echo "=============================="
echo "  ZETATECH Update"
echo "  1) Docker update"
echo "  2) Local update"
echo "=============================="
case "$(ask 'Choose' 1)" in
  1) sync_repo; stamp_version; update_docker ;;
  2) sync_repo; stamp_version; update_local ;;
  *) die "invalid choice" ;;
esac