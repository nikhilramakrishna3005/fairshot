# FairShot implementation plan (seven-day MVP)

- **Status:** Approved plan (Task 02 brief, 2026-12-14). Task 02 produced documentation. Task 03
  delivered the Day 5 groundwork: environment setup, the isolated benchmark stack, the
  reproducible seed script and the correctness checker
  ([`benchmark-environment.md`](benchmark-environment.md)). Task 04 completed the rest of Day 5
  (k6 scenarios, plan generator, runner, report generator) and the FCFS half of Day 6
  ([`fcfs-baseline-results.md`](fcfs-baseline-results.md)). Task 05 implemented Day 1 and the
  admission half of Day 2. Task 06 implemented Day 3 (protected release and exclusive offers)
  and the cancellation part of Day 4. Task 07 delivered the customer FairShot UI (waiting room,
  protected holds, exclusive offers, minimal admin protect). Task 09 completed the
  FairShot half of Day 6 ([`comparison-results.md`](comparison-results.md)). Task 09D analyzed
  offline what many accounts gain in the draw ([`account-multiplicity-results.md`](account-multiplicity-results.md)); the
  full-stack multiple-account experiment has not been run. Task 10B rewrote the README, and Task 10C added
  screenshots and a demo video ([`visa-demo.md`](visa-demo.md)). Task 10C.1 made the slot page show
  whether a used admission's hold is active, released, expired or confirmed, and re-recorded the video. Task 11
  added the README's motivation and headline chart and removed the Movies link from the visa pages.
  Lock-order conflict C9, which the benchmarks found, is fixed (Task 09C.3,
  [`fairness-model.md`](fairness-model.md) §7.3).
- **Goal:** a showcaseable MVP that demonstrates fair allocation of scarce seats on top of
  Cinéva, with correctness proven by tests and fairness measured by reproducible benchmarks.
