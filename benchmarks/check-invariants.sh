#!/usr/bin/env bash
# Checks correctness invariants in the benchmark database (read-only).
#
# Usage: benchmarks/check-invariants.sh
#
# Exit status:
#   0  all invariants hold (unresolved PENDING/UNKNOWN payments may still be listed)
#   1  at least one invariant is violated
#   2  the check could not run (stack down, not a benchmark database, SQL error)
set -uo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

bench_require_running
# bench_psql takes optional psql arguments; none are needed here.
# shellcheck disable=SC2119
output="$(cat "$BENCH_SQL/guard.sql" "$BENCH_SQL/check-invariants.sql" | bench_psql 2>&1)"
status=$?
printf '%s\n' "$output"

if [ "$status" -eq 0 ]; then
    exit 0
elif grep -q 'FAIRSHOT_INVARIANT_VIOLATION' <<<"$output"; then
    exit 1
else
    exit 2
fi
