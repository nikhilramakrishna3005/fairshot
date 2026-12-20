# FairShot benchmark methodology and metrics

- **Status:** Methodology (Task 02, 2026-12-14). The benchmark environment, synthetic data and
  correctness checker exist since Task 03, and the k6 workload simulator, runner and report
  generator since Task 04 ([`benchmark-environment.md`](benchmark-environment.md)). Task 09B added the
  FairShot client and the comparison ([`comparison-experiment.md`](comparison-experiment.md)).
  **Only FCFS baseline results exist** ([`fcfs-baseline-results.md`](fcfs-baseline-results.md)):
  FairShot has only been smoke-tested, so nothing here is yet a claim about FairShot's performance
  or fairness.
- **Related:** [`fairness-model.md`](fairness-model.md), [`threat-model.md`](threat-model.md),
  [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

## 1. Question

> Under identical synthetic demand, does FairShot allocate scarce seats less by speed than
> first-come-first-served (FCFS), without giving up correctness?

Two configurations are compared:

| Configuration | Behavior |
|---|---|
| **FCFS** (baseline) | Cinéva's existing flow on a showtime with no queue: the first hold request to lock a seat wins it; expired holds are taken over lazily by whoever asks next. |
| **FairShot** | The same showtime shape with a protected queue: randomized opening-window ranking, admission-gated holds, protected release and exclusive offers ([`fairness-model.md`](fairness-model.md)). |

## 2. Experimental controls

Every comparison must hold these constant, and every published result must list them:

- **Identical synthetic workload** for both configurations: the same participant population,
  behaviors, latency buckets, arrival schedule and payment-outcome mix, generated from the
  same seed.
- **Identical one-seat purchasing limit (D30).** FairShot allows one seat per hold on protected
  showtimes. The FCFS application path still accepts up to 10 seats, so the benchmark workload
  requests **exactly one seat per hold under both policies**, and the post-run checks (§3.3)
  verify it. Without this, FCFS participants could take up to 10 seats per hold and the policies
  would not face identical demand. The application's FCFS limit is not changed.
- **Five repeated runs per configuration.** Each run's seed is recorded. Runs use seeds
  `s1…s5`, and run *i* of FCFS and run *i* of FairShot use the same seed `si`.
- **Identical benchmark settings:** hardware and VM size, Docker Compose stack, PostgreSQL
  version and settings, JVM settings, connection-pool size, hold TTL, admission and offer TTLs,
  outstanding-admission cap, allocator interval, `lock_timeout`, seats per showtime, seats per
  hold (1), BCrypt cost of synthetic accounts, k6 version and script version (Git commit).
- **Fresh state per run:** the database is reset and the same fixtures are seeded before each
  run, so runs are independent.
- **Reporting:** for each metric, the median and the minimum–maximum range over the five runs,
  plus every per-run value. No run is discarded without a written reason in the results.
  Correctness metrics are reported per run, not averaged.

## 3. Metrics

### 3.1 Fairness

| Metric | Definition | Expected direction for FairShot |
|---|---|---|
| **Booking success rate by network-latency bucket** | For each latency bucket (simulated by controlled client-side delay, §4.2): participants in the bucket who obtained a confirmed booking, divided by participants in the bucket. | Similar across buckets. Under FCFS, success is expected to fall as latency rises. |
| **Genuine-user success rate** | Genuine participants with a confirmed booking, divided by genuine participants. | Higher than FCFS when bots are present. |
| **Bot share of initial inventory** | Seats from initial (`AVAILABLE`) inventory booked by bot accounts, divided by all seats booked from initial inventory (not by all bookings). | Close to the bots' share of entries (one account per person). |
| **Bot share of released inventory** | Seats booked from released inventory (through offers in FairShot; through lazy takeover of an expired hold in FCFS), booked by bot accounts, divided by all seats booked from released inventory. Also reported among contenders only, excluding the released-inventory scenario's setup cohort. | Close to the bots' share of eligible waiting entries. |
| Bot share of all booked seats | Seats booked by bot accounts, divided by all booked seats. Reported for context next to the two shares above. | — |

A seat counts as **released inventory** when another hold held it before the booking's own hold
(from `bench.seat_event`); otherwise it is initial inventory. Seats that a setup cohort never
claimed are therefore initial inventory.
| **Hoarded seat-minutes** | Sum over holds that ended without a booking of `seats × (end − created_at)` in minutes, where `end` is the release time or `expires_at`, whichever came first. | Reported for both; FairShot alone does not reduce it unless cooldowns are implemented. |
| **False-positive penalties** (only if anti-hoarding cooldowns are implemented) | Genuine participants who received a cooldown, divided by genuine participants; also reported as a count. | As low as possible; reported next to the hoarding reduction it buys. |

Provenance needed for these metrics, to be added during implementation and checked by tests:
whether a hold took initial or released seats, the end time of released holds (Cinéva stores
no release timestamp today), and a link from each hold to its queue entry.

### 3.2 Performance

| Metric | Definition |
|---|---|
| **p95 API latency** | 95th-percentile server response time per endpoint (join, admission status, hold, offer accept, pay), from k6's `http_req_duration` with tags per endpoint. Reported with p50 and p99. Requests delayed by the client's simulated latency are measured from when the request is sent. |
| Error mix | Counts per status and error code (for example `SEATS_BUSY`, `SEATS_UNAVAILABLE`), so lock contention is visible. |

### 3.3 Correctness (must hold in every run)

A run that violates any of these is reported as a **failed run**, not averaged away.

| Check | Definition |
|---|---|
| **No double-booking** | No `(showtime_id, seat_id)` appears in more than one `booking_seat` row, and every `BOOKED` seat has exactly one booking. (The unique constraint makes a violation impossible; the check proves the constraint was in place and the data agrees.) |
| **No duplicate capture for one logical payment** | Each idempotency key has at most one ledger entry, and each hold has at most one capture that was not voided. |
| **Every capture is accounted for** | Every `CAPTURED` ledger entry belongs to a `SUCCEEDED` attempt that has a booking. Every `VOIDED` entry belongs to a `VOIDED` attempt with no booking. |
| **Unresolved outcomes are listed** | Attempts still `PENDING` or `UNKNOWN` at the end of the run are counted and listed with their ledger status and amount, never counted as declined. Scheduled reconciliation is deferred, so the harness polls each unresolved attempt once after the load ends and reports both the before and after counts. |
| **Expired holds never converted** | No booking whose hold had `expires_at <=` the booking's `created_at`. |
| **Offer exclusivity** (FairShot) | No hold contains a seat that was offered to a different entry at the hold's creation time. |
| **No bypass of reallocation** (FairShot) | No admission-created hold contains a seat that was `RELEASED`, `OFFERED` or an expired `HELD` seat when the hold was created. |
| **Admission bound** (FairShot) | Outstanding admissions never exceeded `min(cap, AVAILABLE seats)`; any fallback offer to an admitted entry (fairness model §5.7) is counted and listed. |
| **One seat per hold** (both policies) | Every hold created during the run contains exactly one seat (D30). A violation means the workload was not identical and the run is invalid. |

## 4. Workload

### 4.1 Population

Each run simulates one protected showtime (or one FCFS showtime) with far more demand than
seats. The values below are the seed script's defaults (Task 03); they are configurable, and the
values used are recorded with the results.

| Parameter | Default |
|---|---|
| Seats | 500 (one high-demand showtime) |
| Synthetic customers | 2,000: 1,600 humans, 200 sniper bots, 200 hoarders |
| Accounts per participant | 1 (primary experiment) |
| Opening window | 60 s (FairShot runs; set when the queue exists) |
| Seats per hold | 1, under both policies (D30) |
| Hold TTL / minimum time left to pay | 15 s / 5 s (benchmark stack only) |
| Payment outcomes | Mix of success, decline and timeout, from the run seed |

### 4.2 Latency buckets

**These are controlled client-side delays, not actual network latency** (approved, §6.2). Each
virtual user is assigned a **latency bucket**: humans and hoarders 20, 100 or 250 ms (spread
evenly by the seed script), sniper bots 0 ms. The k6
script waits that long before sending every request. This models "this client's requests arrive
later", which is what decides FCFS outcomes, but it does not reproduce round-trip time, jitter,
packet loss or bandwidth limits, and the server sees every connection as local. Results are
reported per **delay bucket** and must not be described as measurements under real network
conditions.

### 4.3 Behaviors

- **Genuine users** join once at a random time inside the opening window, wait for admission
  or an offer, pick one seat, and pay.
- **Bots** join at the first instant, poll at a high fixed rate, retry on every conflict, and in
  FCFS poll the seat map to catch released seats.
- **Hoarders** hold one seat (the limit under both policies) and let the hold expire.

## 4.4 Reusing workload plans for FairShot

A plan (`plan.json`) is generated from the scenario, the run seed, the seeded accounts and the
seat count only; the generator takes no policy input, and the plan contains no policy-specific
field. Regenerating a stored plan from its seed reproduces it byte for byte. A FairShot run *i*
therefore uses the same plan as FCFS run *i*, with the same participants, roles, start offsets,
sessions, think, retry and refresh ranges, payment outcomes and per-participant seeds.

A FairShot client must interpret the plan exactly as the FCFS client does: start at
`t0 + startOffsetMs`, stop at the end of `sessionMs`, wait `latencyMs` before every request, use
`refreshMs` as its polling interval (for queue position and offers instead of the seat map),
`thinkMs` before choosing a seat, `payThinkMs` before paying, and the planned payment outcomes.
Only the protocol differs (join the queue, wait for admission or an offer, then hold and pay).

Caveats to record with FairShot results:

- The released-inventory scenario's setup cohort exhausts the seats at `t0` only because FCFS
  serves everyone immediately. Under FairShot the same cohort goes through the queue and, if it
  joins inside the opening window, is ranked in the same draw as the contenders. The demand is
  identical; whether released inventory is still isolated is part of the result, not assumed.
- The opening window and allocator interval are policy settings, not plan fields. They are fixed in
  [`comparison-experiment.md`](comparison-experiment.md) §1 and recorded with the results.
- The original patience limits are shorter than FairShot's registration window plus service time. They
  stay a valid condition; a separate condition extends them equally for both policies
  ([`comparison-experiment.md`](comparison-experiment.md) §2).

## 5. Multiple-account experiment (separate)

**Status:** the effect on ranks in the draw was analyzed offline (Task 09D, [`account-multiplicity-results.md`](account-multiplicity-results.md)). The full-stack
experiment described below has not been run.

Repeats FairShot only (and FCFS for reference) with bot operators controlling *k* accounts each,
for several values of *k* (for example 1, 5, 20), everything else unchanged and five runs per
point. The expected result is that bot share grows roughly in proportion to the number of
entries bots control. This experiment demonstrates the limitation stated in
[`threat-model.md`](threat-model.md) §1. It is not evidence that FairShot resists bots.

## 6. Approved benchmark infrastructure decisions (Task 02 review, 2026-12-14)

### 6.1 Benchmark-only synthetic users with BCrypt cost 4

- Every authenticated request uses HTTP Basic, so the server verifies a BCrypt hash per request.
  At the default cost (10) this would dominate benchmark latency and CPU.
- **Synthetic benchmark users are stored with BCrypt cost-4 hashes.** `BCryptPasswordEncoder`
  reads the cost from each stored hash, so verifying these users needs **no change to
  authentication code or configuration**.
- **Normal authentication is never weakened:** the application's encoder, the demo and
  Playwright users, and every non-benchmark account keep the default cost. No profile, flag or
  configuration lowers the cost for anyone else.
- Cost 4 still costs something; both configurations pay it equally, and it is listed with the
  recorded settings.

### 6.2 Controlled client-side delays

Latency buckets are client-side delays in the k6 script (§4.2), documented as such in every
result. `tc netem` and proxies are not used.

### 6.3 Reproducible benchmark-only seed script

Implemented in Task 03 as `benchmarks/seed.sh` ([`benchmark-environment.md`](benchmark-environment.md) §3).

- Synthetic accounts are created by a **benchmark-only seed script** under `benchmarks/`, never
  by a Flyway migration, so they can never reach a normal database through application startup.
- Given the same parameters (participant count, bot share, accounts per operator, seed), it
  produces the same usernames, roles and cost-4 hashes every time.
- Usernames use the reserved prefix `bench.` (`bench.u0001` …) and carry no workload label, so
  synthetic accounts are distinguishable from demo users while the application cannot tell bots
  from humans. Labels live only in the benchmark-only `bench` schema.
- The script runs only against the isolated benchmark stack, and its SQL refuses any database
  whose name does not end in `_bench`, as a guard against seeding a normal database.
- Passwords are synthetic, public and local-only, like the demo accounts, and must never be real
  credentials.

### 6.4 Results location

Results are stored under **`benchmarks/results/`**, one directory per run set, for example
`benchmarks/results/<date>-<commit>/`, containing the reduced k6 output and the checksum of the raw
output (archived outside Git, [`comparison-experiment.md`](comparison-experiment.md) §8), the settings and seeds, the
SQL used for every metric and its output, and a summary written from those files without
extrapolation.

## 7. Known confounders

- **Delays are not network latency** (§4.2, §6.2).
- **BCrypt cost 4** is still per-request work on the server (§6.1).
- **Seat-event trigger.** The benchmark database records every seat ownership change in
  `bench.seat_event` (one extra insert per seat change), identically for both policies
  ([`benchmark-environment.md`](benchmark-environment.md) §4).
- **Single machine.** k6, the application and PostgreSQL may share one host, so they compete
  for CPU. Results are comparisons between configurations on the same host, not capacity claims.
- **Clock and TTLs.** Benchmarks run against the real UTC clock; tests use the mutable test
  clock. By default benchmarks use the approved TTLs (admission 120 s, offer 60 s) and Cinéva's
  8-minute hold TTL; any change is applied identically to both configurations and recorded.
- **Allocator interval.** FairShot reallocates released seats on the allocator's schedule (1 s
  by default), while FCFS releases them implicitly at hold expiry. The interval is recorded, and
  idle time of released seats is part of the comparison, not hidden.
- **One-seat limit.** Limiting FCFS to one seat per hold in the workload (D30) makes demand
  identical but is not how Cinéva is normally used; results describe one-seat demand only.
- **Synthetic bots** follow scripts; real operators adapt.
