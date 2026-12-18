#!/usr/bin/env bash
# Runs benchmark experiments against the isolated benchmark stack and records every run.
#
# Usage: benchmarks/run-experiment.sh --scenario <opening-drop|released-inventory>
#                                     [--policy fcfs|fairshot|both] [--condition original|extended]
#                                     [--runs 5] [--smoke] [--results-set NAME]
#
# Each run: start a fresh backend with the run's draw seed, warm it up, clear all run state, verify the
# seed data, generate the workload plan from the run seed, run k6, poll unresolved payments once, stop
# the backend, run the invariant checker, verify the draw, export the database state and reduce k6's
# output. Every step is the same for both policies. Results go to
# benchmarks/results/<results-set>/<condition>/<policy>-<scenario>/run-N (smoke/ for --smoke).
#
# Run seeds are fixed per scenario (<scenario>-s1 ... -s5, <scenario>-smoke), so run i of both policies
# faces the same plan. "--policy both" alternates which policy goes first, so slow drift of the host
# does not favor one of them.
#
# A run with a violation is recorded and reported as failed; the script continues and exits 1 at the
# end. Harness and application files must be committed, so results always name the code that produced
# them. Design: docs/comparison-experiment.md.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

POLICY="fcfs"
CONDITION="original"
SCENARIO=""
RUNS=5
SMOKE=false
RESULTS_SET="$(date -u +%Y%m%d)-$(git -C "$REPO_ROOT" rev-parse --short HEAD)"
SMOKE_ACCOUNTS=200
PYTHON="$BENCH_DIR/.venv/bin/python"
BENCH_PASSWORD="bench-user-demo-pass"
SETTLE_SECONDS=6

while [ $# -gt 0 ]; do
    case "$1" in
        --scenario) SCENARIO="$2"; shift 2 ;;
        --policy) POLICY="$2"; shift 2 ;;
        --condition) CONDITION="$2"; shift 2 ;;
        --runs) RUNS="$2"; shift 2 ;;
        --smoke) SMOKE=true; shift ;;
        --results-set) RESULTS_SET="$2"; shift 2 ;;
        -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
        *) bench_fail "unknown option $1" ;;
    esac
done
case "$SCENARIO" in opening-drop|released-inventory) ;; *) bench_fail "--scenario must be opening-drop or released-inventory" ;; esac
case "$POLICY" in fcfs|fairshot|both) ;; *) bench_fail "--policy must be fcfs, fairshot or both" ;; esac
case "$CONDITION" in original|extended) ;; *) bench_fail "--condition must be original or extended" ;; esac
[[ "$RUNS" =~ ^[1-9][0-9]*$ ]] || bench_fail "--runs must be a positive integer"
[ -x "$PYTHON" ] || bench_fail "missing $PYTHON; run $SETUP_SCRIPT"
K6="$(bench_k6)" || bench_fail "k6 is not installed; run $SETUP_SCRIPT"
# Also lists new files that were never added, which "git diff" would miss.
if [ -n "$(git -C "$REPO_ROOT" status --porcelain -- benchmarks/k6 benchmarks/workload benchmarks/report benchmarks/sql \
        benchmarks/collect_environment.py benchmarks/*.sh benchmarks/bench.env benchmarks/compose.benchmark.yaml \
        docker-compose.yml backend frontend)" ]; then
    bench_fail "benchmark harness or application has uncommitted changes; commit them so results name their code"
fi
bench_require_running
# Read before any run: a result without its host description cannot be compared.
HOST_INFO="$(bench_host_info)" || bench_fail "cannot read this host's CPU and memory details"

COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
CONDITION_DIR="$BENCH_DIR/results/$RESULTS_SET/$CONDITION"
API="http://127.0.0.1:${FRONTEND_HOST_PORT}/api"

export_csv() {
    bench_psql -c "COPY ($(grep -v '^--' "$BENCH_SQL/export/$1.sql")) TO STDOUT WITH (FORMAT csv, HEADER)" > "$2/$1.csv"
}

query() { bench_psql -At -c "$1"; }

