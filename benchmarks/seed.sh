#!/usr/bin/env bash
# Seeds the benchmark database with one high-demand showtime and synthetic customers. Benchmark
# only: it runs inside the fairshot-bench Compose project and the SQL refuses any database whose
# name does not end in _bench. Re-running with the same parameters changes nothing.
#
# Usage: benchmarks/seed.sh            (parameters from the environment, defaults below)
#
#   BENCH_SEED=fairshot-task03          random seed for workload labels and latency buckets
#   BENCH_SEAT_COUNT=500                seats in the high-demand showtime
#   BENCH_SEATS_PER_ROW=25              seats per row (1-100)
#   BENCH_CUSTOMER_COUNT=2000           synthetic customer accounts
#   BENCH_SNIPER_COUNT=200              of which sniper bots
#   BENCH_HOARDER_COUNT=200             of which hoarders (the rest are humans)
#   BENCH_HUMAN_LATENCIES_MS=20,100,250 client-side delay buckets for humans and hoarders
#   BENCH_SNIPER_LATENCY_MS=0           client-side delay for sniper bots
#   BENCH_SHOWTIME_STARTS_AT=2030-06-01T18:00:00Z
#   BENCH_SEAT_PRICE=15.00
#
# Synthetic accounts share the public, local-only password "bench-user-demo-pass", stored as a
# BCrypt cost-4 hash. Normal accounts and the application's encoder keep the default cost.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SEED="${BENCH_SEED:-fairshot-task03}"
SEAT_COUNT="${BENCH_SEAT_COUNT:-500}"
SEATS_PER_ROW="${BENCH_SEATS_PER_ROW:-25}"
CUSTOMER_COUNT="${BENCH_CUSTOMER_COUNT:-2000}"
SNIPER_COUNT="${BENCH_SNIPER_COUNT:-200}"
HOARDER_COUNT="${BENCH_HOARDER_COUNT:-200}"
HUMAN_LATENCIES_MS="${BENCH_HUMAN_LATENCIES_MS:-20,100,250}"
SNIPER_LATENCY_MS="${BENCH_SNIPER_LATENCY_MS:-0}"
STARTS_AT="${BENCH_SHOWTIME_STARTS_AT:-2030-06-01T18:00:00Z}"
SEAT_PRICE="${BENCH_SEAT_PRICE:-15.00}"
# BCrypt cost 4 of "bench-user-demo-pass", generated with Spring Security's
# BCryptPasswordEncoder(4); the application's default encoder verifies it unchanged.
# shellcheck disable=SC2016
PASSWORD_HASH='$2a$04$JXMELvzeMbXrEiK5Y4Xi5OynKs54QM9kHrbuVmVk1r6MfaYVGkRTG'

is_uint() { [[ "$1" =~ ^[0-9]+$ ]]; }
for pair in "BENCH_SEAT_COUNT=$SEAT_COUNT" "BENCH_SEATS_PER_ROW=$SEATS_PER_ROW" \
            "BENCH_CUSTOMER_COUNT=$CUSTOMER_COUNT" "BENCH_SNIPER_COUNT=$SNIPER_COUNT" \
            "BENCH_HOARDER_COUNT=$HOARDER_COUNT" "BENCH_SNIPER_LATENCY_MS=$SNIPER_LATENCY_MS"; do
    is_uint "${pair#*=}" || bench_fail "${pair%%=*} must be a non-negative integer (got: ${pair#*=})"
done
[ "$SEAT_COUNT" -ge 1 ] || bench_fail "BENCH_SEAT_COUNT must be at least 1"
if [ "$SEATS_PER_ROW" -lt 1 ] || [ "$SEATS_PER_ROW" -gt 100 ]; then bench_fail "BENCH_SEATS_PER_ROW must be 1-100"; fi
# Row labels go up to ZZ: 26 single-letter plus 676 two-letter rows.
[ $(( (SEAT_COUNT + SEATS_PER_ROW - 1) / SEATS_PER_ROW )) -le 702 ] || bench_fail "too many rows; raise BENCH_SEATS_PER_ROW"
if [ "$CUSTOMER_COUNT" -lt 1 ] || [ "$CUSTOMER_COUNT" -gt 99999 ]; then bench_fail "BENCH_CUSTOMER_COUNT must be 1-99999"; fi
[ $((SNIPER_COUNT + HOARDER_COUNT)) -le "$CUSTOMER_COUNT" ] || bench_fail "snipers + hoarders exceed BENCH_CUSTOMER_COUNT"
[[ "$HUMAN_LATENCIES_MS" =~ ^[0-9]+(,[0-9]+)*$ ]] || bench_fail "BENCH_HUMAN_LATENCIES_MS must be comma-separated integers"
[[ "$SEAT_PRICE" =~ ^[0-9]{1,8}(\.[0-9]{1,2})?$ ]] || bench_fail "BENCH_SEAT_PRICE must be a positive amount"
[[ "$SEED" =~ ^[A-Za-z0-9._:-]{1,100}$ ]] || bench_fail "BENCH_SEED must be 1-100 characters of [A-Za-z0-9._:-]"

bench_require_running
bench_log "Seeding $POSTGRES_DB: seed=$SEED seats=$SEAT_COUNT customers=$CUSTOMER_COUNT snipers=$SNIPER_COUNT hoarders=$HOARDER_COUNT"
cat "$BENCH_SQL/guard.sql" "$BENCH_SQL/bench-schema.sql" "$BENCH_SQL/seed.sql" | bench_psql \
    -v seed="$SEED" -v seat_count="$SEAT_COUNT" -v seats_per_row="$SEATS_PER_ROW" \
    -v customer_count="$CUSTOMER_COUNT" -v sniper_count="$SNIPER_COUNT" -v hoarder_count="$HOARDER_COUNT" \
    -v human_latencies="$HUMAN_LATENCIES_MS" -v sniper_latency="$SNIPER_LATENCY_MS" \
    -v starts_at="$STARTS_AT" -v seat_price="$SEAT_PRICE" -v password_hash="$PASSWORD_HASH"
