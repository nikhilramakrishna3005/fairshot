#!/usr/bin/env bash
# Isolated Playwright stack: Compose project "fairshot-e2e" with its own database volume
# (POSTGRES_DB=fairshot_e2e), short fair-sale TTLs (docker-compose.e2e.yml) and its own host
# ports, so end-to-end tests never touch the demo stack on port 3000.
#
#   scripts/e2e-stack.sh up      build and start (keeps existing test data)
#   scripts/e2e-stack.sh down    stop (keeps the volume)
#   scripts/e2e-stack.sh reset   stop, delete the volume, start fresh
#   scripts/e2e-stack.sh url     print the base URL Playwright should use
#
# POSTGRES_USER / POSTGRES_PASSWORD come from .env, like the main stack. Ports can be overridden
# with E2E_FRONTEND_PORT / E2E_POSTGRES_PORT.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT=fairshot-e2e
export POSTGRES_DB=fairshot_e2e
export FRONTEND_HOST_PORT="${E2E_FRONTEND_PORT:-3200}"
export POSTGRES_HOST_PORT="${E2E_POSTGRES_PORT:-5434}"

compose() {
  (cd "$ROOT" && docker compose -p "$PROJECT" -f docker-compose.yml -f docker-compose.e2e.yml "$@")
}

case "${1:-}" in
  up) compose up --build -d --wait ;;
  down) compose down ;;
  reset)
    compose down -v
    compose up --build -d --wait
    ;;
  url) echo "http://localhost:${FRONTEND_HOST_PORT}" ;;
  *)
    echo "usage: $0 up|down|reset|url" >&2
    exit 2
    ;;
esac
