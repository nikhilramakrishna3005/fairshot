# ADR 0004: PostgreSQL for queue and admission; k6 for workload simulation

- **Status:** Accepted in principle (2026-12-14). Both decisions were approved by the human
  engineering owner in the FairShot Task 02 brief. Final acceptance is recorded when the Task 02
  pull request is merged.
- **Date:** 2026-12-14
- **Deciders:** human engineering owner
- **Implementation note (Task 05, 2026-12-14):** queue and admission tables exist
  (`V14__admission_queue.sql`, `V15__protected_hold_admission_link.sql`) and the admission
  package issues admissions in PostgreSQL. k6 scripts exist for the
  FCFS baseline (Task 04). Update (Task 10B): offers are stored in `show_seat` (`V16`, Task 06), and the FairShot workload
  was measured in Task 09C. ADR 0001 (Redis deferred) remains
  in force.

## Context

FairShot adds a protected admission queue, randomized ranking, admissions and exclusive offers of
released seats to Cinéva ([`../fairness-model.md`](../fairness-model.md)). Two choices follow:

1. **Where queue and admission state lives.** Waiting rooms are commonly built on Redis (sorted
   sets for rank, TTL keys for admission tokens, atomic scripts for pop-and-admit).
2. **How demand is simulated** to compare FCFS with FairShot reproducibly
   ([`../benchmark-methodology.md`](../benchmark-methodology.md)).

The deciding constraint is FairShot's central rule: **an admission or offer is consumed in the
same transaction that creates the hold** (D6, D9). Seat ownership is already authoritative in
PostgreSQL (ADR 0001).

## Decision 1: PostgreSQL for queue and admission state

Queue, entries, ranks, admissions and offers are PostgreSQL tables managed by Flyway, locked
with the same ordered `SELECT … FOR UPDATE` and bounded `lock_timeout` as seat holds. The
allocator uses `FOR UPDATE SKIP LOCKED` where it scans for work, following the existing outbox
relay. No Redis.

### Alternatives

| Option | Summary |
|---|---|
| A. Redis for queue and admission, PostgreSQL for seats | Sorted set per showtime, admission tokens as TTL keys, seats in PostgreSQL. |
| B. Redis as a front waiting room only | Redis rate-limits and queues HTTP traffic before the application; the application never sees most clients. |
| C. PostgreSQL for everything (chosen) | Queue and admission rows live next to `seat_hold` and `show_seat`. |

### Why C

- **Atomic consumption.** Consuming an admission and creating a hold is one local transaction.
  With Option A it spans two systems: a hold could commit after the token was spent and lost, or
  a token could be consumed while the hold rolled back. Fixing that needs compensation logic and
  its own tests, which is the class of problem ADR 0001 avoided for seats.
- **One lock order.** Queue rows join the existing global lock order
  ([`../fairness-model.md`](../fairness-model.md) §7), so deadlock freedom is reasoned about and
  tested in one database.
- **Database backstops.** One entry per customer, unique ranks, offer ownership and row shapes
  are `UNIQUE`, foreign-key and `CHECK` constraints. Redis has no equivalent.
- **Durability.** A restart or failover cannot lose ranks or admissions that were acknowledged;
  Redis with asynchronous replication can.
- **Testability.** Testcontainers PostgreSQL already backs every integration test; no second
  container or fake is needed.
- **Scale of the MVP.** One showtime with thousands of entries is a small table. Throughput is
  limited by the per-showtime serialization that already exists (conflict C5), not by the store.

### Costs

- Queue reads and writes add load to the primary database, alongside seat holds.
- Per-showtime serialization on the showtime and queue rows limits hold throughput for one hot
  showtime. The benchmark measures it (p95 latency); it is not claimed to scale.
- No front-door waiting room: every client still reaches the application. Option B remains the
  likely answer for real traffic volumes and would not change where admission is decided.

### When to revisit

- Benchmarks show queue operations, not seat locks, are the PostgreSQL bottleneck.
- Traffic must be absorbed before reaching the application (Option B), with PostgreSQL still
  deciding admission and seat ownership.

## Decision 2: k6 for workload simulation

Synthetic demand is generated with [k6](https://k6.io) scripts kept in the repository and run
from the k6 binary or its official container image, outside the application.

### Alternatives

| Option | Summary |
|---|---|
| A. k6 (chosen) | Scriptable load tool; JavaScript scenarios; per-request tags and percentile metrics; `randomSeed()` for reproducible randomness. |
| B. Gatling | JVM load tool; Scala/Java DSL. Capable, heavier to set up, and adds a second JVM build. |
| C. JMeter | GUI-oriented; scenarios in XML; harder to review in pull requests. |
| D. JUnit + custom thread pools | Already used for concurrency tests; not designed for timed scenarios, arrival schedules or latency percentiles. |

### Why A

- Scenarios are plain-text scripts that are reviewable in pull requests.
- `randomSeed()` seeds k6's random generator per run, which the methodology requires (recorded
  seeds, identical workloads for FCFS and FairShot).
- Scenario executors model arrival schedules (for example, everyone arriving at the window
  opening), and tags give per-endpoint p95 latency directly.
- It is a single binary with no runtime dependency on the application's build; it runs on the
  cloud VM used for development (k6 v1.4.2 verified installable on 2026-12-14).

### Costs and limits

- k6 runs JavaScript in its own runtime, not Node, so frontend code and npm packages cannot be
  reused.
- k6 does not simulate network latency; latency buckets are approximated with client-side
  delays (methodology §4.2).
- k6 is a new development tool, not an application dependency. The JUnit concurrency tests stay
  the proof of correctness; k6 measures behavior under load and does not replace them.

## Consequences

- AGENTS.md permits k6 for benchmarks and continues to forbid Redis without a new ADR.
- New tables follow the existing rules: Flyway migrations only, constraints as backstops,
  timestamps from the injected `Clock`, no time-based column defaults.