- **Specifications:** [`fairness-model.md`](fairness-model.md),
  [`threat-model.md`](threat-model.md), [`benchmark-methodology.md`](benchmark-methodology.md),
  [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

Cinéva's original 10-hour plan is kept as a historical record in
[`implementation-plan.md`](implementation-plan.md).

## 1. Scope

### Mandatory

1. **Randomized admission:** one queue per showtime, one entry per customer, a randomized draw
   for opening-window entries, arrival order afterwards, time-limited unpredictable admission
   IDs consumed in the hold transaction.
2. **Protected release:** seats from expired or released holds on protected showtimes become
   `RELEASED`, not directly holdable while eligible customers wait.
3. **Exclusive offers:** `OFFERED` seats owned by one entry until expiry; atomic acceptance;
   expired offers pass to the next eligible customer.
4. **Correctness tests:** unit, Testcontainers integration and latch-driven concurrency tests
   for every new rule and every lock-order conflict in [`fairness-model.md`](fairness-model.md) §7.3.
5. **Reproducible benchmarks:** k6 workloads comparing FCFS and FairShot, five runs per
   configuration, recorded seeds, metrics from [`benchmark-methodology.md`](benchmark-methodology.md).

### Optional (only if mandatory work is complete and green)

- A minimal UI: join the queue, see your status, accept an offer.
- Anti-hoarding cooldowns, with false-positive penalties measured.

### Deferred (not in this MVP)

Redis; microservices; server-sent events (SSE) or other push updates; AIMD or other adaptive
admission control; party-size declaration in the queue; inventory types other than showtime
seats; real identity verification;
advanced dashboards; AI features. Also still deferred from Cinéva: scheduled payment
reconciliation, Kafka, Solr, real payments, HTTPS and production deployment.

## 2. Day-by-day plan

Each day is one or more reviewable tasks on its own feature branch, merged by the human owner.
A day's acceptance criteria must pass before the next day starts.

### Day 1: Queue schema and joining

- Flyway migration: `admission_queue` (one per showtime, opening time, window length,
  status) and `queue_entry` (customer, join time, arrival sequence, band, rank, state,
  admission ID and expiry), with unique, foreign-key and row-shape constraints.
- The approved `admission` package owns these tables; `booking` may call it, and it never calls
  `booking` ([`fairness-model.md`](fairness-model.md) §5.5).
- Join and read-own-entry endpoints; showtimes without a queue keep FCFS behavior.
- Injected random generator (`SecureRandom` in production, seeded in tests and benchmarks).

**Acceptance:** joining twice returns one entry (constraint and API test); joining before
`opens_at` is refused; entries record band and arrival order from the test `Clock`; all
inherited tests pass.

### Day 2: Draw and admission

- The draw: one random permutation of opening-band ranks after the window closes; late-band
  ordering by arrival.
- The allocator (scheduled, 1 s default interval, configurable) performs the draw, then issues
  admissions in rank order: at most `min(10 − outstanding, AVAILABLE seats − outstanding)` new
  admissions per run (cap configurable), 120-second TTL, lazy expiry; no admission before the
  draw.
- Hold creation on protected showtimes requires an admission, consumed in the same transaction,
  takes exactly one seat, and may claim only a seat whose stored status is `AVAILABLE`.
  Unprotected showtimes keep the 10-seat limit.

**Acceptance:** a seeded draw is reproducible and is a permutation (unit test); no admission
exists before the draw completes; late arrivals always rank after the opening band; a hold
without a valid admission is refused; a protected hold of two or more seats is refused while an
FCFS hold of up to 10 still succeeds; a failed hold does not consume the admission; concurrent
holds with one admission produce exactly one hold (concurrency test); expired admissions are
refused at the exact expiry instant; outstanding admissions never exceed `min(cap, AVAILABLE
seats)` under concurrent allocator runs and holds; an admitted customer cannot hold a seat whose
hold expired (refused even with nobody waiting); a forfeited customer cannot rejoin the drop.

**Task 05 (implemented, not merged).** Migrations `V14__admission_queue.sql` and
`V15__protected_hold_admission_link.sql`. Package `com.moviebooking.admission` owns the queue,
the draw and admission issuance; `booking` calls it and it never calls `booking`. The allocator
(`AdmissionAllocator` + `AdmissionAllocatorScheduler`, interval `fairshot.allocator.interval`,
default 1 s) draws, forfeits expired admissions and issues new ones. REST:
`POST /api/admin/showtimes/{id}/admission-queue`, `GET` and `POST /api/showtimes/{id}/queue`,
`GET /api/showtimes/{id}/queue/me`, `GET /api/admissions/{id}`. Contracts are in
[`api.md`](api.md). Tests: `AdmissionDrawTest`, `QueueEntryRulesTest`, `RandomConfigTest`,
`AdmissionQueueApiIT`, `ProtectedHoldIT`, `ProtectedConcurrencyIT`.

**Task 05 fail-closed behavior was replaced in Task 06.** See Day 3.

### Day 3: Protected release and exclusive offers

- Migration replacing `show_seat` status and row-shape constraints with `RELEASED` and
  `OFFERED`, offer owner and offer expiry.
- Release, expiry in checkout, and same-customer stale-hold expiry move seats to `RELEASED` on
  protected showtimes; lazy takeover disabled there.
- Allocator: expire holds, make one-seat offers (60-second TTL) in rank order, pass expired
  offers on (a previously `OFFERED` entry forfeits; an `ADMITTED` entry forfeits only once its
  admission has also expired), return seats to `AVAILABLE` when nobody is eligible.
- Fallback offers to admitted entries that cannot obtain a seat, by original rank, until their
  admission expires; using the admission or the offer ends the other in the same transaction
  ([`fairness-model.md`](fairness-model.md) §5.7).
- Offer acceptance: offer check, one-seat hold creation and entry update in one transaction.
- No second turn: an entry whose hold is released or expires without a booking stays `CONSUMED`.

**Acceptance:** an expired or released seat cannot be held directly by any admission (concurrency
test with many admitted clients racing the offer owner); accepting an offer is atomic
(fault-injection test rolls back all of its changes); an expired offer passes to the next
eligible entry, the previously `OFFERED` entry is `FORFEITED`, and an `ADMITTED` entry with a live
admission stays `ADMITTED` after its fallback offer expires; an admitted entry in a fixture with no
`AVAILABLE` seat receives a fallback offer ahead of lower-ranked waiting entries; concurrent use
of one entry's admission and offer yields exactly one hold; an abandoned hold does not re-queue
its entry; FCFS showtimes behave exactly as before.

**Task 06 (implemented, not merged).** Migration `V16__released_and_offered_seats.sql`.
Protected release and checkout of an expired protected hold move seats to `RELEASED`. The
allocator offers each released seat to the next eligible entry for 60 seconds, passes an expired
offer on, and returns a seat to `AVAILABLE` only when nobody is eligible. Accepting an offer
creates the hold and consumes the entry in one transaction. Using an admission returns a
fallback offer to `RELEASED` in that same transaction. Cancellation follows D21
(`SHOWTIME_HAS_LIVE_ADMISSIONS`, `SHOWTIME_HAS_LIVE_OFFERS`) instead of refusing every protected
showtime. C1–C4 and C6–C8 are verified by the tests named in the fairness model. C5 was
measured in Task 09C, which also found C9 (fixed in Task 09C.3). Task 07 added the FairShot customer UI and
Playwright coverage for protected sales.

### Day 4: Payments, cancellation and lock order

- Tests that late capture after reallocation is voided and the next customer's hold is
  unaffected; idempotent replay still charges once.
- Cancellation of a protected showtime is rejected while live admissions, live offers or any
  existing blocker (bookings, in-flight payments, live holds) remain; otherwise it closes the
  queue and resets the new seat states ([`fairness-model.md`](fairness-model.md) §6.6).
- Seat map, admin schedule and catalog readers handle every state; `RELEASED`, `OFFERED` and
  expired `HELD` seats on protected showtimes are never shown as available.
- Resolve and test each conflict in [`fairness-model.md`](fairness-model.md) §7.3.

**Acceptance:** latch-driven races of allocator against offer acceptance, release, checkout
confirmation and cancellation complete with no deadlock (`40P01`) and only expected conflicts;
each of the eight §7.3 conflicts is marked verified only with the test that proves it named in
the table; any conflict without such a test stays unresolved, with a reason.

### Day 5: Benchmark harness

- k6 scenarios for genuine users, bots and hoarders with controlled client-side delay buckets
  (documented as not real network latency) and seeds; every hold requests exactly one seat under
  both policies.
- A reproducible, benchmark-only seed script under `benchmarks/` for synthetic accounts with
  BCrypt cost-4 hashes; no Flyway migration and no change to normal authentication.
- SQL queries for every metric in [`benchmark-methodology.md`](benchmark-methodology.md) §3.
- A script that resets state, runs one configuration with one seed and stores raw output under
  `benchmarks/results/`.

**Acceptance:** two runs with the same seed and configuration produce the same workload
(same participants, schedule and payment outcomes); the post-run check confirms one seat per
hold under both policies; the seed script produces identical accounts
for identical parameters and refuses to run without an explicit benchmark target; demo users and
the application's password encoder are unchanged; correctness checks run automatically after
every run.

### Day 6: Benchmark runs

- Five FCFS and five FairShot runs with identical settings; the multiple-account experiment.
- Results stored with seeds, settings and the commit, and summarized without extrapolation.

**Acceptance:** every run passes the correctness checks or is reported as failed with its data;
results are written to the repository exactly as measured.

### Day 7: Documentation, review and buffer

- README and status tables updated to what was actually implemented and measured.
- Review fixes; optional items only if time remains.

**Acceptance:** documentation matches the code and recorded results; every unimplemented item
is labeled; the full test suite passes.

## 3. Dependencies

| Item | Depends on |
|---|---|
| Day 2 admission | Day 1 schema and random generator |
| Day 3 offers | Day 2 allocator and admission consumption |
| Day 4 conflict verification | Days 2–3 transactions |
| Day 5 metrics | Provenance data from Days 2–3 (initial vs released seats, release time, hold-to-entry link) |
| Day 6 runs | Day 5 harness and seed script |
| Optional UI | Days 1–3 endpoints |
| Optional cooldowns | Day 3; adds the false-positive metric |

## 4. Scope cuts, in order

If time runs short, cut in this order. Mandatory items are never cut; quality is not cut.

1. Anti-hoarding cooldowns.
2. Minimal UI (the API and tests remain the demonstration).
3. Range of the multiple-account experiment (fewer values of *k*, never fewer than five runs
   per point).
4. Population size of the benchmark (smaller, still recorded and identical across
   configurations).

If a mandatory item cannot be finished, it is reported as incomplete; it is not described as done.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Lock-order conflicts (§7.3) cause deadlocks under load | Day 4 races before any benchmark; benchmarks report `SEATS_BUSY` counts. |
| Allocator liveness gaps leave released seats idle | Correctness is unaffected; idle time is measured. |
| BCrypt per request dominates benchmark latency | Benchmark-only users with cost-4 hashes (methodology §6.1); normal authentication unchanged. |
| A new fairness ambiguity is found during implementation | Stop and ask the owner; record the decision in the fairness model before coding it (all earlier ambiguities are decided, §10). |
| Seven days is tight for mandatory scope | Cut list above; optional work starts only after Day 4 acceptance. |
