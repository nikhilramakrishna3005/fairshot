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
case "$BENCH_PROJECT" in
    # "movie-booking" is the original Cinéva checkout's project (and FairShot's former name).
    fairshot|movie-booking) bench_fail "benchmark project name must differ from the normal stack and from Cinéva" ;;
esac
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

# Git tree of a source directory, or "uncommitted" when the working copy differs from HEAD.
bench_source_tree() {
    if [ -n "$(git -C "$REPO_ROOT" status --porcelain -- "$1")" ]; then
        echo uncommitted
    else
        git -C "$REPO_ROOT" rev-parse "HEAD:$1"
    fi
}

# Every file that can change a result: the harness and the application, but not stored results or docs.
BENCH_SOURCES="benchmarks/k6 benchmarks/workload benchmarks/report benchmarks/sql benchmarks/nginx benchmarks/schedule benchmarks/collect_environment.py
    benchmarks/bench.env benchmarks/compose.benchmark.yaml benchmarks/lib.sh benchmarks/bench-env.sh benchmarks/seed.sh
    benchmarks/check-invariants.sh benchmarks/run-experiment.sh benchmarks/overnight-extended.sh docker-compose.yml backend frontend"

# One hash over those files as committed, so that a pilot only vouches for the code it ran.
bench_harness_tree() {
    # Word splitting is intended: BENCH_SOURCES is a list of paths without spaces.
    # shellcheck disable=SC2086
    git -C "$REPO_ROOT" ls-tree -r HEAD -- $BENCH_SOURCES | git -C "$REPO_ROOT" hash-object --stdin
}

case "$(uname -s)" in
    Darwin) SETUP_SCRIPT="scripts/setup-macos.sh" ;;
    *) SETUP_SCRIPT="scripts/setup-dev-env.sh" ;;
esac

# Path of k6: the project-local copy installed by scripts/setup-macos.sh, otherwise k6 on PATH.
bench_k6() {
    if [ -x "$BENCH_DIR/.tools/k6" ]; then
        printf '%s\n' "$BENCH_DIR/.tools/k6"
    else
        command -v k6
    fi
}

# One-line host description recorded with every run. On macOS the stack runs inside Docker
# Desktop's Linux VM while k6 runs on the Mac, so the VM's size is recorded too.
bench_host_info() {
    local cpus memory model vm
    case "$(uname -s)" in
        Darwin)
            cpus="$(sysctl -n hw.ncpu)" || return 1
            memory="$(sysctl -n hw.memsize | awk '{printf "%.0f GiB", $1/1073741824}')" || return 1
            model="$(sysctl -n machdep.cpu.brand_string)" || return 1
            vm="$(docker info --format '{{.NCPU}} {{.MemTotal}}' \
                | awk '{printf "Docker VM %d vCPU, %.1f GiB", $1, $2/1073741824}')" || return 1
            [ -n "$cpus" ] && [ -n "$memory" ] && [ -n "$model" ] && [ -n "$vm" ] || return 1
            printf '%s vCPU (%s), %s, %s; %s\n' "$cpus" "$model" "$memory" "$(uname -sr)" "$vm"
            ;;
        *)
            cpus="$(nproc)" || return 1
            memory="$(awk '/MemTotal/ {printf "%.0f GiB", $2/1048576}' /proc/meminfo)" || return 1
            [ -n "$cpus" ] && [ -n "$memory" ] || return 1
            printf '%s vCPU, %s, %s\n' "$cpus" "$memory" "$(uname -sr)"
            ;;
    esac
}
