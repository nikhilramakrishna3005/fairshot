#!/usr/bin/env bash
# Throwaway visa demo stack: Compose project "fairshot-demo" (database fairshot_demo, own volume,
# frontend on 3977, production-like TTLs: admission 120s, offer 60s). See docs/visa-demo.md.
#
#   scripts/visa-demo.sh up                    build, start, provision the demo slot admin
#   scripts/visa-demo.sh release [options]     schedule a fresh protected release (scripts/visa-demo.mjs)
#   scripts/visa-demo.sh join <slotId> <user>… add demo accounts to a release's waiting room
#   scripts/visa-demo.sh status <slotId>       registration window, entries and inventory
#   scripts/visa-demo.sh reset                 delete the demo database and start fresh
#   scripts/visa-demo.sh down                  stop and delete the demo stack and its volume
#
# Never touches the main stack (port 3000) or the E2E stack.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT=fairshot-demo
export POSTGRES_DB=fairshot_demo
export FRONTEND_HOST_PORT="${DEMO_FRONTEND_PORT:-3977}"
export POSTGRES_HOST_PORT="${DEMO_POSTGRES_PORT:-5977}"
export DEMO_BASE_URL="http://localhost:${FRONTEND_HOST_PORT}"

compose() {
  (cd "$ROOT" && docker compose -p "$PROJECT" -f docker-compose.yml "$@")
}

provision_admin() {
  docker exec -i "${PROJECT}-postgres-1" sh -c \
    'psql -X -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v expected_db=fairshot_demo' \
    < "$ROOT/scripts/sql/visa-test-admin.sql"
}

start() {
  compose up --build -d --wait
  provision_admin
  echo "Visa demo running at $DEMO_BASE_URL"
}

case "${1:-}" in
  up) start ;;
  reset)
    compose down -v
    start
    ;;
  down) compose down -v ;;
  release | join | status)
    node "$ROOT/scripts/visa-demo.mjs" "$@"
    ;;
  *)
    echo "usage: $0 up|release|join|status|reset|down" >&2
    exit 2
    ;;
esac
