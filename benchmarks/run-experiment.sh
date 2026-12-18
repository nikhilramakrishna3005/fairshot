#!/usr/bin/env bash
# Runs benchmark experiments against the isolated benchmark stack and records every run.
#
# Usage: benchmarks/run-experiment.sh --scenario <opening-drop|released-inventory>
#                                     [--policy fcfs] [--runs 5] [--smoke] [--results-set NAME]
#
# Each run: reset run state, verify the seed data, generate the workload plan from the run seed,
# run k6, poll unresolved payments once, run the invariant checker, export the database state and
# reduce k6's output. Results go to benchmarks/results/<results-set>/<policy>-<scenario>/run-N
# (smoke/ for --smoke). Run seeds are fixed per scenario (<scenario>-s1 ... -s5, <scenario>-smoke)
# so a future FairShot run i faces exactly the same plan as FCFS run i.
#
# A run whose invariant check fails is recorded and reported as failed; the script continues and
# exits 1 at the end. Harness files must be committed, so results always name the code that
# produced them.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

POLICY="fcfs"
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
        --runs) RUNS="$2"; shift 2 ;;
        --smoke) SMOKE=true; shift ;;
        --results-set) RESULTS_SET="$2"; shift 2 ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *) bench_fail "unknown option $1" ;;
    esac
