# FairShot implementation plan (seven-day MVP)

- **Status:** Approved plan (Task 02 brief, 2026-12-14). No day of this plan has started; Task 02
  produced documentation only.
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
admission control; inventory types other than showtime seats; real identity verification;
advanced dashboards; AI features. Also still deferred from Cinéva: scheduled payment
reconciliation, Kafka, Solr, real payments, HTTPS and production deployment.

## 2. Day-by-day plan

Each day is one or more reviewable tasks on its own feature branch, merged by the human owner.
A day's acceptance criteria must pass before the next day starts.

### Day 1: Queue schema and joining

- Flyway migration: `admission_queue` (one per showtime, opening time, window length,
  status) and `queue_entry` (customer, join time, arrival sequence, band, rank, state,
  admission ID and expiry), with unique, foreign-key and row-shape constraints.
- Join and read-own-entry endpoints; showtimes without a queue keep FCFS behavior.
- Injected random generator (`SecureRandom` in production, seeded in tests and benchmarks).

**Acceptance:** joining twice returns one entry (constraint and API test); joining before
`opens_at` is refused; entries record band and arrival order from the test `Clock`; all
inherited tests pass.

### Day 2: Draw and admission

- The draw: one random permutation of opening-band ranks after the window closes; late-band
  ordering by arrival.
- The allocator issues admissions in rank order with expiry; lazy admission expiry.
- Hold creation on protected showtimes requires an admission, consumed in the same transaction.

**Acceptance:** a seeded draw is reproducible and is a permutation (unit test); late arrivals
always rank after the opening band; a hold without a valid admission is refused; a failed hold
does not consume the admission; concurrent holds with one admission produce exactly one hold
(concurrency test); expired admissions are refused at the exact expiry instant.

### Day 3: Protected release and exclusive offers

- Migration replacing `show_seat` status and row-shape constraints with `RELEASED` and
  `OFFERED`, offer owner and offer expiry.
- Release, expiry in checkout, and same-customer stale-hold expiry move seats to `RELEASED` on
  protected showtimes; lazy takeover disabled there.
- Allocator: expire holds, make offers in rank order, pass expired offers on, return seats to
  `AVAILABLE` when nobody is eligible.
- Offer acceptance: offer check, hold creation and entry update in one transaction.

**Acceptance:** an expired or released seat cannot be held directly while an eligible customer
waits (concurrency test with many clients racing the offer owner); accepting an offer is atomic
(fault-injection test rolls back all three changes); an expired offer passes to the next eligible
entry; FCFS showtimes behave exactly as before.

### Day 4: Payments, cancellation and lock order

- Tests that late capture after reallocation is voided and the next customer's hold is
  unaffected; idempotent replay still charges once.
- Cancellation closes the queue and handles admissions, offers and the new seat states.
- Seat map, admin schedule and catalog readers handle every state.
- Resolve and test each conflict in [`fairness-model.md`](fairness-model.md) §7.3.

**Acceptance:** latch-driven races of allocator against offer acceptance, release, checkout
confirmation and cancellation complete with no deadlock (`40P01`) and only expected conflicts;
each §7.3 row is marked verified with the test that proves it, or remains open with a reason.

### Day 5: Benchmark harness

- k6 scenarios for genuine users, bots and hoarders with latency buckets and seeds.
- Reproducible fixture seeding for synthetic accounts, outside production migrations.
- SQL queries for every metric in [`benchmark-methodology.md`](benchmark-methodology.md) §3.
- A script that resets state, runs one configuration with one seed and stores raw output.

**Acceptance:** two runs with the same seed and configuration produce the same workload
(same participants, schedule and payment outcomes); correctness checks run automatically after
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
| Day 6 runs | Day 5 harness; benchmark auth decision (methodology B1) |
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
| BCrypt per request dominates benchmark latency | Decide methodology B1 before Day 6; same treatment for both configurations. |
| Seven days is tight for mandatory scope | Cut list above; optional work starts only after Day 4 acceptance. |
