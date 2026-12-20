#!/usr/bin/env bash
# Runs the extended condition unattended: four full-size pilots (pilot-4) and, only if all four are valid
# and both pairs are comparable, the 20 measurements (measurements-2).
#
# Usage: benchmarks/overnight-extended.sh           run the batch (about 8 to 9 hours)
#        benchmarks/overnight-extended.sh --check   only check whether it could start now
#
# It stops at the first invalid run. Whatever happens, including Ctrl-C, it then packs and verifies the raw
# output, writes benchmarks/results/pilot-4/overnight-summary.txt and stops the benchmark stack, and only that
# one. It commits nothing, uploads nothing and never repeats a run. Runs wait for a gap between the Mac's
# Contacts synchronizations (schedule/quiet_window.py).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source-path=SCRIPTDIR source=lib.sh
. benchmarks/lib.sh

PILOTS=pilot-4
MEASUREMENTS=measurements-2
RESULTS="$BENCH_DIR/results"
PY="$BENCH_DIR/.venv/bin/python"
MIN_FREE_GB=15

refuse() { echo "[overnight] Not started: $*" >&2; exit 2; }

preflight() {
    local set others
    for set in "$PILOTS" "$MEASUREMENTS"; do
        if [ -e "$RESULTS/$set" ] || [ -e "$BENCH_DIR/raw-archive/$set" ]; then
            refuse "$set exists; results are never overwritten"
        fi
    done
    [ "$(uname -s)" = Darwin ] || refuse "this script is for the benchmark Mac"
    [ -x "$PY" ] || refuse "missing $PY; run $SETUP_SCRIPT"
    # shellcheck disable=SC2086
    [ -z "$(git status --porcelain -- $BENCH_SOURCES)" ] || refuse "benchmark or application files have uncommitted changes"
    docker info >/dev/null 2>&1 || refuse "Docker Desktop is not running"
    others="$(docker ps --format '{{.Names}}' | grep -v "^$BENCH_PROJECT-" || true)"
    [ -z "$others" ] || refuse "other containers are running: $(echo $others)"
    pmset -g batt | grep -q "AC Power" || refuse "the Mac is not plugged in"
    if pgrep -x "Google Chrome" >/dev/null; then refuse "Google Chrome is open; quit it with Cmd+Q"; fi
    [ "$(df -g "$BENCH_DIR" | awk 'NR==2 {print $4}')" -ge "$MIN_FREE_GB" ] || refuse "less than $MIN_FREE_GB GB of disk space is free"
    "$PY" -c 'import sys; sys.path.insert(0, "benchmarks/schedule"); import quiet_window; quiet_window.read_log(1)' \
        || refuse "the system log cannot be read"
}