done
case "$SCENARIO" in opening-drop|released-inventory) ;; *) bench_fail "--scenario must be opening-drop or released-inventory" ;; esac
[ "$POLICY" = "fcfs" ] || bench_fail "only --policy fcfs exists so far"
[[ "$RUNS" =~ ^[1-9][0-9]*$ ]] || bench_fail "--runs must be a positive integer"
[ -x "$PYTHON" ] || bench_fail "missing $PYTHON; run $SETUP_SCRIPT"
K6="$(bench_k6)" || bench_fail "k6 is not installed; run $SETUP_SCRIPT"
if ! git -C "$REPO_ROOT" diff --quiet HEAD -- benchmarks/k6 benchmarks/workload benchmarks/report benchmarks/sql \
        benchmarks/*.sh benchmarks/bench.env benchmarks/compose.benchmark.yaml backend; then
    bench_fail "benchmark harness or backend has uncommitted changes; commit them so results name their code"
fi
bench_require_running
# Read before any run: a result without its host description cannot be compared.
HOST_INFO="$(bench_host_info)" || bench_fail "cannot read this host's CPU and memory details"

COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
SCENARIO_DIR="$BENCH_DIR/results/$RESULTS_SET/$POLICY-$SCENARIO"
mkdir -p "$SCENARIO_DIR"

export_csv() {
    bench_psql -c "COPY ($(grep -v '^--' "$BENCH_SQL/export/$1.sql")) TO STDOUT WITH (FORMAT csv, HEADER)" > "$2/$1.csv"
}

query() { bench_psql -At -c "$1"; }

run_once() {
    local seed="$1" run_dir="$2" max_accounts="$3"
    rm -rf "$run_dir"
    mkdir -p "$run_dir"
    bench_log "Run $seed -> ${run_dir#"$REPO_ROOT"/}"

    "$BENCH_DIR/bench-env.sh" reset-run-state --yes >/dev/null
    "$BENCH_DIR/seed.sh" >/dev/null
    export_csv accounts "$run_dir"
    local showtime seat_count
    showtime="$(query "SELECT st.id FROM showtime st JOIN bench.seed_config c ON c.showtime_starts_at = st.starts_at
                       JOIN screen sc ON sc.id = st.screen_id AND sc.name = 'Arena'")"
    seat_count="$(query "SELECT count(*) FROM show_seat WHERE showtime_id = $showtime")"

    # Never expand an array that may be empty: under "set -u", Bash 3.2 (macOS) treats it as unbound.
    local plan_args=(--scenario "$SCENARIO" --seed "$seed" --accounts "$run_dir/accounts.csv"
                     --seat-count "$seat_count" --output "$run_dir/plan.json")
    [ -z "$max_accounts" ] || plan_args+=(--max-accounts "$max_accounts")
    "$PYTHON" "$BENCH_DIR/workload/generate_plan.py" "${plan_args[@]}"

    local started_at k6_status=0
    started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    "$K6" run --quiet --no-color --out "json=$run_dir/k6-raw.json" --summary-export "$run_dir/k6-summary.json" \
        -e PLAN_FILE="$run_dir/plan.json" -e BASE_URL="http://127.0.0.1:${FRONTEND_HOST_PORT}/api" \
        -e SHOWTIME_ID="$showtime" -e BENCH_PASSWORD="$BENCH_PASSWORD" -e RUN_ID="$seed" \
        "$BENCH_DIR/k6/$POLICY-client.js" > "$run_dir/k6.log" 2>&1 || k6_status=$?

    # Methodology §3.3: after the load, wait out the payment timeout and poll each unresolved
    # attempt once as its owner, recording counts before and after.
    sleep "$SETTLE_SECONDS"
    local unresolved before after
    unresolved="$(query "SELECT pa.id || ',' || u.username FROM payment_attempt pa JOIN seat_hold h ON h.id = pa.hold_id
                         JOIN app_user u ON u.id = h.customer_id WHERE pa.status IN ('PENDING', 'UNKNOWN')")"
    before="$(printf '%s' "$unresolved" | grep -c . || true)"
    while IFS=, read -r payment username; do
        [ -n "$payment" ] || continue
        curl -s -o /dev/null -u "$username:$BENCH_PASSWORD" "http://127.0.0.1:${FRONTEND_HOST_PORT}/api/payments/$payment"
    done <<<"$unresolved"
    after="$(query "SELECT count(*) FROM payment_attempt WHERE status IN ('PENDING', 'UNKNOWN')")"

    local invariant_status=0
    "$BENCH_DIR/check-invariants.sh" > "$run_dir/invariants.txt" 2>&1 || invariant_status=$?

    for table in holds bookings payments seat_events; do
        export_csv "$table" "$run_dir"
    done
    "$PYTHON" "$BENCH_DIR/report/k6_reduce.py" "$run_dir/k6-raw.json" "$run_dir" >/dev/null
    rm -f "$run_dir/k6-raw.json"

    BENCH_DIR="$BENCH_DIR" RUN_DIR="$run_dir" SEED="$seed" STARTED_AT="$started_at" K6_STATUS="$k6_status" BEFORE="$before" AFTER="$after" \
    INVARIANT_STATUS="$invariant_status" COMMIT="$COMMIT" POLICY="$POLICY" SCENARIO="$SCENARIO" \
    K6_VERSION="$("$K6" version | awk '{print $2}')" \
    SEED_CONFIG="$(query "SELECT row_to_json(c) FROM bench.seed_config c")" \
    HOST_INFO="$HOST_INFO" \
    SETTINGS="hold TTL $BENCH_HOLD_TTL, minimum time left to pay $BENCH_PAYMENT_MIN_REMAINING, one seat per hold, seat map polled anonymously, payment poll after load once" \
    "$PYTHON" - <<'EOF'
import json, os, sys
sys.path.insert(0, os.path.join(os.environ["BENCH_DIR"], "workload"))
from generate_plan import GENERATOR_VERSION
run = {
    "policy": os.environ["POLICY"], "scenario": os.environ["SCENARIO"], "seed": os.environ["SEED"],
    "commit": os.environ["COMMIT"], "started_at": os.environ["STARTED_AT"],
    "k6_version": os.environ["K6_VERSION"], "k6_exit_code": int(os.environ["K6_STATUS"]),
    "generator_version": GENERATOR_VERSION, "settings": os.environ["SETTINGS"],
    "seed_config": os.environ["SEED_CONFIG"], "host": os.environ["HOST_INFO"],
    "unresolved_before_poll": int(os.environ["BEFORE"]), "unresolved_after_poll": int(os.environ["AFTER"]),
    "invariant_exit_code": int(os.environ["INVARIANT_STATUS"]),
}
with open(os.path.join(os.environ["RUN_DIR"], "run.json"), "w") as handle:
    json.dump(run, handle, indent=1, sort_keys=True)
    handle.write("\n")
EOF
    bench_log "  k6 exit $k6_status, invariants exit $invariant_status, unresolved payments $before -> $after"
    [ "$invariant_status" -eq 0 ]
}

failed=0
if [ "$SMOKE" = true ]; then
    run_once "$SCENARIO-smoke" "$SCENARIO_DIR/smoke" "$SMOKE_ACCOUNTS" || failed=1
else
    for i in $(seq 1 "$RUNS"); do
        run_once "$SCENARIO-s$i" "$SCENARIO_DIR/run-$i" "" || failed=1
    done
    "$PYTHON" "$BENCH_DIR/report/generate_report.py" "$SCENARIO_DIR"
fi
"$BENCH_DIR/bench-env.sh" reset-run-state --yes >/dev/null
exit "$failed"
