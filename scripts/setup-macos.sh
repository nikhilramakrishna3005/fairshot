#!/usr/bin/env bash
# Prepares a Mac to build, test and benchmark FairShot. Safe to run repeatedly: every step checks
# before it installs. Ubuntu uses scripts/setup-dev-env.sh instead.
#
# Usage: scripts/setup-macos.sh [--check]
#
#   --check   Only report what is ready or missing; install nothing
#
# Installs only project-local or per-user files, without sudo:
#   frontend/node_modules   npm ci, when package-lock.json changed
#   benchmarks/.venv        pinned Python packages of the report generator
#   benchmarks/.tools/k6    pinned k6, checksum-verified; a k6 installed elsewhere is left alone
#   Playwright Chromium     in the per-user Playwright cache, when missing
# System tools (JDK, Node, Python, Docker Desktop, psql) are checked, never installed, and Docker
# Desktop is never started or stopped. Must stay compatible with macOS's Bash 3.2.
set -euo pipefail

K6_VERSION="1.4.2"   # keep in sync with scripts/setup-dev-env.sh
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV="$ROOT/benchmarks/.venv"
K6="$ROOT/benchmarks/.tools/k6"
CHECK_ONLY=false
PROBLEMS=0

case "${1:-}" in
    "") ;;
    --check) CHECK_ONLY=true ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

log() { printf '[setup] %s\n' "$*"; }
fail() { printf '[setup] ERROR: %s\n' "$*" >&2; exit 1; }
missing() { printf '[setup] MISSING: %s\n' "$*" >&2; PROBLEMS=$((PROBLEMS + 1)); }
sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
stamp_matches() { [ -f "$1" ] && [ "$(cat "$1")" = "$2" ]; }

[ "$(uname -s)" = Darwin ] || fail "this script is for macOS; on Ubuntu run scripts/setup-dev-env.sh"

# --- System tools: checked, never installed --------------------------------------------------------
java_major="$(javac -version 2>&1 | sed -nE 's/^javac ([0-9]+).*/\1/p')" || true
if [ "${java_major:-0}" -ge 21 ]; then log "JDK $java_major"; else
    missing "JDK 21+ (for example: brew install --cask temurin@21, which asks for your password)"; fi

NODE_READY=false
if command -v node >/dev/null && command -v npm >/dev/null \
        && node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)'; then
    NODE_READY=true
    log "Node $(node -v), npm $(npm -v)"
else
    missing "Node 22.18+ (for example: brew install node)"
fi

# The pinned numpy and contourpy need Python 3.12+.
PYTHON_READY=false
if command -v python3 >/dev/null && python3 -c 'import sys; sys.exit(sys.version_info < (3, 12))'; then
    PYTHON_READY=true
    log "$(python3 --version)"
else
    missing "Python 3.12+ (for example: brew install python@3.12)"
fi

if command -v psql >/dev/null; then log "$(psql --version)"; else
    log "psql not found (optional: the project scripts use psql inside the container)"; fi

if ! docker compose version >/dev/null 2>&1; then
    missing "Docker Desktop with Compose v2 (https://docs.docker.com/desktop/setup/install/mac-install/)"
elif ! docker info >/dev/null 2>&1; then
    missing "a running Docker daemon: start Docker Desktop, then rerun this script"
else
    log "Docker $(docker version --format '{{.Server.Version}}'), Compose $(docker compose version --short)"
fi

# --- Project dependencies ----------------------------------------------------------------------------
LOCK_STAMP="$ROOT/frontend/node_modules/.fairshot-lock-sha256"
LOCK_SHA="$(sha256 "$ROOT/frontend/package-lock.json")"
NPM_READY=false
if stamp_matches "$LOCK_STAMP" "$LOCK_SHA"; then
    NPM_READY=true
elif [ "$CHECK_ONLY" = true ] || [ "$NODE_READY" = false ]; then
    missing "frontend npm dependencies for the current package-lock.json"
else
    log "Installing frontend npm dependencies (npm ci)"
    (cd "$ROOT/frontend" && npm ci --no-audit --no-fund --loglevel=error)
    echo "$LOCK_SHA" > "$LOCK_STAMP"
    NPM_READY=true
fi
[ "$NPM_READY" = false ] || log "Frontend npm dependencies"

REQ_STAMP="$VENV/.fairshot-requirements-sha256"
REQ_SHA="$(sha256 "$ROOT/benchmarks/requirements.txt")"
if [ -x "$VENV/bin/python" ] && stamp_matches "$REQ_STAMP" "$REQ_SHA"; then
    log "$("$VENV/bin/python" --version) (benchmarks/.venv)"
elif [ "$CHECK_ONLY" = true ] || [ "$PYTHON_READY" = false ]; then
    missing "benchmark Python dependencies (benchmarks/.venv)"
else
    log "Installing benchmark report dependencies into benchmarks/.venv"
    python3 -m venv "$VENV"
    "$VENV/bin/pip" install -q --disable-pip-version-check -r "$ROOT/benchmarks/requirements.txt"
    echo "$REQ_SHA" > "$REQ_STAMP"
fi

if [ -x "$K6" ] && [ "$("$K6" version | awk '{print $2}')" = "v$K6_VERSION" ]; then
    log "k6 v$K6_VERSION (benchmarks/.tools)"
elif [ "$CHECK_ONLY" = true ]; then
    missing "k6 v$K6_VERSION (benchmarks/.tools/k6)"
else
    case "$(uname -m)" in
        arm64) k6_arch=arm64 ;;
        x86_64) k6_arch=amd64 ;;
        *) fail "no k6 build for $(uname -m)" ;;
    esac
    log "Installing k6 v$K6_VERSION ($k6_arch) into benchmarks/.tools"
    name="k6-v$K6_VERSION-macos-$k6_arch"
    base="https://github.com/grafana/k6/releases/download/v$K6_VERSION"
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    curl -fsSL "$base/$name.zip" -o "$tmp/$name.zip"
    curl -fsSL "$base/k6-v$K6_VERSION-checksums.txt" -o "$tmp/checksums.txt"
    expected="$(awk -v f="$name.zip" '$2 == f {print $1}' "$tmp/checksums.txt")"
    [ -n "$expected" ] && [ "$(sha256 "$tmp/$name.zip")" = "$expected" ] || fail "k6 checksum mismatch"
    unzip -q "$tmp/$name.zip" -d "$tmp"
    mkdir -p "$(dirname "$K6")"
    install -m 0755 "$tmp/$name/k6" "$K6"
    "$K6" version >/dev/null || fail "the installed k6 does not run"
fi

if [ "$NPM_READY" = true ]; then
    chromium="$(cd "$ROOT/frontend" && node -e 'console.log(require("@playwright/test").chromium.executablePath())')"
    if [ -x "$chromium" ]; then
        log "Playwright Chromium"
    elif [ "$CHECK_ONLY" = true ]; then
        missing "Playwright Chromium"
    else
        log "Installing Playwright Chromium"
        (cd "$ROOT/frontend" && npx playwright install chromium)
    fi
fi

if [ "$PROBLEMS" -gt 0 ]; then
    fail "$PROBLEMS item(s) missing; see above"
fi
log "Ready"