preflight
if [ "${1:-}" = --check ]; then echo "[overnight] Ready to start."; exit 0; fi
[ $# -eq 0 ] || refuse "unknown option $1"
# Keeps the Mac awake for as long as this script runs.
if [ -z "${OVERNIGHT_AWAKE:-}" ]; then OVERNIGHT_AWAKE=1 exec caffeinate -is "$BENCH_DIR/overnight-extended.sh"; fi

STARTED="$(date '+%Y-%m-%d %H:%M:%S %Z')"
OUTCOME="stopped before the pilots: the benchmark stack did not start"
SAMPLER=""
mkdir -p "$RESULTS/$PILOTS"
LOG="$RESULTS/$PILOTS/overnight-log.txt"
SUMMARY="$RESULTS/$PILOTS/overnight-summary.txt"
exec 3>&1 >"$LOG" 2>&1
# To the log and, while it is still open, to the Terminal.
say() { echo "[overnight] $(date +%H:%M:%S) $*"; { echo "[overnight] $(date +%H:%M:%S) $*" >&3; } 2>/dev/null || true; }

archive() {
    local dir raw
    [ -d "$RESULTS/$1" ] || { echo "nothing recorded"; return; }
    # An interrupted run keeps its INCOMPLETE marker; its raw output is kept like any other.
    while IFS= read -r raw; do gzip -n "$raw"; done < <(find "$RESULTS/$1" -name k6-raw.json)
    while IFS= read -r raw; do
        dir="$(dirname "$raw")"
        [ -e "$dir/k6-raw.sha256" ] || (cd "$dir" && shasum -a 256 k6-raw.json.gz > k6-raw.sha256)
    done < <(find "$RESULTS/$1" -name k6-raw.json.gz)
    [ -n "$(find "$RESULTS/$1" -name k6-raw.sha256)" ] || { echo "no raw output"; return; }
    if "$BENCH_DIR/archive-raw.sh" pack "$1" >&2 && "$BENCH_DIR/archive-raw.sh" verify "$1" >&2; then
        echo "verified, benchmarks/raw-archive/$1: $(tr '\n' ' ' < "$BENCH_DIR/raw-archive/$1/SHA256SUMS")"
    else
        echo "FAILED; see overnight-log.txt. The raw files remain in the results set"
    fi
}

finish() {
    local status=$? pilots measurements stack
    trap '' INT TERM HUP
    trap - EXIT
    set +e
    [ -z "$SAMPLER" ] || kill "$SAMPLER" 2>/dev/null
    say "Archiving and stopping the benchmark stack; please wait"
    pilots="$(archive "$PILOTS")"
    measurements="$(archive "$MEASUREMENTS")"
    if "$BENCH_DIR/bench-env.sh" down; then stack="benchmark stack stopped, its database volume kept"; else stack="FAILED to stop the benchmark stack"; fi
    "$PY" "$BENCH_DIR/schedule/overnight_summary.py" "$RESULTS" --outcome "$OUTCOME" --started "$STARTED" --stack "$stack" \
        --archive "$PILOTS=$pilots" --archive "$MEASUREMENTS=$measurements" > "$SUMMARY"
    say "$OUTCOME"
    say "Summary: $SUMMARY"
    exit "$status"
}
trap finish EXIT
trap 'OUTCOME="interrupted while: $OUTCOME"; exit 130' INT TERM HUP

environment() {
    date -u; git rev-parse HEAD; sw_vers; sysctl -n machdep.cpu.brand_string hw.memsize hw.ncpu; pmset -g batt | head -1; df -h .
    sysctl vm.swapusage; uptime; memory_pressure | tail -1
    echo "largest processes (KB):"; ps -Ao rss=,comm= | sort -rn | head -12
    docker version --format 'docker client {{.Client.Version}} server {{.Server.Version}}'
    docker info --format 'VM {{.NCPU}} cpu {{.MemTotal}} bytes {{.KernelVersion}}'
    echo "running containers:"; docker ps --no-trunc --format '{{.Names}} {{.Image}}'
    docker image inspect fairshot-bench-backend fairshot-bench-frontend postgres:16-alpine --format '{{.RepoTags}} {{.Id}} created {{.Created}}'
    docker exec fairshot-bench-backend-1 env | grep -E '^(FAIRSHOT|BOOKING|SPRING_PROFILES)' | sort
}

# Every 5 seconds: k6, load, swap, free memory and idle CPU, and the processes using at least 5% of a core.
sample() {
    local now k6
    echo "epoch_s,k6_cpu_percent,k6_rss_kb,load_1m,swap_used_mb,memory_free_percent,host_cpu_idle_percent" > "$1/host-samples.csv"
    echo "epoch_s,cpu_percent,process" > "$1/background-activity.csv"
    while :; do
        now="$(date +%s)"
        k6="$(ps -Ao %cpu=,rss=,comm= | awk '$3 ~ /\.tools\/k6$/ && !found {print $1","$2; found=1}')"
        ps -Ao %cpu=,comm= -r | awk -v t="$now" '$1>=5 && !/\.tools\/k6$/ && n<8 {c=$1; $1=""; m=split($0,a,"/"); sub(/^ /,"",a[m]); print t","c","a[m]; n++}' >> "$1/background-activity.csv"
        echo "$now,${k6:-,},$(sysctl -n vm.loadavg | awk '{print $2}'),$(sysctl -n vm.swapusage | sed 's/.*used = \([0-9.]*\)M.*/\1/'),$(memory_pressure | awk '/free percentage/ {gsub("%","",$NF); print $NF}'),$(top -l 2 -n 0 -s 4 | awk '/CPU usage/ {v=$7} END {gsub("%","",v); print v}')" >> "$1/host-samples.csv"
    done
}

# One results set of the extended condition; fails at the first invalid run.
batch() {
    local set="$1" scenario status=0
    shift
    mkdir -p "$RESULTS/$set"
    environment > "$RESULTS/$set/environment.txt" 2>&1 || true
    set +e
    sample "$RESULTS/$set" &
    SAMPLER=$!
    for scenario in opening-drop released-inventory; do
        say "$set: $scenario"
        "$BENCH_DIR/run-experiment.sh" --scenario "$scenario" --condition extended --policy both "$@" --results-set "$set"
        status=$?
        [ "$status" -eq 0 ] || break
    done
    set -e
    kill "$SAMPLER" 2>/dev/null || true
    SAMPLER=""
    return "$status"
}

compare() { "$PY" "$BENCH_DIR/report/compare.py" "$RESULTS/$1/extended" --kind "$2"; }

say "Starting. Progress: tail -f $LOG"
"$BENCH_DIR/bench-env.sh" up
"$BENCH_DIR/bench-env.sh" reset --yes

OUTCOME="stopped in the pilots; no measurement was started"
if ! batch "$PILOTS" --pilot; then exit 1; fi
OUTCOME="stopped after the pilots: the pairs are not comparable; no measurement was started"
if ! compare "$PILOTS" pilot; then exit 1; fi
for scenario in opening-drop released-inventory; do
    # compare.py skips a scenario without a complete pair, so its report is the proof that there was one.
    [ -f "$RESULTS/$PILOTS/extended/comparison-$scenario-pilot/comparison.json" ] || exit 1
done
say "All four pilots are valid and comparable. Starting the 20 measurements"

OUTCOME="stopped in the measurements; the extended condition supports no conclusion"
if ! batch "$MEASUREMENTS" --runs 5 --after-pilot "$PILOTS"; then exit 1; fi
OUTCOME="all runs finished, but the comparison report failed"
if ! compare "$MEASUREMENTS" run; then exit 1; fi
OUTCOME="complete: 4 pilots and 20 measurements, all valid"