# Recreates the application containers from the images that bench-env.sh built; PostgreSQL keeps running.
# The draw's generator is created at startup, so a run's draw seed needs a new backend. The proxy is
# recreated too because it resolves the backend's address only once.
start_backend() {
    bench_compose up -d --no-build --no-deps --force-recreate --wait backend frontend >/dev/null 2>&1 \
        || bench_fail "the benchmark application did not become healthy"
}

# Twice a second: connections working, connections waiting for a row or table lock, and the longest such
# wait. Shows how much a policy serializes (conflict C5). Identical for both policies.
start_sampler() {
    bench_psql -At -F, > "$1" 2>/dev/null <<'SQL' &
SET application_name = 'bench-sampler';
SELECT round(extract(epoch FROM clock_timestamp()) * 1000), count(*) FILTER (WHERE state <> 'idle'),
       count(*) FILTER (WHERE wait_event_type = 'Lock'),
       round(coalesce(max(extract(epoch FROM clock_timestamp() - query_start)) FILTER (WHERE wait_event_type = 'Lock'), 0) * 1000)
FROM pg_stat_activity
WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()
\watch 0.5
SQL
}

[ "$(query "SELECT backend_tree || ' ' || frontend_tree FROM bench.build")" \
        = "$(bench_source_tree backend) $(bench_source_tree frontend)" ] \
    || bench_fail "the running images were not built from this commit; run benchmarks/bench-env.sh up"

