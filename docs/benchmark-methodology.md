# FairShot benchmark methodology and metrics

- **Status:** Methodology only (Task 02, 2026-12-14). **No benchmark has been run and no results
  exist.** Results will be added to this repository with their seeds and raw data when
  measured; until then, nothing here is a claim about FairShot's performance or fairness.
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
- **Five repeated runs per configuration.** Each run's seed is recorded. Runs use seeds
  `s1…s5`, and run *i* of FCFS and run *i* of FairShot use the same seed `si`.
- **Identical benchmark settings:** hardware and VM size, Docker Compose stack, PostgreSQL
  version and settings, JVM settings, connection-pool size, hold TTL, admission and offer TTLs,
  `lock_timeout`, seats per showtime, BCrypt cost of synthetic accounts, k6 version and script
  version (Git commit).
- **Fresh state per run:** the database is reset and the same fixtures are seeded before each
  run, so runs are independent.
- **Reporting:** for each metric, the median and the minimum–maximum range over the five runs,
  plus every per-run value. No run is discarded without a written reason in the results.
  Correctness metrics are reported per run, not averaged.

## 3. Metrics

### 3.1 Fairness

| Metric | Definition | Expected direction for FairShot |
|---|---|---|
| **Booking success rate by network-latency bucket** | For each latency bucket (§4.2): participants in the bucket who obtained a confirmed booking, divided by participants in the bucket. | Similar across buckets. Under FCFS, success is expected to fall as latency rises. |
| **Genuine-user success rate** | Genuine participants with a confirmed booking, divided by genuine participants. | Higher than FCFS when bots are present. |
| **Bot share of initial inventory** | Seats from initial (`AVAILABLE`) inventory booked by bot accounts, divided by all seats booked from initial inventory. | Close to the bots' share of entries (one account per person). |
| **Bot share of released inventory** | Seats booked from released inventory (through offers in FairShot; through lazy takeover of an expired hold in FCFS), booked by bot accounts, divided by all seats booked from released inventory. | Close to the bots' share of eligible waiting entries. |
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

## 4. Workload

### 4.1 Population

Each run simulates one protected showtime (or one FCFS showtime) with far more demand than
seats. The defaults below are starting values for the first benchmark task. Their final values
are recorded with the results.

| Parameter | Starting value |
|---|---|
| Seats | 100 |
| Participants | 1,000 (900 genuine, 100 bots) |
| Accounts per participant | 1 (primary experiment) |
| Opening window | 60 s |
| Hoarders | 10% of participants hold and never pay |
| Payment outcomes | Mix of success, decline and timeout, from the run seed |

### 4.2 Latency buckets

Real network latency is not reproduced. Each virtual user is assigned a **latency bucket**
(for example 0, 50, 150 and 400 ms) and adds that delay before every request. This models
"arrives later" faithfully for FCFS but is not true round-trip latency; using `tc netem` or a
proxy instead is an open question (§7).

### 4.3 Behaviors

- **Genuine users** join once at a random time inside the opening window, wait for admission
  or an offer, pick seats, and pay.
- **Bots** join at the first instant, poll at a high fixed rate, retry on every conflict, and in
  FCFS poll the seat map to catch released seats.
- **Hoarders** hold the maximum seats and let the hold expire.

## 5. Multiple-account experiment (separate)

Repeats FairShot only (and FCFS for reference) with bot operators controlling *k* accounts each,
for several values of *k* (for example 1, 5, 20), everything else unchanged and five runs per
point. The expected result is that bot share grows roughly in proportion to the number of
entries bots control. This experiment demonstrates the limitation stated in
[`threat-model.md`](threat-model.md) §1. It is not evidence that FairShot resists bots.

## 6. Known confounders

- **HTTP Basic with BCrypt on every request.** The backend uses `BCryptPasswordEncoder` with
  its default cost, so every authenticated request hashes the password. At benchmark rates this
  can dominate latency and CPU. Both configurations pay it equally, but absolute latency numbers
  would mostly measure hashing. The benchmark profile's treatment of this (lower cost for
  synthetic accounts, or another auth mechanism) is an open question (§7) and must be identical
  across configurations.
- **Single machine.** k6, the application and PostgreSQL may share one host, so they compete
  for CPU. Results are comparisons between configurations on the same host, not capacity claims.
- **Clock.** Benchmarks run against the real UTC clock with shortened TTLs; tests use the
  mutable test clock. TTLs are part of the recorded settings.
- **Synthetic bots** follow scripts; real operators adapt.

## 7. Open questions

| # | Question |
|---|---|
| B1 | How to remove BCrypt cost from benchmark latency without changing the auth path under test. |
| B2 | Client-side delay versus `tc netem` or a proxy for latency buckets. |
| B3 | How to seed 1,000+ synthetic accounts reproducibly without adding them to production migrations. |
| B4 | Where results are stored (proposed: `benchmarks/results/<date>-<commit>/` with raw k6 output, the SQL metric queries and seeds). |
