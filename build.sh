#!/usr/bin/env bash
# ZETATECH cross-platform release build script

set -euo pipefail

cd "$(cd "$(dirname "$0")" && pwd)"

info() { printf '\033[36m[*]\033[0m %s\n' "$*"; }
ok()   { printf '\033[32m[+]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage:
  ./build.sh                        Build for the current OS and architecture
  ./build.sh --target linux/amd64   Build one specific target
  ./build.sh --release              Build and package all supported targets

Options:
  --release              Build amd64/arm64 for Linux, macOS, Windows and generate zips
  --target OS/ARCH       Set a single target, e.g. windows/amd64
  --upx                  Force UPX compression
  --no-compress          Disable UPX; use linker trimming only
  --help                 Show this help
EOF
}

RELEASE_TARGETS_DEFAULT="linux/amd64,linux/arm64,darwin/amd64,darwin/arm64,windows/amd64"
ZETATECH_RELEASE="${ZETATECH_RELEASE:-0}"
ZETATECH_COMPRESS="${ZETATECH_COMPRESS:-off}"
ZETATECH_PACKAGE="${ZETATECH_PACKAGE:-0}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --release)
      ZETATECH_RELEASE=1
      ZETATECH_PACKAGE=1
      shift
      ;;
    --target)
      [ "$#" -ge 2 ] || die "--target requires an OS/ARCH argument"
      target_arg="$2"
      case "$target_arg" in
        */*)
          ZETATECH_TARGET_OS="${target_arg%%/*}"
          ZETATECH_TARGET_ARCH="${target_arg##*/}"
          ZETATECH_TARGETS="$target_arg"
          ;;
        *) die "target must be OS/ARCH, e.g. linux/amd64" ;;
      esac
      shift 2
      ;;
    --no-compress)
      ZETATECH_COMPRESS=0
      shift
      ;;
    --upx)
      ZETATECH_COMPRESS=required
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *) die "unknown argument: $1 (use --help for usage)" ;;
  esac
done

command -v go >/dev/null 2>&1 || die "Go not detected requires Go 1.26+"

ZETATECH_GOSUMDB="${ZETATECH_GOSUMDB:-sum.golang.org}"

if [ -z "${ZETATECH_BUILD_VERSION:-}" ]; then
  if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    ZETATECH_BUILD_VERSION="$(git describe --tags --always --dirty)"
  else
    ZETATECH_BUILD_VERSION="dev"
  fi
fi
ZETATECH_BUILD_VERSION="${ZETATECH_BUILD_VERSION#v}"

ZETATECH_REVISION="${ZETATECH_REVISION:-}"
if [ -z "$ZETATECH_REVISION" ] && command -v git >/dev/null 2>&1 \
   && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  ZETATECH_REVISION="$(git rev-parse HEAD 2>/dev/null || true)"
fi

ZETATECH_OUTPUT_DIR="${ZETATECH_OUTPUT_DIR:-dist}"
ZETATECH_PACKAGE_DIR="${ZETATECH_PACKAGE_DIR:-$ZETATECH_OUTPUT_DIR}"
ZETATECH_UPX_ARGS="${ZETATECH_UPX_ARGS:---best --lzma}"

if [ "${ZETATECH_RELEASE}" = "1" ]; then
  ZETATECH_TARGETS="${ZETATECH_TARGETS:-$RELEASE_TARGETS_DEFAULT}"
else
  ZETATECH_TARGET_OS="${ZETATECH_TARGET_OS:-$(GOSUMDB="$ZETATECH_GOSUMDB" go env GOOS)}"
  ZETATECH_TARGET_ARCH="${ZETATECH_TARGET_ARCH:-$(GOSUMDB="$ZETATECH_GOSUMDB" go env GOARCH)}"
  ZETATECH_TARGETS="${ZETATECH_TARGETS:-${ZETATECH_TARGET_OS}/${ZETATECH_TARGET_ARCH}}"
fi

if [ "${ZETATECH_SKIP_FRONTEND:-0}" = "1" ]; then
  [ -d server/webui/dist ] || die "ZETATECH_SKIP_FRONTEND=1 but server/webui/dist does not exist"
else
  command -v npm >/dev/null 2>&1 || die "npm not detected (Node.js/npm required)"

  node_ver="$(node --version 2>/dev/null | sed 's/^v//')"
  node_major="${node_ver%%.*}"
  node_rest="${node_ver#*.}"
  node_minor="${node_rest%%.*}"
  if [ -z "$node_major" ] || [ "$node_major" -lt 20 ] || { [ "$node_major" -eq 20 ] && [ "${node_minor:-0}" -lt 9 ]; }; then
    die "Node.js >= 20.9 required [found ${node_ver:-none}]; or set ZETATECH_SKIP_FRONTEND=1"
  fi

  command -v rsync >/dev/null 2>&1 || die "rsync not detected"

  info "Building frontend"
  if [ "${ZETATECH_SKIP_NPM_CI:-0}" != "1" ]; then
    (cd client && npm ci --ignore-scripts)
  fi
  (cd client && npm run build:static)

  info "Syncing frontend to server/webui/dist"
  mkdir -p server/webui/dist
  rsync -a --delete client/out/ server/webui/dist/
fi

