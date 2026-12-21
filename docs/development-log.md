# Development log

- **Status:** Historical record. This text stood in the README until Task 10B (2026-12-20) and is kept here word for word, apart from adjusted
  links and the corrections marked in the text. Results belong to the version and machine named with them.
- **Current overview:** [`README.md`](../README.md). **Results:** [`research-summary.md`](research-summary.md).

## 1. Capabilities inherited from Cinéva

These exist in the code today and are covered by the inherited test suites.

**Booking core** (`backend/`, Java 21, Spring Boot 3.5, PostgreSQL 16, Flyway V1–V17; the README said V1–V15 until Task 10B)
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
end-to-end tests. Current counts are under [Development status](#3-status-by-task).

Cinéva's design is documented in [`docs/architecture.md`](architecture.md).

## 2. MVP capabilities

The plan is [`fairshot-implementation-plan.md`](fairshot-implementation-plan.md).

| Capability | Priority | Status |
|---|---|---|
| Randomized admission queue (one per showtime, one entry per customer, draw plus arrival order) | Mandatory | Implemented (Task 05) |
| Admission-gated one-seat holds; admission consumed in the hold transaction (unprotected showtimes keep the 10-seat limit) | Mandatory | Implemented (Task 05) |
| Protected release (`RELEASED` seat state) | Mandatory | Implemented (Task 06) |
| Exclusive, expiring offers of released seats, one seat per offer (`OFFERED` seat state) | Mandatory | Implemented (Task 06) |
| Correctness tests for every new rule and lock-order conflict | Mandatory | Admission and offer rules tested. C1–C4 and C6–C9 are verified, C5 is measured |
| Reproducible k6 benchmarks: FCFS versus FairShot | Mandatory | FCFS baseline measured (Task 04). Comparison measured, 40 valid runs (Task 09C) |
| Minimal queue and offer UI | Optional | Implemented (Task 07); visa appointment pages (Task 08). The README said "Not started" until Task 10B |
| Anti-hoarding cooldowns | Optional | Not started |
| Redis, microservices, server-sent events, adaptive admission (AIMD), other inventory types, real identity verification, advanced dashboards, AI features | Deferred | Out of scope |

## 3. Status by task

| Area | Status |
|---|---|
| Cinéva booking system | Implemented and tested (inherited) |
| FairShot specification (fairness model, threat model, benchmark method, ADR 0004, plan) | Written and merged (Task 02) |
| Environment setup script, isolated benchmark stack, synthetic data, invariant checker | Implemented and tested (Task 03) |
| Admission queue, draw, allocator, admission-gated holds | Implemented (Task 05) |
| Protected release and exclusive offers | Implemented (Task 06). A deadlock found by the benchmarks (C9) is fixed (Task 09C.3, [details](comparison-results.md)) |
| k6 workload simulator, runner and report generator | Implemented (Task 04) |
| FCFS baseline experiments | Measured: 5 runs each of the opening-drop and released-inventory scenarios ([results](fcfs-baseline-results.md)) |
| Harness for comparing FCFS and FairShot | Implemented and smoke-tested (Task 09B) |
| FairShot experiments and comparison | Measured: 40 valid runs, two scenarios under two patience conditions ([results](comparison-results.md)) |
| Account-multiplicity analysis | Complete: offline simulation of the draw, ranks only ([results](account-multiplicity-results.md)) |

## 4. Recorded test runs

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

**Task 10C.1, frontend suites** (2026-12-20, the benchmark Mac): `cd frontend && npm test` **126/126** passed (7 new in
`consumed.test.ts`); `npx playwright test` against the E2E stack **28/28** passed (1 new). The new Playwright test failed
against the unfixed frontend. Backend suites were not re-run; this task does not change backend code.

**Final audit, Python tests** (2026-12-20, the benchmark Mac): `../.venv/bin/python -m unittest` in `benchmarks/workload` (16),
`report` (64), `tests` (39), `analysis` (23) and `schedule` (8): **150/150** passed.

**Task 11, frontend and Python suites** (2026-12-20, the benchmark Mac): `cd frontend && npm test` **128/128** (2 new in
`navigation.test.ts`); `npx playwright test` against the E2E stack **28/28**; Python **153/153** (3 new in
`test_headline_chart.py`). Backend suites were not re-run; this task does not change backend code.

## 5. Origin and use of AI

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
[`docs/ai-workflow.md`](ai-workflow.md). The FairShot specification in this repository was
drafted by an AI agent from the owner's approved decisions. The owner merged it with PR #1 on 2026-12-14; the README called it
"pending the owner's review" until Task 10B. The
working rules for agents are in [`AGENTS.md`](../AGENTS.md).

Since then, part of the work has been done with Claude Code under the same rules. Its commits name it as co-author.
Pull requests #13 to #16 were merged by the agent on the owner's explicit instruction after review.

## 6. Environment notes

- If the stack starts but API calls through port 3000 hang inside a cloud VM, a host firewall
  `FORWARD` policy of `DROP` may be blocking traffic between containers
  (`sudo iptables-legacy -P FORWARD ACCEPT` fixed this in the VM used for Cinéva).
- The Java package is still `com.moviebooking`, and some files keep Cinéva naming; renaming is not
  part of the MVP.
