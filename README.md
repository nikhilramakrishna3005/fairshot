# FairShot — Fair Access Infrastructure for Scarce Reservations

FairShot is an independent engineering project about **who gets a scarce reservation when far
more people want it than there are slots**, and whether that can be decided by something fairer
than raw speed. It builds on **Cinéva**, a full-stack movie ticket booking system with
concurrency-safe seat holds and simulated payments, and uses movie seats as the stand-in for any
scarce, time-limited reservation.

> **Status (2026-12-20):** The admission queue, protected release and exclusive offers are
> implemented (Tasks 05 and 06). A seat that comes back from a protected hold is offered to the
> next eligible customer; it is not claimable directly. Showtimes without a queue stay
> first-come-first-served. FairShot has been measured against FCFS (2026-12-20): see
> [the results](docs/comparison-results.md).
> See [Development status](#development-status).

## Contents

- [The real-world problem](#the-real-world-problem)
- [FairShot's proposed solution](#fairshots-proposed-solution)
- [Existing capabilities inherited from Cinéva](#existing-capabilities-inherited-from-cinéva)
- [Planned MVP capabilities](#planned-mvp-capabilities)
- [Architecture](#architecture)
- [Benchmark methodology](#benchmark-methodology)
- [Development status](#development-status)
- [How this was built](#how-this-was-built)
- [Documentation](#documentation)

## The real-world problem

Many scarce reservations are handed out first come, first served: concert and sports tickets,
limited product drops, campsite permits, and **government appointment slots such as visa
interviews**. Public reporting on visa appointments in several countries has described slots
being captured by automated scripts within moments of release and then resold by intermediaries,
leaving applicants who check manually with few or no options.

The mechanics are the same in every case:

- **Speed wins.** When the first request to lock a slot gets it, lower latency, scripted polling
  and parallel connections beat a person refreshing a page.
- **Released slots go to the fastest poller.** A slot that frees up (a hold expires or is
  cancelled) reappears at an instant nobody is told about, so it is won by whoever checks most
  often.
- **Holding is free.** Slots can be held without intent to pay, denying them to others until the
  hold expires.

## FairShot's proposed solution

FairShot keeps the correctness guarantees of a careful booking system and changes **allocation**:

1. **One protected queue per showtime**, with one entry per eligible identity.
2. **Randomized ranking within an opening window.** Everyone who joins during the window is
   ranked by a random draw after it closes, so joining in the first millisecond is no better than
   joining in the last. Later arrivals queue behind them in arrival order.
3. **Time-limited, unpredictable admissions.** After the draw, customers are admitted in rank
   order, never more at once than 10 or the seats still available. An admission allows one
   one-seat hold and is consumed only when that hold succeeds, in the same database transaction.
4. **Protected release.** Seats that come back from an expired or released hold are not open to
   whoever asks first while eligible customers are still waiting.
5. **Exclusive offers.** Released seats are offered to the next eligible customer for a limited
   time. Accepting creates the hold atomically; an expired offer passes to the next customer.
6. **Measured, not asserted.** FairShot and first-come-first-served are compared on identical
   synthetic workloads, with recorded seeds and repeated runs.

**What FairShot does not do:** it reduces the advantage of being *fast*. It does **not**
eliminate bots or fake identities. Someone who controls many accounts still gets many lottery
tickets; preventing that needs identity verification, which is out of scope. The
[threat model](docs/threat-model.md) states these limits explicitly, and an
[offline analysis of the draw](docs/account-multiplicity-results.md) shows the size of the effect: with 100 accounts among 2,000
other customers, a person is about 81 times as likely to get one of the first 10 places.

The full rules are in [`docs/fairness-model.md`](docs/fairness-model.md).

## Existing capabilities inherited from Cinéva

These exist in the code today and are covered by the inherited test suites.

**Booking core** (`backend/`, Java 21, Spring Boot 3.5, PostgreSQL 16, Flyway V1–V15)
- **Seat holds:** all-or-nothing, ordered `SELECT … FOR UPDATE` locks with a 2 s lock timeout,
  at most 10 seats on an unprotected showtime (one seat when the showtime has an admission
  queue), one active hold per customer per showtime, 8-minute expiry against an injected UTC
  `Clock`. Unprotected showtimes still use lazy expiry. On a protected showtime an expired hold
  is not released back to `AVAILABLE`.
- **No seat sold twice:** `UNIQUE (showtime_id, seat_id)` on booked seats, a partial unique
  index for active holds, and row-shape `CHECK` constraints on seat inventory.
- **Payments:** a simulated provider with its own ledger; idempotency keys, at most 3 attempts per
  hold, `UNKNOWN` outcomes never treated as declines and resolved on demand with a ledger fence,
  late captures after hold expiry voided, and a guard that refuses provider calls inside a
  database transaction.
- **Authorization:** customers see only their own holds, payments and bookings (404 otherwise);
  theater admins are scoped to their assigned theaters (403 otherwise).
- **Transactional outbox:** booking confirmations delivered at least once to an in-app inbox.

**Applications**
- A React customer app: discovery with typo-tolerant search, live seat maps, checkout with a
  countdown and simulated payment outcomes, tickets and a notification inbox.
- A theater-admin dashboard: screens, layouts, scheduling and cancellation.

**Tests:** JUnit 5 unit tests, Spring Boot integration tests against real PostgreSQL through
Testcontainers (including latch-driven concurrency tests), frontend unit tests, and Playwright
end-to-end tests. Current counts are under [Development status](#development-status).

Cinéva's design is documented in [`docs/architecture.md`](docs/architecture.md).

## Planned MVP capabilities

The seven-day MVP is [`docs/fairshot-implementation-plan.md`](docs/fairshot-implementation-plan.md).

| Capability | Priority | Status |
|---|---|---|
| Randomized admission queue (one per showtime, one entry per customer, draw plus arrival order) | Mandatory | Implemented (Task 05) |
| Admission-gated one-seat holds; admission consumed in the hold transaction (unprotected showtimes keep the 10-seat limit) | Mandatory | Implemented (Task 05) |
| Protected release (`RELEASED` seat state) | Mandatory | Implemented (Task 06) |
| Exclusive, expiring offers of released seats, one seat per offer (`OFFERED` seat state) | Mandatory | Implemented (Task 06) |
| Correctness tests for every new rule and lock-order conflict | Mandatory | Admission and offer rules tested. C1–C4 and C6–C9 are verified, C5 is measured |
| Reproducible k6 benchmarks: FCFS versus FairShot | Mandatory | FCFS baseline measured (Task 04). Comparison measured, 40 valid runs (Task 09C) |
| Minimal queue and offer UI | Optional | Not started |
| Anti-hoarding cooldowns | Optional | Not started |
| Redis, microservices, server-sent events, adaptive admission (AIMD), other inventory types, real identity verification, advanced dashboards, AI features | Deferred | Out of scope |

## Architecture

FairShot stays a **modular monolith** on PostgreSQL. Queue and admission state is stored next to
seat inventory so that consuming an admission and creating a hold are one transaction
([ADR 0004](docs/decisions/0004-postgresql-admission-and-k6-workloads.md)).

```mermaid
flowchart LR
    B[Browser / k6 virtual users] -->|HTTP| N[nginx]
    N -->|/api| S
    subgraph S [Spring Boot backend]
        A[admission: queue, draw, admissions]
        K[booking: holds, admission allocator<br/><i>offers not implemented</i>]
        P[payment: attempts, simulated provider]
    end
    S -->|row locks, constraints| DB[(PostgreSQL 16<br/>seats, holds, queue, payments)]
```

- **PostgreSQL is authoritative** for seat ownership and for queue and admission state. Offer
  state is not built yet. No cache or second store holds any of it.
- **One global lock order:** showtime, queue, queue entries, holds, then seats by `seat_id`,
  with bounded lock waits. Known ordering conflicts with existing transactions are listed in
  [`docs/fairness-model.md`](docs/fairness-model.md) §7.3 and are **not yet verified as
  resolved**.
- **Payments are unchanged:** the provider is called outside transactions, an expired hold is
  never converted, and late captures are voided. There is no payment grace period, and scheduled
  payment reconciliation remains deferred.
- **Showtimes without a queue** keep Cinéva's first-come-first-served behavior, which is the
  benchmark baseline. In benchmarks, both policies are driven with one seat per hold so they face
  identical demand.

## Benchmark methodology

The method is in [`docs/benchmark-methodology.md`](docs/benchmark-methodology.md). The FCFS
baseline ([`docs/fcfs-baseline-results.md`](docs/fcfs-baseline-results.md)) and the comparison of both
policies ([`docs/comparison-results.md`](docs/comparison-results.md)) have been measured. In short, for the tested model
(scripted humans, snipers and hoarders, one account each): if customers wait up to ten minutes, FairShot sells every seat and
gives simulated humans and snipers about the same chance (28%, against 19% and 100% under FCFS), but buyers wait minutes
instead of seconds. If they leave after a minute, it sells almost nothing. No seat or payment invariant was violated, but the
runs exposed a liveness defect: nine long waits across seven of ten extended FairShot runs.
The cause is fixed since (Task 09C.3); the results describe the version before that fix.


- FCFS and FairShot run on **identical synthetic workloads** generated with k6: genuine users,
  speed bots and hoarders, assigned to network-latency buckets.
- **Five runs per configuration**, each with a recorded seed, on identical settings, with the
  same one-seat-per-hold limit for both policies.
- **Fairness metrics:** booking success rate by latency bucket, genuine-user success rate, bot
  share of initial and released inventory, hoarded seat-minutes, and false-positive penalties if
  cooldowns are built.
- **Performance:** p95 API latency per endpoint.
- **Correctness, checked after every run:** no double-booking; no duplicate capture for one
  logical payment; every capture matched to a booking or voided; unresolved payment outcomes
  listed explicitly.
- **Primary experiment:** one account per verified person. **A separate offline
  analysis** of the draw shows what many accounts gain ([results](docs/account-multiplicity-results.md)); it has not been
  measured on the running system.

## Development status

| Area | Status |
|---|---|
| Cinéva booking system | Implemented and tested (inherited) |
| FairShot specification (fairness model, threat model, benchmark method, ADR 0004, plan) | Written and merged (Task 02) |
| Environment setup script, isolated benchmark stack, synthetic data, invariant checker | Implemented and tested (Task 03) |
| Admission queue, draw, allocator, admission-gated holds | Implemented (Task 05) |
| Protected release and exclusive offers | Implemented (Task 06). A deadlock found by the benchmarks (C9) is fixed (Task 09C.3, [details](docs/comparison-results.md)) |
| k6 workload simulator, runner and report generator | Implemented (Task 04) |
| FCFS baseline experiments | Measured: 5 runs each of the opening-drop and released-inventory scenarios ([results](docs/fcfs-baseline-results.md)) |
| Harness for comparing FCFS and FairShot | Implemented and smoke-tested (Task 09B) |
| FairShot experiments and comparison | Measured: 40 valid runs, two scenarios under two patience conditions ([results](docs/comparison-results.md)) |
| Account-multiplicity analysis | Complete: offline simulation of the draw, ranks only ([results](docs/account-multiplicity-results.md)) |

**Inherited test results on this repository** (2026-12-14, Linux cloud VM, JDK 21, before any
FairShot code): backend unit tests **66/66 passed**, backend integration tests (Testcontainers
PostgreSQL 16) **186/186 passed**, via `cd backend && ./mvnw -B clean verify`; frontend unit
tests **54/54 passed**, via `cd frontend && npm ci && npm test`; Playwright end-to-end tests
(Chromium) **12/12 passed** against the Docker Compose stack, via `cd frontend && npx playwright test`.

**Task 05 backend suite** (same machine and JDK, 2026-12-14): `cd backend && ./mvnw -B clean verify`
exited 0. Surefire **80 tests, 0 failures**. Failsafe **229 tests, 0 failures**.

**Task 06 backend suite** (same machine and JDK, 2026-12-15): `cd backend && ./mvnw -B clean verify`
exited 0. Surefire **82 tests, 0 failures, 0 errors** (`QueueEntryRulesTest` grew to 8). Failsafe
**246 tests, 0 failures, 0 errors**, including `OfferAllocationIT` (11), `OfferConcurrencyIT` (6)
and `ProtectedHoldIT` (11). Frontend and Playwright were not re-run; this task does not change the UI.

**Task 09C, all suites** (2026-12-20, the benchmark Mac): `./run-tests.sh` exited 0. Backend unit tests **83**,
integration tests **280**, frontend unit tests **119**, Playwright **27**; no failures, none skipped. The Python tests of the
benchmark tools, run separately: **127**, no failures.

**Task 09C.3, all suites** (2026-12-20, the benchmark Mac): `./run-tests.sh` exited 0. Backend unit tests **83**,
integration tests **295** (15 new in `AllocatorLockOrderIT`), frontend unit tests **119**, Playwright **27**; no failures,
none skipped. Playwright also passed 27/27 with every seeded showtime cancelled, so it no longer depends on the date or time of day.

### Running the inherited system locally

**Prerequisites:** Docker with the Compose v2 plugin. Running tests on the host also needs
JDK 21+ and Node 22.18+. On a fresh Ubuntu VM (for example a Cursor Cloud Agent),
`scripts/setup-dev-env.sh` installs and verifies everything, including k6 and Playwright Chromium
([`docs/benchmark-environment.md`](docs/benchmark-environment.md)). On macOS, start Docker Desktop
and run `scripts/setup-macos.sh`, which checks the system tools and installs the project's
dependencies without `sudo`.

```bash
cp .env.example .env && docker compose up --build -d --wait
```

Then open <http://localhost:3000>. This main stack is for demos and manual use; automated tests
never run against it. Its Compose project is `fairshot`; `docker compose down -v` resets that
project's database, deleting all its bookings. If you ran FairShot before the project was renamed
from `movie-booking`, your old data is still in the old volume: see
[`docs/compose-projects.md`](docs/compose-projects.md) before removing anything.
Application defaults keep FairShot admission TTL at 120s and offer TTL at 60s.

Playwright runs against a separate, isolated stack (Compose project `fairshot-e2e`, database
`fairshot_e2e`, its own volume, frontend on <http://localhost:3200>, PostgreSQL on 5434) with
the short-TTL override `docker-compose.e2e.yml` (admission 25s, offer 20s):

```bash
scripts/e2e-stack.sh up       # or: reset (fresh volume), down
cd frontend && npx playwright test --forbid-only
```

`./run-tests.sh` runs every suite and targets that stack by default (`E2E_BASE_URL` overrides
it). Visa specs schedule and protect their own appointment slots through the admin API as
`e2e.visa-admin`, an account that Playwright's global setup creates only in the `fairshot_e2e`
database (`scripts/sql/visa-test-admin.sql` refuses any other database). Specs never use
seeded slots, so reruns on the same database keep working. A repeatable visa walkthrough is in
[`docs/visa-demo.md`](docs/visa-demo.md).

> **Demo accounts are fictional, intentionally public and for local use only.** They are seeded
> by Flyway with BCrypt hashes and are never real credentials. Authentication is HTTP Basic over
> plain HTTP on `127.0.0.1`; any real deployment would need HTTPS and real identity management.

| Username | Password | Role |
|---|---|---|
| `alice` | `alice-demo-pass` | Customer |
| `bob` | `bob-demo-pass` | Customer |
| `e2e.alice` | `e2e-alice-demo-pass` | Customer (used by Playwright) |
| `e2e.bob` | `e2e-bob-demo-pass` | Customer (used by Playwright) |
| `admin.dallas` | `dallas-admin-demo` | Theater admin, Starlight Cinemas Downtown |
| `admin.houston` | `houston-admin-demo` | Theater admin, Bayou Picture House |

Seeded cities, theaters and showtimes are described in [`docs/sample-data.md`](docs/sample-data.md).
If the stack starts but API calls through port 3000 hang inside a cloud VM, a host firewall
`FORWARD` policy of `DROP` may be blocking traffic between containers
(`sudo iptables-legacy -P FORWARD ACCEPT` fixed this in the VM used for Cinéva).

The Java package is still `com.moviebooking`, and some files keep Cinéva naming; renaming is not
part of the MVP.

## How this was built

**Origin.** Cinéva was built as the take-home engineering assessment for the Copart SDET
Internship.
FairShot started on 2026-12-14 as a separate repository that preserves Cinéva's complete Git
history; the original Cinéva repository is unchanged.

**AI-assisted development.** Both projects are **human-directed and AI-assisted**. The repository
owner defines each task and its acceptance criteria, makes the design decisions (including every
approved decision in the fairness model), reviews every pull request and is the only person who
merges to `main`. Cursor AI coding agents draft most of the code, tests and documentation under
that direction, work only on feature branches, and report the exact commands and results of what
they ran, labeling anything not run.

For Cinéva, the record of human review findings, AI mistakes and how each was caught is kept in
[`docs/ai-workflow.md`](docs/ai-workflow.md). The FairShot specification in this repository was
drafted by an AI agent from the owner's approved decisions and is pending the owner's review. The
working rules for agents are in [`AGENTS.md`](AGENTS.md).

## Documentation

| Document | Contents |
|---|---|
| [`docs/fairness-model.md`](docs/fairness-model.md) | Approved decisions, queue and seat states, global lock order, unresolved lock-order conflicts |
| [`docs/threat-model.md`](docs/threat-model.md) | Assets, actors, threats, and what FairShot does not protect against |
| [`docs/benchmark-methodology.md`](docs/benchmark-methodology.md) | Metrics, controls, workloads and the multiple-account experiment |
| [`docs/comparison-experiment.md`](docs/comparison-experiment.md) | FCFS and FairShot comparison: conditions, fixed settings, metrics, checks, commands, limitations |
| [`docs/research-summary.md`](docs/research-summary.md) | **Start here for the results:** questions, method, findings and limitations in one document |
| [`docs/comparison-results.md`](docs/comparison-results.md) | Measured comparison of FCFS and FairShot: findings, trade-offs, contention, limitations |
| [`docs/account-multiplicity-results.md`](docs/account-multiplicity-results.md) | What one person gains in the draw by using many accounts (offline analysis) |
| [`docs/benchmark-environment.md`](docs/benchmark-environment.md) | Environment setup, isolated benchmark stack, synthetic data, invariant checker, experiment runner |
| [`docs/compose-projects.md`](docs/compose-projects.md) | Docker Compose projects, their ports and volumes, and how to handle data from the old project name |
| [`docs/fcfs-baseline-results.md`](docs/fcfs-baseline-results.md) | Measured FCFS baseline results and their limitations |
| [`docs/fairshot-implementation-plan.md`](docs/fairshot-implementation-plan.md) | Seven-day plan, acceptance criteria, dependencies and scope cuts |
| [`docs/decisions/`](docs/decisions/) | ADRs 0001–0003 (Redis, Kafka, Solr deferred) and 0004 (PostgreSQL admission, k6) |
| [`docs/architecture.md`](docs/architecture.md) | The implemented Cinéva system: locking, payment states, time, auth, outbox |
| [`docs/data-model.md`](docs/data-model.md), [`docs/api.md`](docs/api.md) | Current schema and REST reference |
| [`docs/test-strategy.md`](docs/test-strategy.md) | What each inherited suite proves and its recorded results |
| [`docs/ai-workflow.md`](docs/ai-workflow.md) | How AI assistance was directed and reviewed |
| [`docs/product-scope.md`](docs/product-scope.md), [`docs/requirements-checklist.md`](docs/requirements-checklist.md), [`docs/deferred-scope.md`](docs/deferred-scope.md), [`docs/implementation-plan.md`](docs/implementation-plan.md) | Cinéva's original assessment scope and plan (historical) |
