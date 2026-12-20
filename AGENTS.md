# AGENTS.md

Instructions for any AI coding agent (and any human) contributing to this repository.
Read this file in full before making changes.

## 1. Project goals

**FairShot — Fair Access Infrastructure for Scarce Reservations** is an independent engineering
project. It extends **Cinéva**, a movie ticket booking system originally built as a take-home
engineering assessment, with fair allocation of scarce inventory: a protected admission queue,
randomized ranking, admission-gated holds and exclusive reallocation of released seats.

It is a **showcase engineering project, not a production deployment**. In priority order:

1. **Correctness:** no seat is ever sold twice; an expired hold is never converted into a
   booking; an admission or offer is consumed only together with the hold it creates; released
   seats never reach a direct hold request while eligible customers are waiting.
2. **Fairness, measured:** claims about fairness are backed by reproducible benchmarks with
   recorded seeds, never by assertion.
3. **Testability:** behavior is proven by automated tests, especially concurrency tests.
4. **Explicit tradeoffs and limits:** every simplification and every limitation (including what
   FairShot does *not* protect against) is written down.
5. **Clear ownership:** module boundaries are respected; each change has an obvious owner and
   reviewer.

The MVP is planned as **seven days of work** ([`docs/fairshot-implementation-plan.md`](docs/fairshot-implementation-plan.md)).
Scope is cut before quality is cut.

Key documents:

| Document | Purpose |
|---|---|
| `docs/fairness-model.md` | Approved fairness decisions, seat and queue states, global lock order, open conflicts |
| `docs/threat-model.md` | What FairShot protects against and what it does not |
| `docs/benchmark-methodology.md` | Fairness, performance and correctness metrics; how FCFS and FairShot are compared |
| `docs/benchmark-environment.md` | Environment setup script, isolated benchmark stack, synthetic data, invariant checker, experiment runner |
| `docs/fcfs-baseline-results.md` | Measured FCFS baseline results and limitations |
| `docs/research-summary.md` | Consolidated research summary of the measured results; its tables are generated |
| `docs/comparison-results.md` | Measured comparison of FCFS and FairShot, trade-offs and limitations |
| `docs/account-multiplicity-results.md` | Offline analysis: what many accounts gain in the draw |
| `docs/fairshot-implementation-plan.md` | Seven-day plan, acceptance criteria, dependencies, scope cuts |
| `docs/decisions/` | Architecture Decision Records (ADRs 0001–0004) |
| `docs/architecture.md`, `docs/data-model.md`, `docs/api.md`, `docs/test-strategy.md` | The implemented Cinéva system FairShot builds on |
| `docs/development-log.md` | Status by task and recorded test runs, moved from the README |
| `docs/ai-workflow.md` | How AI assistance was used and reviewed |

`docs/product-scope.md`, `docs/implementation-plan.md`, `docs/requirements-checklist.md` and
`docs/deferred-scope.md` describe Cinéva's original assessment and are kept as a historical
record. Where they conflict with this file or the FairShot documents, this file wins.

## 2. Technology constraints

Use only the following unless an ADR in `docs/decisions/` approves otherwise:

| Area | Technology |
|---|---|
| Backend | Java 21, Spring Boot, REST (JSON) |
| Database | PostgreSQL: authoritative for seat ownership **and** for queue, admission and offer state (ADR 0004) |
| Schema migrations | Flyway (no `ddl-auto` schema generation) |
| Frontend | React with TypeScript |
| Local runtime | Docker Compose (the whole system runs locally with no cloud dependencies) |
| Backend tests | JUnit 5, Spring Boot integration tests, Testcontainers (real PostgreSQL) |
| UI end-to-end tests | Playwright |
| Workload simulation | k6 scripts in the repository, run outside the application (ADR 0004) |
| Payments | Simulated in-process provider (success, decline, timeout); no real payment provider |
| Auth | Spring Security, HTTP Basic, seeded local accounts (no real identity verification) |
| Time | Injectable `java.time.Clock` (UTC) for all expiry logic |
| Randomness | Injectable random generator: `SecureRandom` in production; seeded only in test and benchmark profiles |

Redis, Kafka and Apache Solr remain **deferred** (ADRs 0001–0003). Microservices, SSE, adaptive
admission (AIMD), other inventory types, real identity verification, advanced dashboards and AI
features are **out of scope for the MVP**. Do not add them, or any other infrastructure, without
a new or updated ADR accepted by the human owner.

## 3. Module boundaries

The backend is a **modular monolith**: one deployable Spring Boot application, split into plain
Java packages with clear ownership. Keep it small and explainable.