# The caller tests run_once's status, which turns off "set -e" inside it: every step that must succeed
# says so itself.
run_once() {
    local policy="$1" seed="$2" run_dir="$3" max_accounts="$4" draw_seed showtime seat_count
    [ ! -e "$run_dir" ] || bench_fail "$run_dir exists; results are never overwritten, choose another --results-set"
    mkdir -p "$run_dir"
    bench_log "Run $policy $CONDITION $seed -> ${run_dir#"$REPO_ROOT"/}"

    draw_seed="$("$PYTHON" "$BENCH_DIR/workload/draw.py" seed --run-seed "$seed")" || bench_fail "cannot derive the draw seed"
    export BENCH_DRAW_SEED="$draw_seed"
    start_backend
    "$BENCH_DIR/bench-env.sh" reset-run-state --yes >/dev/null || bench_fail "cannot clear the run state"
    "$BENCH_DIR/seed.sh" >/dev/null || bench_fail "cannot seed the benchmark database"
    showtime="$(query "SELECT st.id FROM showtime st JOIN bench.seed_config c ON c.showtime_starts_at = st.starts_at
                       JOIN screen sc ON sc.id = st.screen_id AND sc.name = 'Arena'")"
    [ -n "$showtime" ] || bench_fail "the seeded showtime was not found"
    "$K6" run --quiet --no-color -e BASE_URL="$API" -e SHOWTIME_ID="$showtime" -e BENCH_PASSWORD="$BENCH_PASSWORD" \
        -e WARMUP_SECONDS="$BENCH_WARMUP_SECONDS" "$BENCH_DIR/k6/warmup.js" > "$run_dir/warmup.log" 2>&1 \
        || bench_fail "the warm-up failed; see $run_dir/warmup.log"
    rm -f "$run_dir/warmup.log"
    "$BENCH_DIR/bench-env.sh" reset-run-state --yes >/dev/null || bench_fail "cannot clear the warm-up"

    export_csv accounts "$run_dir" || bench_fail "cannot export accounts"
    seat_count="$(query "SELECT count(*) FROM show_seat WHERE showtime_id = $showtime")"

    # Never expand an array that may be empty: under "set -u", Bash 3.2 (macOS) treats it as unbound.
    local plan_args=(--scenario "$SCENARIO" --seed "$seed" --accounts "$run_dir/accounts.csv"
                     --seat-count "$seat_count" --condition "$CONDITION" --output "$run_dir/plan.json")
    [ -z "$max_accounts" ] || plan_args+=(--max-accounts "$max_accounts")
    "$PYTHON" "$BENCH_DIR/workload/generate_plan.py" "${plan_args[@]}" || bench_fail "cannot generate the workload plan"

    query "INSERT INTO bench.run_config (policy, admission_cap, admission_ttl_seconds, opening_window_seconds)
           VALUES ('$policy', $BENCH_ADMISSION_CAP, ${BENCH_ADMISSION_TTL%s}, $BENCH_OPENING_WINDOW_SECONDS)" \
        || bench_fail "cannot record the run settings"
    "$PYTHON" "$BENCH_DIR/collect_environment.py" --project "$BENCH_PROJECT" --user "$POSTGRES_USER" \
        --database "$POSTGRES_DB" > "$run_dir/environment.json" || bench_fail "cannot describe the environment"

    local started_at k6_status=0 sampler
    started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    start_sampler "$run_dir/db-activity.csv"
    sampler=$!
    TIMEFORMAT='%R %U %S'
    { time "$K6" run --quiet --no-color --out "json=$run_dir/k6-raw.json" --summary-export "$run_dir/k6-summary.json" \
        -e PLAN_FILE="$run_dir/plan.json" -e BASE_URL="$API" -e SHOWTIME_ID="$showtime" \
        -e BENCH_PASSWORD="$BENCH_PASSWORD" -e RUN_ID="$seed" -e ADMIN_USERNAME=bench.admin \
        -e OPENING_WINDOW_SECONDS="$BENCH_OPENING_WINDOW_SECONDS" \
        "$BENCH_DIR/k6/$policy-client.js" > "$run_dir/k6.log" 2>&1 || k6_status=$?; } 2> "$run_dir/k6-time.txt"
    query "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'bench-sampler'" >/dev/null || true
    wait "$sampler" || true

    # Methodology §3.3: after the load, wait out the payment timeout and poll each unresolved
    # attempt once as its owner, recording counts before and after.
    sleep "$SETTLE_SECONDS"
    local unresolved before after
    unresolved="$(query "SELECT pa.id || ',' || u.username FROM payment_attempt pa JOIN seat_hold h ON h.id = pa.hold_id
                         JOIN app_user u ON u.id = h.customer_id WHERE pa.status IN ('PENDING', 'UNKNOWN')")"
    before="$(printf '%s' "$unresolved" | grep -c . || true)"
    while IFS=, read -r payment username; do
        [ -n "$payment" ] || continue
        curl -s -o /dev/null -u "$username:$BENCH_PASSWORD" "$API/payments/$payment"
    done <<<"$unresolved"
    after="$(query "SELECT count(*) FROM payment_attempt WHERE status IN ('PENDING', 'UNKNOWN')")"

    # The allocator keeps working for absent customers. Stopping the backend makes the checks and every
    # export describe one and the same final state.
    bench_compose stop backend >/dev/null 2>&1 || bench_fail "cannot stop the benchmark backend"

    local invariant_status=0 draw_status=0
    "$BENCH_DIR/check-invariants.sh" > "$run_dir/invariants.txt" 2>&1 || invariant_status=$?

    for table in holds bookings payments seat_events queue_entries; do
        export_csv "$table" "$run_dir" || bench_fail "cannot export $table"
    done
    if [ "$policy" = fairshot ]; then
        "$PYTHON" "$BENCH_DIR/workload/draw.py" verify --run-seed "$seed" --entries "$run_dir/queue_entries.csv" \
            --output "$run_dir/draw.json" || draw_status=$?
    fi
    "$PYTHON" "$BENCH_DIR/report/k6_reduce.py" "$run_dir/k6-raw.json" "$run_dir" >/dev/null \
        || bench_fail "cannot reduce the k6 output; see $run_dir/k6.log"
    rm -f "$run_dir/k6-raw.json"

    BENCH_DIR="$BENCH_DIR" RUN_DIR="$run_dir" SEED="$seed" STARTED_AT="$started_at" K6_STATUS="$k6_status" BEFORE="$before" AFTER="$after" \
    INVARIANT_STATUS="$invariant_status" DRAW_STATUS="$draw_status" DRAW_SEED="$draw_seed" COMMIT="$COMMIT" POLICY="$policy" \
    SCENARIO="$SCENARIO" CONDITION="$CONDITION" SMOKE="$SMOKE" \
    K6_VERSION="$("$K6" version | awk '{print $2}')" \
    SEED_CONFIG="$(query "SELECT row_to_json(c) FROM bench.seed_config c")" \
    HOST_INFO="$HOST_INFO" \
    SETTINGS="hold TTL $BENCH_HOLD_TTL, minimum time left to pay $BENCH_PAYMENT_MIN_REMAINING, one seat per hold, seat map polled anonymously, payment poll after load once, fresh backend with $BENCH_WARMUP_SECONDS s warm-up per run; FairShot: opening window $BENCH_OPENING_WINDOW_SECONDS s, at most $BENCH_ADMISSION_CAP outstanding admissions, admission TTL $BENCH_ADMISSION_TTL, offer TTL $BENCH_OFFER_TTL, allocator interval $BENCH_ALLOCATOR_INTERVAL" \
    "$PYTHON" - <<'EOF' || bench_fail "cannot write run.json"
import json, os, sys
from pathlib import Path
sys.path.insert(0, os.path.join(os.environ["BENCH_DIR"], "workload"))
from generate_plan import GENERATOR_VERSION
run_dir = Path(os.environ["RUN_DIR"])
elapsed, user, system = map(float, (run_dir / "k6-time.txt").read_text().split()[-3:])
run = {
    "policy": os.environ["POLICY"], "scenario": os.environ["SCENARIO"], "seed": os.environ["SEED"],
    "condition": os.environ["CONDITION"], "smoke": os.environ["SMOKE"] == "true", "draw_seed": os.environ["DRAW_SEED"],
    "commit": os.environ["COMMIT"], "started_at": os.environ["STARTED_AT"],
    "k6_version": os.environ["K6_VERSION"], "k6_exit_code": int(os.environ["K6_STATUS"]),
    "k6_elapsed_s": elapsed, "k6_cpu_s": round(user + system, 3),
    "generator_version": GENERATOR_VERSION, "settings": os.environ["SETTINGS"],
    "seed_config": os.environ["SEED_CONFIG"], "host": os.environ["HOST_INFO"],
    "environment": json.loads((run_dir / "environment.json").read_text()),
    "unresolved_before_poll": int(os.environ["BEFORE"]), "unresolved_after_poll": int(os.environ["AFTER"]),
    "invariant_exit_code": int(os.environ["INVARIANT_STATUS"]), "draw_exit_code": int(os.environ["DRAW_STATUS"]),
}
(run_dir / "run.json").write_text(json.dumps(run, indent=1, sort_keys=True) + "\n")
(run_dir / "environment.json").unlink()
(run_dir / "k6-time.txt").unlink()
EOF
    bench_log "  k6 exit $k6_status, invariants exit $invariant_status, draw check exit $draw_status, unresolved payments $before -> $after"
    [ "$invariant_status" -eq 0 ] && [ "$draw_status" -eq 0 ] && [ "$k6_status" -eq 0 ]
}

case "$POLICY" in both) POLICIES="fcfs fairshot" ;; *) POLICIES="$POLICY" ;; esac
failed=0
if [ "$SMOKE" = true ]; then
    for policy in $POLICIES; do
        run_once "$policy" "$SCENARIO-smoke" "$CONDITION_DIR/$policy-$SCENARIO/smoke" "$SMOKE_ACCOUNTS" || failed=1
    done
else
    for i in $(seq 1 "$RUNS"); do
        order="$POLICIES"
        if [ "$POLICY" = both ] && [ $((i % 2)) -eq 0 ]; then order="fairshot fcfs"; fi
        for policy in $order; do
            run_once "$policy" "$SCENARIO-s$i" "$CONDITION_DIR/$policy-$SCENARIO/run-$i" "" || failed=1
        done
    done
    for policy in $POLICIES; do
        "$PYTHON" "$BENCH_DIR/report/generate_report.py" "$CONDITION_DIR/$policy-$SCENARIO"
    done
fi
# Leave a usable stack behind: backend running, no run state.
unset BENCH_DRAW_SEED
start_backend
"$BENCH_DIR/bench-env.sh" reset-run-state --yes >/dev/null
exit "$failed"
