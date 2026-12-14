# Benchmark environment

- **Status:** Implemented in Task 03 (2026-12-14): environment setup, the isolated benchmark
  stack, synthetic data and the correctness checker. **The k6 workload simulator, queues,
  admissions and offers are not implemented, and no benchmark has been run.**
- **Related:** [`benchmark-methodology.md`](benchmark-methodology.md),
  [`fairness-model.md`](fairness-model.md), [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

## 1. Initializing a fresh environment

On a fresh Ubuntu VM, such as a new Cursor Cloud Agent environment, run from the repository root:

```bash
scripts/setup-dev-env.sh
```

It installs or verifies, and is safe to run again (a second run on a ready VM takes seconds):

| Tool | How |
|---|---|
| JDK 21 | `openjdk-21-jdk-headless` if `javac` 21+ is missing |
| Maven | The repository's Maven wrapper (`backend/mvnw`); dependencies resolved with `dependency:go-offline` |
| Node 22.18+ and npm | NodeSource Node 22 if missing or too old; `npm ci` in `frontend/` only when `package-lock.json` changed |
| Docker Engine and Compose v2 | `docker.io` and `docker-compose-v2` if missing; starts `dockerd` (systemd, or a detached `dockerd` when there is no systemd) and gives the current user socket access through the `docker` group and a per-user ACL, never a world-writable socket |
| PostgreSQL client | `postgresql-client` |
| k6 | v1.4.2 from the official GitHub release, checksum-verified, installed to `/usr/local/bin` |
| Playwright Chromium | `npx playwright install chromium`, with system dependencies on first install (`--skip-playwright` skips it) |

It then checks **container-to-container networking**: two containers on one user-defined
bridge, as Compose creates, must reach each other by name.

**Firewall policy.** The script never changes a firewall policy. Some cloud VMs have an
`iptables` `FORWARD` policy of `DROP` that blocks traffic between containers on the same bridge
(the backend then cannot reach PostgreSQL). The script then stops, names the backend
(`iptables-legacy` or `iptables-nft`) and prints the exact rules it would add. To allow only
traffic between containers on the same Docker bridge, rerun with:

```bash
scripts/setup-dev-env.sh --allow-docker-bridge-forwarding
```

This inserts `-i docker0 -o docker0 -j ACCEPT` and `-i br-+ -o br-+ -j ACCEPT` into the `FORWARD`
chain of each backend whose policy is `DROP`, prints each rule, and leaves the policy itself at
`DROP`. The rules are not persistent; rerun the script after a reboot.

**Cursor Cloud Agent environments.** To prepare every new agent VM automatically, set the
environment's install command to `scripts/setup-dev-env.sh` (add the flag above only if the
VM's firewall needs it). Docker does not survive a VM snapshot as a running process; the script
starts it again.

## 2. The isolated benchmark stack

The benchmark runs as a **separate Compose project**, `fairshot-bench`, with its own containers,
network and database volume (`fairshot-bench_postgres-data`). It reuses `docker-compose.yml`
with a small overlay, so the application image and configuration are the same as the normal
stack apart from the settings below.

| Setting | Normal stack | Benchmark stack |
|---|---|---|
| Compose project | `movie-booking` | `fairshot-bench` |
| Database | `movie_booking` | `fairshot_bench` |
| Host ports (127.0.0.1) | PostgreSQL 5432, app 3000 | PostgreSQL 5433, app 3100 |
| Hold TTL (`booking.hold-ttl`) | 8 min (application default) | **15 s** |
| Minimum time left to pay (`booking.payment-min-remaining`) | 60 s (default) | **5 s** |
| Everything else | Application defaults | Same |

The settings live in [`benchmarks/bench.env`](../benchmarks/bench.env) and
[`benchmarks/compose.benchmark.yaml`](../benchmarks/compose.benchmark.yaml). Application
defaults in `application.yml` are unchanged. A 60-second minimum would refuse every payment on a
15-second hold; 5 s equals the payment timeout after which a stuck attempt becomes resolvable.
The same values apply to every future FCFS and FairShot run and are recorded with results.

```bash
benchmarks/bench-env.sh up                     # build, start, install the bench schema
benchmarks/seed.sh                             # synthetic data (section 3)
benchmarks/check-invariants.sh                 # correctness checks (section 4)
benchmarks/bench-env.sh reset-run-state --yes  # clear holds, bookings, payments; keep seeded data
benchmarks/bench-env.sh reset --yes            # delete the benchmark volume and start over
benchmarks/bench-env.sh down                   # stop, keeping the volume
benchmarks/bench-env.sh status | psql
```

The API is at `http://127.0.0.1:3100/api`, through the same nginx proxy as the normal stack.

### 2.1 Safeguards against touching the normal database

1. **Separate project and volume.** Every script runs Compose with the fixed project name
   `fairshot-bench`; `reset` (`down -v`) can only delete that project's volume. A
   `COMPOSE_PROJECT_NAME` pointing elsewhere is refused.
2. **Database name.** `bench.env` must name a database ending in `_bench`; the scripts refuse
   anything else.
3. **SQL guard inside the database.** Every benchmark SQL script starts with
   [`guard.sql`](../benchmarks/sql/guard.sql), which raises `FAIRSHOT_GUARD` before any other
   statement unless `current_database()` ends in `_bench`. Piping the scripts into the normal
   `movie_booking` database is refused.
4. **Marker.** `reset-run-state` also requires the `bench.environment` marker row naming the
   current database, so a database merely named `*_bench` but never initialized is refused.
5. **Container-local psql.** Scripts run psql inside the benchmark project's own PostgreSQL
   container, so they cannot reach the normal stack's database at all.
6. **Explicit confirmation.** Destructive commands require `--yes`.

## 3. Synthetic data

[`benchmarks/seed.sh`](../benchmarks/seed.sh) runs [`seed.sql`](../benchmarks/sql/seed.sql) and
creates, by default:

| Item | Default | Variable |
|---|---|---|
| High-demand showtime | 1, at 2030-06-01T18:00:00Z, in "FairShot Benchmark Arena" | `BENCH_SHOWTIME_STARTS_AT` |
| Seats | 500 (20 rows of 25, all STANDARD, 15.00 each) | `BENCH_SEAT_COUNT`, `BENCH_SEATS_PER_ROW`, `BENCH_SEAT_PRICE` |
| Synthetic customers | 2,000 (`bench.u0001` … `bench.u2000`) | `BENCH_CUSTOMER_COUNT` |
| Sniper bots | 200, client-side delay 0 ms | `BENCH_SNIPER_COUNT`, `BENCH_SNIPER_LATENCY_MS` |
| Hoarders | 200, spread over the human delay buckets | `BENCH_HOARDER_COUNT` |
| Humans | 1,600 (the rest), spread evenly over 20, 100 and 250 ms | `BENCH_HUMAN_LATENCIES_MS` |
| Random seed | `fairshot-task03` | `BENCH_SEED` |

With the defaults, humans are 534 / 533 / 533 across 20 / 100 / 250 ms and hoarders 67 / 67 / 66.

- **Reproducible:** labels and delay buckets come from `md5(seed, account ordinal)` orderings, and
  every timestamp is fixed, so the same parameters always produce the same data. The script
  prints an accounts fingerprint and an inventory fingerprint; with the defaults they are
  `f984c985fa15b978c392227233c73eb5` and `3a2644d5cc61a08041d50c9054844641`.
- **Idempotent:** re-running with the same parameters inserts nothing. Different parameters are
  refused (`FAIRSHOT_SEED`) until `bench-env.sh reset --yes`, so a database never mixes two
  workloads.
- **Labels are invisible to the application.** Workload classes and delays live only in
  `bench.synthetic_account`, in the benchmark-only `bench` schema. Usernames and display names
  carry no label, and labels are unrelated to user ids. `BenchmarkIsolationTest` fails if
  application code or migrations ever reference the `bench` schema.
- **Passwords:** every synthetic account uses the public, local-only password
  `bench-user-demo-pass`, stored as a **BCrypt cost-4** hash generated with Spring Security's
  `BCryptPasswordEncoder(4)`. The application's encoder reads the cost from each hash, so no
  authentication code or setting changes; demo users and every non-benchmark account keep
  cost 10.

## 4. Correctness invariant checker

[`benchmarks/check-invariants.sh`](../benchmarks/check-invariants.sh) runs
[`check-invariants.sql`](../benchmarks/sql/check-invariants.sql) read-only and prints a summary,
every violation and every unresolved payment.

| Exit | Meaning |
|---|---|
| 0 | All invariants hold. Unresolved payments may still be listed. |
| 1 | At least one invariant is violated. |
| 2 | The check could not run (stack down, not a benchmark database, SQL error). |

**Invariants** (any row fails the check):

| Group | Checks |
|---|---|
| No double booking | `DOUBLE_BOOKED_SEAT` |
| Booked seats, bookings and converted holds agree | `BOOKED_SEAT_WITHOUT_BOOKING_SEAT`, `BOOKING_SEAT_NOT_BOOKED`, `BOOKING_WITHOUT_SEATS`, `BOOKING_TOTAL_MISMATCH`, `BOOKING_HOLD_NOT_CONVERTED`, `CONVERTED_HOLD_WITHOUT_BOOKING`, `BOOKING_AFTER_HOLD_EXPIRY`, `BOOKING_PAYMENT_NOT_SUCCEEDED` |
| No duplicate capture for one logical payment (one hold) | `DUPLICATE_CAPTURE` |
| Captures correspond to bookings or confirmed voids | `SUCCEEDED_PAYMENT_WITHOUT_BOOKING`, `SUCCEEDED_PAYMENT_NOT_CAPTURED`, `CAPTURE_ON_FAILED_PAYMENT`, `VOID_NOT_CONFIRMED`, `DECLINE_NOT_CONFIRMED`, `CAPTURE_WITHOUT_PAYMENT_ATTEMPT` |
| Exactly one seat per benchmark hold | `BENCHMARK_HOLD_SEAT_COUNT` (holds of synthetic accounts) |

**Unresolved payment outcomes** (reported, never violations): attempts still `PENDING` or
`UNKNOWN`, with their provider ledger status (`CAPTURED`, `VOIDED`, `DECLINED` or none) and
amount. They are never counted as declined; scheduled reconciliation is deferred
([`fairness-model.md`](fairness-model.md) §8).

**Seat-event instrumentation.** `show_seat` keeps only a seat's current owner, so once a hold
ends nothing records how many seats it took. The bench schema therefore installs a trigger on
`show_seat` in the benchmark database only, which appends every ownership change to
`bench.seat_event`; the one-seat check counts from it. The trigger adds one small insert per seat
change, is identical for every policy, and is listed as a benchmark confounder. It is not a
Flyway migration and does not exist in the normal database.

The checker is tested by `BenchmarkToolingIT` (Testcontainers): valid data passes with unresolved
payments listed separately, and each invariant group fails on deliberately broken data. Double
booking is impossible while `booking_seat_showtime_seat_uk` exists, so that test drops the
constraint in its throwaway database to prove the checker detects it independently.

## 5. Not yet implemented

- The k6 workload simulator, metric queries and run orchestration (plan Day 5).
- Queues, admissions, offers and anti-hoarding (plan Days 1–3).
- Any benchmark run or result.
