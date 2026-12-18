#!/usr/bin/env bash
# Controls the isolated benchmark stack (Compose project "fairshot-bench", database
# fairshot_bench, its own volume). The normal stack and its demo data are never touched.
#
# Usage: benchmarks/bench-env.sh <command>
#   up                     Build and start the benchmark stack, then install the bench schema
#   down                   Stop it, keeping the benchmark database volume
#   status                 Show containers and the bench schema marker
#   psql                   Open psql on the benchmark database
#   reset-run-state --yes  Delete holds, bookings, payments and events; seeded data stays
#   reset --yes            Delete the benchmark database volume and start from scratch
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

usage() { sed -n '2,12p' "$0"; exit 2; }
require_yes() {
    [ "${1:-}" = "--yes" ] || bench_fail "'$2' is destructive for the benchmark database; rerun with --yes"
}

install_bench_schema() {
    cat "$BENCH_SQL/guard.sql" "$BENCH_SQL/bench-schema.sql" | bench_psql
}

up() {
    bench_compose up --build -d --wait
    install_bench_schema
    bench_psql -c "INSERT INTO bench.build (backend_tree, frontend_tree) VALUES ('$(bench_source_tree backend)', '$(bench_source_tree frontend)')
                   ON CONFLICT (singleton) DO UPDATE SET backend_tree = excluded.backend_tree,
                       frontend_tree = excluded.frontend_tree, built_at = excluded.built_at"
    bench_log "Benchmark stack is up: API at http://127.0.0.1:${FRONTEND_HOST_PORT}/api, database $POSTGRES_DB on 127.0.0.1:${POSTGRES_HOST_PORT}"
}

case "${1:-}" in
    up) up ;;
    down) bench_compose down ;;
    status)
        bench_compose ps
        bench_require_running
        bench_psql -c "SELECT database_name, created_at FROM bench.environment" \
            || bench_log "bench schema not installed yet (run: benchmarks/bench-env.sh up)"
        ;;
    psql) bench_require_running; bench_compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" ;;
    reset-run-state)
        require_yes "${2:-}" reset-run-state
        bench_require_running
        cat "$BENCH_SQL/guard.sql" "$BENCH_SQL/reset-run-state.sql" | bench_psql
        bench_log "Run state cleared; seeded accounts and inventory kept"
        ;;
    reset)
        require_yes "${2:-}" reset
        # down -v removes only volumes of the fairshot-bench project.
        bench_compose down -v
        up
        ;;
    *) usage ;;
esac