compress_binary() {
  binary="$1"
  goos="$2"

  case "$ZETATECH_COMPRESS" in
    0|off|false|none)
      info "Skipping UPX: $binary"
      return 0
      ;;
    auto|required|true|1) ;;
    *) die "ZETATECH_COMPRESS must be off, auto, or required" ;;
  esac

  if ! command -v upx >/dev/null 2>&1; then
    if [ "$ZETATECH_COMPRESS" = "required" ]; then
      die "ZETATECH_COMPRESS=required but upx was not detected"
    fi
    warn "upx not detected; keeping linker-compressed binary: $binary"
    return 0
  fi

  before=$(wc -c < "$binary" | tr -d ' ')
  upx_args="$ZETATECH_UPX_ARGS"
  [ "$goos" = "darwin" ] && upx_args="$upx_args --force-macos"

  # shellcheck disable=SC2086
  if ! upx $upx_args -- "$binary"; then
    if [ "$ZETATECH_COMPRESS" = "required" ]; then
      die "UPX compression failed: $binary"
    fi
    warn "UPX does not support this target format; keeping uncompressed binary: $binary"
    return 0
  fi

  after=$(wc -c < "$binary" | tr -d ' ')
  ok "UPX compression done: $binary (${before} -> ${after} bytes)"
}

package_binary() {
  binary="$1"
  goos="$2"
  goarch="$3"
  package_name="zetatech-${ZETATECH_BUILD_VERSION}-${goos}-${goarch}"
  package_root="${ZETATECH_PACKAGE_DIR}/${package_name}"
  archive="${ZETATECH_PACKAGE_DIR}/${package_name}.zip"

  command -v zip >/dev/null 2>&1 || die "packaging requires zip"
  rm -rf "$package_root" "$archive"
  mkdir -p "$package_root"

  cp "$binary" "$package_root/"
  if [ "$goos" != "windows" ]; then
    cp start.sh "$package_root/"
    chmod +x "$package_root/start.sh"
  fi
  cp -R skills "$package_root/"
  cp config.example.json "$package_root/"
  if [ -f README.md ]; then cp README.md "$package_root/"; fi

  (cd "$ZETATECH_PACKAGE_DIR" && zip -q -r -9 "$(basename "$archive")" "$(basename "$package_root")")
  rm -rf "$package_root"
  ok "Release archive: $archive"
}

build_target() {
  target="$1"
  case "$target" in
    */*) ;;
    *) die "invalid target: $target (must be OS/ARCH)" ;;
  esac

  goos="${target%%/*}"
  goarch="${target##*/}"
  case "$goos" in
    linux|darwin|windows) ;;
    *) die "unsupported OS: $goos only supported: linux, darwin, windows" ;;
  esac

  binary_name="zetatech"
  [ "$goos" = "windows" ] && binary_name="zetatech.exe"

  if [ -n "${ZETATECH_OUTPUT:-}" ] && [ "$ZETATECH_RELEASE" != "1" ]; then
    output="$ZETATECH_OUTPUT"
  else
    output="${ZETATECH_OUTPUT_DIR}/zetatech-${goos}-${goarch}/${binary_name}"
  fi
  mkdir -p "$(dirname "$output")"

  info "Compiling ${goos}/${goarch}, version ${ZETATECH_BUILD_VERSION}${ZETATECH_REVISION:+ (${ZETATECH_REVISION:0:12})}"
  LDFLAGS="-s -w -buildid= -X main.version=${ZETATECH_BUILD_VERSION}"
  [ -n "${ZETATECH_REVISION:-}" ] && LDFLAGS="${LDFLAGS} -X main.revision=${ZETATECH_REVISION}"

  GOSUMDB="$ZETATECH_GOSUMDB" \
  CGO_ENABLED=0 \
  GOOS="$goos" \
  GOARCH="$goarch" \
  go build \
    -tags embedui \
    -trimpath \
    -ldflags "${LDFLAGS}" \
    -o "$output" \
    ./cmd/zetatech

  compress_binary "$output" "$goos"
  if command -v file >/dev/null 2>&1; then file "$output"; fi
  if [ "$ZETATECH_PACKAGE" = "1" ]; then package_binary "$output" "$goos" "$goarch"; fi
  ok "Build complete: $output"
}

write_checksums() {
  [ "$ZETATECH_PACKAGE" = "1" ] || return 0
  checksum_file="$ZETATECH_PACKAGE_DIR/SHA256SUMS"

  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$ZETATECH_PACKAGE_DIR" && for archive in *.zip; do sha256sum "$archive"; done > "$(basename "$checksum_file")")
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$ZETATECH_PACKAGE_DIR" && for archive in *.zip; do shasum -a 256 "$archive"; done > "$(basename "$checksum_file")")
  else
    warn "Neither sha256sum nor shasum detected; skipping SHA256SUMS"
    return 0
  fi

  ok "Checksum file: $checksum_file"
}

mkdir -p "$ZETATECH_OUTPUT_DIR"
if [ "$ZETATECH_PACKAGE" = "1" ]; then mkdir -p "$ZETATECH_PACKAGE_DIR"; fi

old_ifs="$IFS"
IFS=','
read -r -a targets <<< "$ZETATECH_TARGETS"
IFS="$old_ifs"

[ "${#targets[@]}" -gt 0 ] || die "ZETATECH_TARGETS must not be empty"
for target in "${targets[@]}"; do
  target="${target//[[:space:]]/}"
  [ -n "$target" ] || continue
  build_target "$target"
done

if [ "$ZETATECH_PACKAGE" = "1" ]; then
  write_checksums
  info "Release packages generated in: $ZETATECH_PACKAGE_DIR"
fi