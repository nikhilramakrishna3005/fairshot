# Shared helpers for benchmark scripts. Source it; do not execute it.
# shellcheck shell=bash

# Variables below are used by the scripts that source this file.
# shellcheck disable=SC2034
{
BENCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$BENCH_DIR/.." && pwd)"
BENCH_PROJECT="fairshot-bench"
BENCH_ENV_FILE="$BENCH_DIR/bench.env"
BENCH_SQL="$BENCH_DIR/sql"
}

bench_fail() { printf '[bench] ERROR: %s\n' "$*" >&2; exit 2; }
bench_log() { printf '[bench] %s\n' "$*"; }

set -a
# shellcheck source-path=SCRIPTDIR source=bench.env
. "$BENCH_ENV_FILE"
set +a

# Safeguards: a fixed project name distinct from the normal stack, and a database name that the
# SQL guard (sql/guard.sql) also checks from inside the database.
[ "$BENCH_PROJECT" != "movie-booking" ] || bench_fail "benchmark project name must differ from the normal stack"
case "$POSTGRES_DB" in
    *_bench) ;;
    *) bench_fail "POSTGRES_DB in $BENCH_ENV_FILE must end in _bench (found: $POSTGRES_DB)" ;;
esac
if [ -n "${COMPOSE_PROJECT_NAME:-}" ] && [ "$COMPOSE_PROJECT_NAME" != "$BENCH_PROJECT" ]; then
    bench_fail "COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME is set; unset it so the benchmark cannot target another project"
fi

bench_compose() {
    docker compose -p "$BENCH_PROJECT" --env-file "$BENCH_ENV_FILE" \
        -f "$REPO_ROOT/docker-compose.yml" -f "$BENCH_DIR/compose.benchmark.yaml" "$@"
}

# psql inside the benchmark project's own postgres container, so a script can only ever reach the
# benchmark database. SQL arrives on stdin.
bench_psql() {
    bench_compose exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres \
        psql -X -q -v ON_ERROR_STOP=1 -P pager=off \
        -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
}

bench_require_running() {
    bench_compose ps --status running --services 2>/dev/null | grep -qx postgres \
        || bench_fail "the benchmark stack is not running; start it with benchmarks/bench-env.sh up"
}