| Package | Owns | May call |
|---|---|---|
| `catalog` | Movies, languages, genres; the showtime search query | — |
| `theater` | Cities, theaters, screens, seats, showtimes; creates `show_seat` rows for new showtimes | `catalog` |
| `admission` | Admission queues, queue entries, ranks, the draw, admission IDs, and the entry state of an offer | `theater` |
| `booking` | Seat inventory per showtime (including `RELEASED` and `OFFERED`), holds, offers' seat state, the allocator, bookings, outbox events | `theater`, `payment`, `admission` |
| `payment` | Payment attempts, `SimulatedPaymentProvider` and its ledger | — |
| `admin` | Theater-admin REST endpoints | `theater`, `security` |
| `security` | Spring Security config, seeded users, theater-admin assignments | — |

The `admission` package is approved (`docs/fairness-model.md` §5.5). **No circular
dependencies:** `booking` may call `admission`; `admission` never calls `booking`. Anything that
changes seat state (allocator, hold creation, offer acceptance, cancellation) lives in `booking`,
and `admission` methods that lock or change entries join the caller's transaction.

Rules:

- Structure is `controller → service → repository`. Do **not** add speculative interfaces,
  ports/adapters, mappers-for-mappers, or extra layers. Introduce an interface only when there
  are two real implementations.
- Other packages call a package's **concrete service classes**, not its repositories.
- A package writes only its own tables. Documented exceptions are the read-only search query in
  `catalog` and the payment-attempt update inside the booking confirmation transaction
  (`docs/architecture.md` §3).
- Only `booking` changes seat ownership state, including `RELEASED` and `OFFERED`.
- `SimulatedPaymentProvider` is never called inside a database transaction. It enforces this
  with a guard.
- Showtimes without a queue keep Cinéva's first-come-first-served behavior unchanged; it is the
  benchmark baseline.
- Boundaries are enforced by convention and review.

## 4. Coding standards

- Follow standard Java conventions; prefer constructor injection, immutable DTOs (records), and
  small, focused classes.
- Keep controllers thin: validation and mapping only; business rules live in services.
- Transactions are declared at the service layer and kept short. No network calls, sleeps, or
  payment calls inside a transaction.
- Every schema change is a new Flyway migration. Never edit a migration that has been committed.
- Use database constraints (unique, foreign key, check) as a backstop for invariants, not only
  application code.
- **Time:** use the injected `java.time.Clock` bean (UTC) for every expiry calculation and check.
  Pass the current instant into SQL as a parameter. Do **not** use `NOW()`, `CURRENT_TIMESTAMP`,
  or time-based column defaults in business logic. Do not call `Instant.now()` /
  `LocalDateTime.now()` without the clock.
- **Randomness:** use the injected random generator for ranks and admission IDs. Never use SQL
  `random()`, `Math.random()` or an unseeded `new Random()` in business logic. A seeded generator
  must never be enabled outside test and benchmark profiles.
- **Locking:** follow the global lock order in `docs/fairness-model.md` §7: `showtime`, then
  `admission_queue`, then `queue_entry` rows by id, then `seat_hold` rows by id, then `show_seat`
  rows by `seat_id`. A transaction that locks more than one queue entry must hold the queue row
  first. Use a bounded `lock_timeout`. Do not mark a lock-order conflict as resolved without a
  concurrency test that proves it.
- **Invariants:** an expired hold is never converted into a booking; admissions and offers are
  consumed only in the transaction that creates the hold; an entry never uses both an admission
  and an offer; on a protected showtime an admission claims only a seat whose stored status is
  `AVAILABLE` (never an expired `HELD`, `RELEASED` or `OFFERED` seat); `RELEASED` and `OFFERED`
  seats are never publicly available.
- **Approved MVP parameters** (`docs/fairness-model.md` §2.2–§2.3). Values are configuration,
  not constants: outstanding admissions limited to `min(10, AVAILABLE seats)` counting those
  already outstanding, admission TTL 120 s, offer TTL 60 s, allocator interval 1 s. Rules are
  fixed: one seat per offer, one seat per hold on protected showtimes (unprotected showtimes keep
  Cinéva's 10), no rejoining after forfeiture in the same drop, first admissions only after the
  draw.
- No dead code, commented-out code, or speculative abstractions "for later".
- Comments explain non-obvious constraints and tradeoffs, not what the next line does.
- Frontend: functional React components; keep API access in one client module; add stable
  `data-testid` attributes for elements used by Playwright tests.

## 5. Test expectations

- **Existing tests must remain green.** Every change runs the inherited Cinéva suites; a change
  that breaks one is not finished.
- **New behavior requires automated tests.** No feature, rule or bug fix is merged without a test
  that fails without it.
- **Unit tests (JUnit 5)** for pure rules: hold validity, ranking and the draw, admission and
  offer expiry, state transitions.
- **Integration tests (Spring Boot + Testcontainers PostgreSQL)** for anything that touches the
  database, transactions or locking. Do not use H2 or another substitute for PostgreSQL.
- **Concurrency tests** are mandatory for seat holds, admission consumption, offer acceptance,
  protected release, the allocator and booking confirmation: many threads competing must produce
  exactly one winner per seat, per admission and per offer, with no deadlock.
- **Payments:** success, decline and timeout; idempotent replay (provider charge count stays 1);
  unknown outcomes never treated as declined; late capture after hold expiry voided, including
  after the seats were reallocated to another customer.
- **Authorization:** 401 without credentials; customers see only their own holds, payments,
  bookings, queue entries, admissions and offers (404 otherwise); theater-scoped admin access
  (403).
- **Benchmarks** follow `docs/benchmark-methodology.md`: identical workloads, five runs per
  configuration, recorded seeds and settings, correctness checks after every run
  (`benchmarks/check-invariants.sh`; a run with a violation is a failed run).
- **Benchmark isolation:** benchmark scripts run only against the `fairshot-bench` Compose
  project and databases named `*_bench`; never weaken or bypass their guards
  (`docs/benchmark-environment.md` §2.1). Application code and migrations never reference the
  benchmark-only `bench` schema, where workload labels live (`BenchmarkIsolationTest`).
- Tests must be deterministic. Control time with a mutable test `Clock`, randomness with a seeded
  generator, and start concurrent threads with latches. Do not use wall-clock sleeps.
- A failing test is never deleted or disabled to make a build pass without a human's explicit
  approval and a written reason.

## 6. Working rules for agents

### Task size and reporting

- **One task at a time.** One task = one logical change that a human can review in a single
  sitting. If a task grows, stop and propose a split.
- Do not work beyond the task you were given. Do not start the next task or plan day without
  human approval.
- At the end of every task, report:
  1. **Every file created, modified, or deleted**, with a one-line explanation of why.
  2. **Tests actually executed:** the exact commands and their actual results (pass/fail counts).
     If no tests were run, say "No tests were run" explicitly.
  3. Assumptions made and open questions.
  4. Any Git commits, branches, pushes and pull requests.

### Honesty

- **Never claim that unverified code works.** "Implemented" is not "verified". Use precise
  language: "written, not run", "compiles", "tests pass (N/N)", "manually verified in browser".
- Never invent test results, review findings, benchmark results or implementation outcomes.
- Never describe proposed features as implemented. Documentation must label status explicitly.
- Never present FairShot as eliminating bots or fake identities; it reduces speed-based advantage
  only (`docs/threat-model.md`).

### Git

- **Never push to `main`. Never merge into `main`.** All work happens on feature branches and is
  merged only by a human after review.
- **No destructive Git operations:** never squash, rebase, amend, force-push, reset shared
  branches or delete branches you did not create. Review changes are added as new commits on the
  same feature branch. Commit history must remain an honest record of the work.
- Do not create unnecessary commits (for example "fix typo" chains for your own unpushed work).
  One commit per logical change.
- Write descriptive commit messages explaining what changed and why.
- This repository is independent of the original Cinéva repository. Never push to Cinéva.

### Secrets and configuration

- **Keep secrets out of the repository.** No real credentials, tokens or keys in code, config,
  tests, fixtures, benchmark scripts or docs.
- Local-only development credentials (for example the Docker Compose PostgreSQL password) are
  supplied through environment variables with a committed `.env.example` containing placeholder
  values only.
- `.env` and other local secret files must be git-ignored.
- **Demo and synthetic users** (seeded with BCrypt hashes, HTTP Basic) are deliberately public,
  local-only accounts. They must be labeled as such and must never be real credentials. HTTP
  Basic requires HTTPS in any real deployment; the local stack is HTTP only.
- **Benchmark users** are created only by the benchmark-only seed script (`benchmarks/seed.sh`,
  never by a Flyway migration), use the reserved username prefix `bench.`, and are stored with
  BCrypt cost-4 hashes. **Never
  weaken normal authentication:** do not lower the application encoder's cost, rehash demo or
  Playwright users, or add a profile or flag that does.
- The React app must not contain credentials, and must not store credentials, tokens or
  admission IDs in `localStorage`, `sessionStorage`, cookies or IndexedDB. Keep them in memory
  only.
