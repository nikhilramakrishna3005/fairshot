# Test Strategy

> **Status: IMPLEMENTED.** The [latest recorded runs](#latest-recorded-runs) below give the current
> counts. The rest of this document is a **historical record of Cinéva's suites**: its counts are
> from the Task 15 run on 2026-11-03 (see [Task 15 UI defect fixes](#task-15-ui-defect-fixes-2026-11-03)),
> before FairShot added its tests, and earlier Task 14, Task 13, Task 12, Task 11, Task 10 and
> Task 09 final-audit runs are kept below it. Every FairShot run is in
> [`development-log.md`](development-log.md#4-recorded-test-runs).

## Latest recorded runs

Each suite's most recent run, all on 2026-12-20 on the benchmark Mac, with no failures and none
skipped. Backend code has not changed since Task 09C.3, and frontend code not since Task 10C.1.

| Suite | Passed | Run | Command |
|---|---|---|---|
| Backend unit (Surefire) | 83 | Task 09C.3 | `./run-tests.sh` |
| Backend integration (Failsafe, Testcontainers PostgreSQL 16) | 295 | Task 09C.3 | `./run-tests.sh` |
| Frontend unit (Node test runner) | 126 | Task 10C.1 | `cd frontend && npm test` |
| Playwright (Chromium, `fairshot-e2e` stack) | 28 | Task 10C.1 | `cd frontend && npx playwright test` |
| Benchmark tools (Python): `workload` 16, `report` 64, `tests` 39, `analysis` 23, `schedule` 8 | 150 | Final audit | `../.venv/bin/python -m unittest` in each folder |

## Test levels (Cinéva, 2026-11-03)

| Level | Tool | Location | Count | Command |
|---|---|---|---|---|
| Backend unit | JUnit 5 (Surefire) | `backend/src/test/java/**/*Test.java` | 66 | `cd backend && ./mvnw -B clean verify` |
| Backend integration and concurrency | JUnit 5, Spring Boot, Testcontainers PostgreSQL 16 (Failsafe) | `backend/src/test/java/**/*IT.java` | 186 | (same command) |
| Frontend unit | Node built-in test runner | `frontend/src/**/*.test.ts` | 54 | `cd frontend && npm test` |
| End-to-end | Playwright, Chromium | `frontend/e2e/*.spec.ts` | 12 | `cd frontend && npm run test:e2e` (needs the Compose stack running) |

These counts are executed test cases, including parameterized and repeated cases, as reported
by Surefire, Failsafe, Node and Playwright.

`./run-tests.sh` at the repository root runs all four levels in order against the running Compose
stack. It stops at the first failure and also fails if any suite reports a skipped test. Maven runs
with `-DskipTests=false -Dmaven.test.skip=false`, and Playwright runs with `--forbid-only`, so
neither environment settings nor a stray `.only` can narrow the run.

## Principles

- **Real PostgreSQL only.** Integration tests run against the `postgres:16-alpine` image through
  Testcontainers (`TestcontainersConfiguration`), the same version as Docker Compose. H2 or
  another substitute is not used. Locking, partial unique indexes, exclusion constraints,
  `lock_timeout` and `pg_trgm` behave as in production.
- **Database state, not only HTTP status.** Tests assert rows in `show_seat`, `seat_hold`,
  `payment_attempt`, `booking`, `booking_seat`, `outbox_event`, `notification_inbox`, and the simulated provider's
  ledger.
- **Deterministic time.** A `MutableClock` replaces the `Clock` bean (`TestClockConfiguration`).
  Tests expire holds by advancing the clock, never by sleeping.
- **Deterministic concurrency.** Threads are released together with a `CountDownLatch`, and
  blocking points are ordered with latches or held row locks. Assertions check outcomes, such as
  exactly one winner, and not timing. The only timing bound tested is `lock_timeout`.
- **Nothing hidden.** No test is disabled or skipped (0 skipped in every suite). Playwright
  retries are 0.

## Backend unit tests (Cinéva, 66)

| Class | Proves |
|---|---|
| `ApplicationContextWithoutDatabaseTest` (28) | The security filter chain without a database: 401 with or without a Basic challenge, wrong password or unknown user, role checks (customer vs admin), anonymous browsing paths including `/api/languages`, non-API paths denied, no CORS headers granted, error format for unknown paths, UTC clock bean. `TheaterRepository` is mocked so the context loads without a DataSource. |
| `HoldRulesTest` (4) | Hold and seat expiry at the exact expiry instant; only active holds can be released or expired. `effectiveStatusAt` reports EXPIRED without writing the stored status. |
| `PaymentAttemptRulesTest` (4) | The attempt state machine: `PENDING` reaches every outcome; `UNKNOWN` stays in flight; terminal states never change. |
| `ShowtimeSearchTest` (5) | Search defaults, page-size cap, invalid paging rejected with the parameter name, text trimming. |
| `ShowtimeSchedulingRulesTest` (10) | Local start time converted with the right offset (including DST); field validation for new showtimes. |
| `AccessPolicyTest` (7) | Ownership (another customer's resource looks nonexistent) and theater-scoped admin rules. |
| `ClockConfigTest` (1) | The application clock is UTC. |
| `BookingPageRequestTest` (5) | Booking-history paging: defaults to page 0 of 10; an oversized size is capped at 50, not rejected; page 0–1000 and size 1 are accepted; a negative or too-deep page and a size below 1 are rejected with the parameter name. |
| `OutboxBackoffTest` (2) | First retry waits the initial delay; later attempts double until the cap. |

## Backend integration tests on Testcontainers (Cinéva, 186)

| Class | Proves | Acceptance criteria |
|---|---|---|
| `DatabaseSchemaIT` (35) | All migrations apply in order (V1–V13). The booking-history index is `(customer_id, created_at DESC, id DESC)` and the redundant old index is gone. The outbox due index and inbox history index exist. Duplicate inbox `event_id` is rejected. `claim_token` exists on `outbox_event`. Every constraint in `docs/data-model.md` rejects the invalid row it guards, e.g. a seat booked twice, two active holds, two in-flight attempts, a reasonless decline, overlapping showtimes, and a booking for another customer's hold. Sample data shape and window. | AC-B8, AC-H8 backstop, AC-U4 backstop |
| `HoldApiIT` (26) | Hold creation, validation (empty, over 10, duplicate, unknown or other-screen seats), all-or-nothing conflicts, lazy expiry exactly at `expires_at`, one active hold per showtime with expired-hold replacement, release (idempotent, owner-only, 404 for others), closed showtimes. `GET /holds/{id}`: owner sees current state without extending expiry; lazy EXPIRED is reported without writing; released and converted statuses; another customer gets 404. | AC-H1, H2, H6–H10 |
| `ShowtimeCancellationIT` (10) | Assigned-admin cancel; 401/403/404; Houston cannot cancel Dallas; empty show cancelled without deleting inventory; idempotent re-cancel; expired holds are swept; live holds, bookings and in-flight payments 409 with rows unchanged and no void; concurrent cancels leave one CANCELLED row; a hold racing cancel yields either a scheduled show with a hold or a cancelled show with none; a payment racing cancel never cancels a sold show and never voids a capture. | Product scope §3.7, architecture §5.1 |
| `HoldConcurrencyIT` (5) | Many customers racing for one seat leave exactly one holder. Overlapping multi-seat requests never deadlock or partially succeed. The same customer racing two holds gets one. The lock wait is bounded and reported as `SEATS_BUSY` with nothing held. | AC-H3, H4, H5 |
| `PaymentApiIT` (17) | Success books exactly once and writes one outbox event. Decline books nothing and a retry needs a new key. Timeout is `UNKNOWN` until a poll resolves it. Late capture after hold expiry is voided, even with the seats still free. Key replay charges once. Key reuse for another hold is rejected. Others' holds, payments and bookings give 404. No release or new attempt while in flight. The provider is only called outside a transaction. A failed confirmation rolls back fully. Minimum remaining time, converted holds and the attempt limit are enforced. | AC-B1–B7, B9, AC-H10 |
| `PaymentConcurrencyIT` (4) | Concurrent requests with the same key, or with different keys, give one charge and one booking. Concurrent polls of an `UNKNOWN` payment confirm it once and never void a confirmed booking. A release racing a payment never leaves a released hold booked. | AC-B4, B7 |
| `SimulatedProviderFenceIT` (4) | The ledger fence used for stale `PENDING` resolution: a charge queued behind a fence is refused, and a fence behind a capture reports the capture. | AC-B6, architecture §6.7 |
| `DiscoveryApiIT` (25) | City and local-date filtering, combined filters, typo tolerance, pagination without gaps, page cap, local date vs UTC date, DST, default "today" per city, started or cancelled shows not listed, showtime detail, anonymous browsing allowed but holds, payments and bookings protected. | AC-S1–S5, AC-U1 |
| `AdminShowtimeApiIT` (11) | An assigned admin creates a showtime with full seat inventory, which is then searchable and holdable. Other theaters give 403. Overlaps give 409, back-to-back is allowed. Concurrent overlapping creates produce exactly one showtime. The screen lock wait is bounded (`SCREEN_BUSY`). Invalid requests list the fields. | AC-U2, U4 |
| `AdminTheaterApiIT` (16) | An admin sees only assigned theaters. 401/403 for missing credentials or the customer role. Dallas cannot read or change Houston. Unknown screens are 404; unassigned theater ids are 403. The schedule lists local-day showtimes with prices and booked/held counts (held drop after expiry); started and cancelled shows are included; the local day follows DST. Invalid dates are 400. A new screen can be scheduled, after which its layout is locked. A layout can be replaced only before the first showtime. Invalid screens list the offending fields; duplicate names are 409 `SCREEN_NAME_TAKEN`. Concurrent same-name screens produce exactly one. Concurrent non-overlapping showtimes on one screen all succeed. A layout change racing the first showtime never leaves inventory out of step with the seats. Languages are public and sorted by name. | Product scope §3.7, AC-U2, U4 |
| `SecurityIT` (12) | 401 for missing or wrong credentials. Customers are forbidden from admin endpoints. An authenticated unknown path gives 404, not 401. An admin principal carries only its seeded assignment. A customer can't reach another customer's resource. Demo and Playwright accounts (`alice`, `bob`, `e2e.alice`, `e2e.bob`, both admins) authenticate with their documented role. | AC-U1, U3 |
| `BookingHistoryApiIT` (9) | `GET /api/bookings`: 401 without or with wrong credentials, 403 for a theater admin, an empty page for a customer with no bookings. A booking is listed with its reference, movie, theater, screen, city, local date and time in the theater's zone, seats and total. Alice never sees Bob's bookings, even with `?customerId=` in the query, and Bob still gets 404 for Alice's `GET /api/bookings/{id}`. Newest first across pages, with no gaps or repeats and an empty page past the end. Bookings made at the same clock instant are ordered by id, so pages stay stable. Declined and unpaid holds are not listed. `page` and `size` are bounded (400 with the parameter name; size capped at 50). Bookings are made through the real hold and payment endpoints, with the `MutableClock` setting their times. | Product scope §3.6, AC-U1 |
| `OutboxDeliveryIT` (10) | A confirmed booking writes an unpublished event; dispatch creates one inbox row and sets `published_at`. Re-dispatch does not duplicate. Crash after inbox write recovers without a second row. An interrupted claim is skipped until the lease expires, then delivers. A simulated consumer failure records `last_error` and retries after backoff. Two concurrent workers deliver six events once each. Two concurrent inbox inserts for one event commit one row (`ON CONFLICT`). After B reclaims, A's late ack and failure leave B's token in place and B can finish delivery. Decline creates neither event nor inbox. `GET /notifications` is 401/403 and Bob's list is empty while Alice sees her row. | architecture §9 |
| `ApplicationIT` (2) | The application connects to PostgreSQL and health is `UP` with the database. | — |

## Frontend unit tests (Cinéva, 54)

| File | Proves |
|---|---|
| `src/api/client.test.ts` (16) | Credentials sent as Basic auth from memory, with `X-Requested-With`. Typed errors. A payment is retried after a network failure with the **same** key. Hold creation is never retried. A decline is never retried. The booking history is requested with `page` and `size` and no customer parameter, and a rejected request is a typed 401. `GET /holds/{id}` is a GET. Notifications are requested with `page` and `size` and no customer parameter. Showtime cancellation is retried after a gateway error because it is idempotent. |
| `src/features/tickets/history.test.ts` (4) | My Tickets pages are concatenated in order; a booking shifted onto the next page by a newer booking is not shown twice; whether another page exists; a ticket is "upcoming" until its showtime starts. |
| `src/features/checkout/paymentFlow.test.ts` (7) | `UNKNOWN` is pending, never declined. A decline retires the key so the next try is a new attempt. Ambiguous failures keep the key. 401 asks for sign-in without dropping the attempt. |
| `src/features/seats/selection.test.ts` (3) | Seats that became held or booked are dropped from the selection; exact price totals. |
| `src/features/discovery/showtimes.test.ts` (5) | Grouping and ordering of search results; reading every page; the result summary says "1 showtime" for one and "0 showtimes" / "N showtimes" otherwise (Task 15 regression). |
| `src/lib/lib.test.ts` (9) | Dates in the theater zone, DST arithmetic, countdown skew correction, formatting (including the ticket date), UUID generation. |
| `src/features/admin/forms.test.ts` (10) | Showtime and screen drafts: missing fields, date/time/price bounds matching the server, premium rows at the back, name not required when replacing a layout, overlap/busy/taken-name/locked-layout and cancellation-blocked messages, `INVALID_REQUEST` field labels. |

## End-to-end tests (Cinéva, 12)

Playwright drives Chromium against the real Compose stack (nginx, Spring Boot, PostgreSQL). Each
test creates its own showtime through `POST /api/admin/showtimes`, so tests are independent and
can run in parallel without a database reset. Selectors are `data-testid` only.

| Test | Proves | Criteria |
|---|---|---|
| `booking.spec.ts`: a customer books seats and the booked seats become unavailable | An anonymous visitor searches, opens a showtime, selects a standard and a premium seat, signs in, holds and pays. The ticket shows the reference, movie, theater, date, time, seats and total. The booking is `CONFIRMED` through the API. The seats are then shown booked and can't be selected. | AC-E1 |
| `booking.spec.ts`: a declined payment books nothing and a retry with a new attempt books exactly once | A decline shows the declined state with no ticket, and the seats stay `HELD`. The retry sends a different `Idempotency-Key` (402, then 201). Exactly the chosen seats end up booked, in one booking. | AC-E2, AC-B3 |
| `seat-conflict.spec.ts`: a seat taken by another customer is removed from the selection… | When another customer holds a selected seat first, the hold is refused, that seat is deselected, and the rest can be booked. | AC-H2 (through the UI) |
| `search-navigation.spec.ts`: a showtime opened while the search debounce is pending stays open, and Back returns to Discover | Regression for the Task 10 race (below). The seat map stays open after the debounce fires; Back returns to Discover with the city and date; Forward returns to the seats. | Search §3.1 |
| `search-navigation.spec.ts`: a search typed on Discover still filters the results and is kept in the history entry | The misspelled "Intersteller" filters to one movie, and after opening a showtime, Back restores `q` in the URL and in the search box. | AC-S3 (through the UI) |
| `my-tickets.spec.ts`: a successful booking appears in My Tickets, opens its ticket, and the list is gone after reload or sign-out | `e2e.alice` books two premium seats in the UI, opens My Tickets from the header and finds the card with the reference, movie, local date and time, theater, seats, total and "Upcoming". The cards are in the API's newest-first order. The card opens the existing ticket page. Local and session storage and cookies are empty. After a reload she is signed out and sees no tickets; signed in as `e2e.bob`, her booking is absent; after sign-out, `/tickets` asks to sign in. Alice and Bob are not used, so their My Tickets stay for manual use. | Product scope §3.6 |
| `admin.spec.ts`: a customer cannot open theater administration | Alice signing in at `/admin` sees the not-admin state; the header still has My Tickets, not Admin. | Product scope §3.7, AC-U2 |
| `admin.spec.ts`: an admin schedules a showtime that then appears in public discovery | Dallas admin signs in at `/admin`, sees Starlight, schedules Parasite on Screen 1 in a far-future slot (retrying on overlap), sees it on the day's list, signs out, and finds the same showtime on Discover. No screen is created, so the owner's dashboard is not given extra screens. | Product scope §3.7 |
| `admin.spec.ts`: a showtime scheduled on the date being viewed appears in that schedule immediately | Regression for the Task 14 defect: Dallas admin switches the dashboard to a far-future date, schedules Parasite on that same date (retrying on overlap), and the created showtime's card appears without changing dates. Failed against the unfixed dashboard. | Product scope §3.7 |
| `admin.spec.ts`: the screens and schedule columns never overlap at any viewport width | Regression for the Task 15 layout defect. With the 14-day date strip shown, bounding boxes at 375, 768, 1024, 1280 and 1440 px prove the Screens and Showtimes columns are side by side or stacked without overlap, the Screens column keeps its 22rem width (or the full width when stacked), every screen card stays inside it, and the page has no horizontal overflow. Failed against the unfixed dashboard. | Product scope §3.7 |
| `admin.spec.ts`: cancelling a showtime needs confirmation: dismissing sends nothing, confirming cancels once | Regression for the Task 15 one-click cancel. The dialog names the movie, date, time and screen, and focus starts on "Keep showtime". Dismissing with "Keep showtime", Escape (focus returns to the card's button) and Enter sends no cancel request and the API still reports `SCHEDULED`. Double-clicking "Confirm cancellation" sends exactly one request, and the card and API report `CANCELLED`. Failed against the unfixed dashboard. | Product scope §3.7 |
| `admin.spec.ts`: an admin cancels a showtime and a customer cannot book it | Dallas admin cancels a freshly scheduled Parasite show from the dashboard, confirming in the dialog. Public search omits it; the seat page shows it cancelled and the Hold button is disabled. | Product scope §3.7 |

### The search race regression

**Bug.** Typing a search and clicking a showtime within the 300 ms debounce sent the user back
to Discover. React Router applies navigations inside a React transition, so Discover stays
mounted until the seat page renders. When the debounce fired in that window, Discover's
`setSearchParams` called `navigate('?…', { replace: true })`, which resolves against the route
still rendered (Discover) and replaced the new `/showtimes/{id}/seats` entry with `/?…&q=…`.
Instrumenting `history` on the running stack showed exactly that: `pushState` to the seats
page, then `replaceState` back to `/?…&q=Inception`, 57 ms later.

**Deterministic reproduction.** Waiting real time would make the test flaky, so the test
controls both clocks involved:
- `page.clock` (Playwright's fake timers) owns the debounce's `setTimeout`; the test fires it
  with `clock.runFor(300)` at a chosen moment.
- React's scheduler runs renders through `MessageChannel`, which `page.clock` does not fake. An
  init script wraps `MessagePort.prototype.postMessage` so the test can hold those messages,
  keeping the transition to the seat page uncommitted while the debounce fires, then release
  them.

Before the fix the race test failed 5 out of 5 runs. After the fix the two search tests passed
20/20 (10 repeats).

**Fix.** `useCityAndDate().update` drops a URL change when `window.location.pathname` no
longer matches the page that owns the filters, i.e. the user has already navigated away. The
debounce, the search filters and Back/Forward are unchanged.

**Limitation.** A search typed but not yet committed to the URL when the user leaves (less than
300 ms) is not saved in the Discover history entry, so Back shows Discover without that `q`.

## What the tests do not prove (Cinéva and FairShot)

- **Performance and scale.** There is no load or soak test and no measurement of the
  500,000-visitor target. Task 14 checked `EXPLAIN` plans and ran a bounded read probe on a
  laptop against sample-sized data (below); neither says anything about behavior at scale.
- **Multi-instance behavior.** All tests run one application instance; clock skew between
  instances is untested.
- **Real payment providers.** All payment tests use the in-process simulator, whose ledger has
  properties real providers don't guarantee (architecture §6.7).
- **Browser coverage.** E2E runs Chromium only. Timeout/`UNKNOWN` polling, hold expiry,
  keyboard-only use and mobile flows have no E2E test (the admin layout test only checks element
  positions at 375–1440 px widths in desktop Chromium). The My Tickets empty, error and
  "Show older tickets" states have no E2E test; their logic is covered by `history.test.ts`. The `UNKNOWN` flow is covered by
  backend tests and frontend unit tests.
- **Several tabs.** Reservation status on the appointment page is not tested across tabs; see
  the limit in [`visa-demo.md`](visa-demo.md#limits).
- **Package boundaries.** These are enforced by review only (no ArchUnit).
- **Crash recovery.** This is tested by simulating states, e.g. a stale `PENDING` attempt, not by
  killing the process. Outbox interruption is simulated by setting `claimed_until`, by inserting
  an inbox row before `published_at`, and by a stale `claim_token` ack after another worker
  reclaims the row (`OutboxDeliveryIT`).

## Task 15 UI defect fixes (2026-11-03)

Run on the same MacBook (macOS 26.5.1) on branch `feature/task-15-ui-polish`, with OpenJDK 23.0.2
(the build targets Java 21), Node 25.9.0, npm 11.12.1, Docker 28.5.1 and Compose 2.40.3. Frontend
changes only; the existing Compose stack and its database were kept.

| Command | Result |
|---|---|
| The two new admin Playwright tests against the unfixed frontend | Both failed: 645 px of horizontal page overflow at 375 px wide, and no confirmation dialog |
| `cd frontend && npm run typecheck && npm test && npm run build` | Exit 0; 54/54; Vite warns that the main chunk is over 500 kB |
| `docker compose up -d --build --wait --no-deps frontend` | Exit 0; backend and postgres not recreated; Flyway V13; booking `9956RB4M` still `CONFIRMED` |
| `./run-tests.sh` (all suites, stack running) | Exit 0 in 85 s. Backend 66 unit and 186 integration (0 failures, 0 errors, 0 skipped; Maven 1:04 min), frontend 54/54 (0 skipped), Playwright 12 passed in 15.0 s: 318 tests in total |
| The two new admin tests with `--repeat-each=3` | 6/6 |

Defects fixed, each with a regression test: the admin Screens column was squeezed (0 px at
1024 px) and overlapped the schedule, and the stacked layout overflowed horizontally at 375 and
768 px; "Cancel showtime" acted on one click; Discover said "1 showtimes". A cancellation refused
with 409 `SHOWTIME_HAS_ACTIVE_HOLDS` was checked by hand through the new dialog: the existing card
message is shown and the showtime stays scheduled.

## Task 14 final audit (2026-11-03)

Run on a MacBook (Apple M3, 16 GB, macOS 26.5.1) on branch `feature/task-14-final-audit`, with
OpenJDK 23.0.2 (the build targets Java 21), Node 25.9.0, npm 11.12.1, Docker 28.5.1 and Compose
2.40.3. The existing Compose stack and its database were kept (rebuilt in place, no volume reset).

| Command | Result |
|---|---|
| `./run-tests.sh` (all suites, stack running, after both fixes) | Exit 0 in 85 s. Backend 66 unit and 186 integration (0 failures, 0 errors, 0 skipped; Maven 1:04 min), frontend 53/53 (0 skipped), Playwright 10 passed in 15.1 s |
| `cd frontend && npm run typecheck && npm test && npm run build` | Exit 0; 53/53; Vite warns that the main chunk is over 500 kB |
| `docker compose up -d --build --wait frontend` | Exit 0; postgres not recreated; booking `9956RB4M` still `CONFIRMED` |
| Admin regression test, before and after the fix | Failed against the unfixed dashboard (the created showtime never appeared); after the fix, passed 3/3 with `--repeat-each=3` |
| Flyway on a disposable PostgreSQL 16 container (not the Compose database) | V1–V13 applied to an empty database |

Defects found and fixed: the admin dashboard did not show a showtime created on the date being
viewed until the date was changed; `run-tests.sh` did not detect skipped frontend tests on
Node 23 or later, whose default `spec` reporter prints `ℹ skipped N` instead of `# skipped N`
(proved with a temporary skipped and todo test, then removed). Defects found and not fixed are
listed in `docs/requirements-checklist.md` §11.

Manual checks against the running stack, as `e2e.alice`, `e2e.bob` and the two theater admins
(Alice's and Bob's histories were not touched): search, seat map, hold, decline, retry and
booking; a hold left for its real 8-minute TTL reported `EXPIRED` and its seats were free again; the
booking's outbox event reached the notification inbox; cross-customer and cross-theater
access was refused; admin scheduling and cancellation.

**Query plans.** `EXPLAIN` on the running database (1,306 showtimes, 67,540 `show_seat` rows):
showtime search uses `showtime_scheduled_starts_at_idx` and applies the trigram match as a
filter after narrowing by city and date; the seat map is an index scan on `show_seat_pk`;
booking history, the notification inbox and the outbox relay use
`booking_customer_history_idx`, `notification_inbox_customer_history_idx` and
`outbox_event_unpublished_idx`.

**Bounded read probe.** `ab -n 500 -c 10` (ApacheBench) against nginx on `localhost:3000`,
anonymous, on the same laptop as the stack. All 1,500 requests succeeded.

| Request | Requests/s | p50 | p95 | p99 | Max |
|---|---|---|---|---|---|
| `GET /api/showtimes?cityId=1&date=2026-11-05` | 832 | 9 ms | 29 ms | 51 ms | 68 ms |
| `GET /api/showtimes?cityId=1&date=2026-11-05&q=Intersteller` | 1,089 | 7 ms | 21 ms | 34 ms | 39 ms |
| `GET /api/showtimes/32/seats` | 1,138 | 8 ms | 14 ms | 21 ms | 25 ms |

These numbers are from one short run on one machine with warm caches and no writes. They show
that the hot reads are index-backed at sample size; they are not a capacity claim. The path to
the stated scale is in `docs/architecture.md` §12.

**Documentation audit re-run.** After the documentation and presentation pass on the same
branch (documentation only; no application code or test changed), on the same Mac and stack:

| Command | Result |
|---|---|
| `./run-tests.sh` (stack running) | Exit 0 in 82 s. Backend 66 unit and 186 integration (0 failures, 0 errors, 0 skipped; Maven 1:05 min), frontend 53/53 (0 skipped), Playwright 10 passed in 11.5 s |
| `cd frontend && npm run build` | Exit 0, with the same over-500 kB chunk warning |
| Stack and data | All three services healthy; Flyway at V13; booking `9956RB4M` still `CONFIRMED` |
| Markdown links | Every relative link, anchor and repository path cited in `README.md`, `AGENTS.md` and `docs/` resolves (checked with a script) |

## Task 13 review fixes (2026-11-03)

Run on the same Mac and branch after fencing `claim_token` (Flyway V13) and replacing the inbox
write with `INSERT … ON CONFLICT (event_id) DO NOTHING`. Compose was rebuilt in place (no volume
reset).

| Command | Result |
|---|---|
| `cd backend && ./mvnw -B clean verify` | Unit tests: 66 run, 0 failures, 0 errors, 0 skipped. Integration tests: 186 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 53 tests, 53 pass, 0 fail |
| `cd frontend && npm run build` | Type-check and Vite build succeed |
| `docker compose up -d --build --wait` | postgres stayed Running; backend Recreated; all three Healthy; Flyway at V13; booking `9956RB4M` still `CONFIRMED` |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 66 unit and 186 integration (0 failures, 0 errors, 0 skipped), frontend 53/53 (0 skipped), Playwright 9 passed |

## Task 13 verification (2026-11-03)

Run on a Mac (macOS 26, Docker Desktop) on branch `feature/task-13-outbox-delivery`.
The backend was built with JDK 23 (the build targets Java 21). The existing Compose stack and
its database were kept: the stack was rebuilt in place, not reset. Flyway applied V12. Existing
unpublished outbox rows were delivered into `notification_inbox` (not deleted).

| Command | Result |
|---|---|
| `cd backend && ./mvnw -B clean verify` | Unit tests: 66 run, 0 failures, 0 errors, 0 skipped. Integration tests: 184 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 53 tests, 53 pass, 0 fail |
| `cd frontend && npm run build` | Type-check and Vite build succeed |
| `docker compose up -d --build --wait` | postgres stayed Running; backend and frontend Recreated; all three Healthy; Flyway at V12; booking `9956RB4M` still `CONFIRMED` |
| `cd frontend && npx playwright test` | 9 passed |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 66 unit and 184 integration (0 failures, 0 errors, 0 skipped), frontend 53/53 (0 skipped), Playwright 9 passed |

A clean `docker compose down -v` start was not run for Task 13, to keep the owner's database.

## Task 12 verification (2026-11-03)

Run on a Mac (macOS 26, Docker Desktop) on branch `feature/task-12-cancel-and-hold-lookup`.
The backend was built with JDK 23 (the build targets Java 21). The existing Compose stack and
its database were kept: the stack was rebuilt in place, not reset. Flyway applied V11
(`e2e.alice` / `e2e.bob`); Alice, Bob and the theater admins were unchanged.

| Command | Result |
|---|---|
| `cd backend && ./mvnw -B clean verify` | Unit tests: 64 run, 0 failures, 0 errors, 0 skipped. Integration tests: 174 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 52 tests, 52 pass, 0 fail |
| `cd frontend && npm run build` | Type-check and Vite build succeed |
| `docker compose up -d --build --wait` | postgres stayed Running (volume kept); backend and frontend Recreated; all three Healthy; Flyway at V11; booking `9956RB4M` still `CONFIRMED` |
| `cd frontend && npx playwright test` | 9 passed |
| `cd frontend && npx playwright test --repeat-each=3` | 27 passed |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 64 unit and 174 integration (0 failures, 0 errors, 0 skipped), frontend 52/52 (0 skipped), Playwright 9 passed |

A clean `docker compose down -v` start was not run for Task 12, to keep the owner's database.

## Task 11 verification (2026-11-03)

Run on a Mac (macOS 26, Docker Desktop) on branch `feature/task-11-theater-admin`.
The backend was built with JDK 23 (the build targets Java 21). The existing Compose stack and
its database were kept: the stack was rebuilt in place, not reset. No new Flyway migration.

| Command | Result |
|---|---|
| `cd backend && ./mvnw -B clean verify` | Unit tests: 64 run, 0 failures, 0 errors, 0 skipped. Integration tests: 158 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 50 tests, 50 pass, 0 fail |
| `cd frontend && npm run typecheck` | Succeeds |
| Mutation: `replaceLayout` without the screen lock | `AdminTheaterApiIT.aLayoutChangeRacingTheFirstShowtimeNeverLeavesInventoryOutOfStep` failed 3/3 (`CannotAcquireLockException` on `show_seat` insert) |
| `docker compose up -d --build` | postgres, backend and frontend healthy; no new Flyway version; booking `9956RB4M` and the other 32 confirmed bookings still present |
| `cd frontend && npx playwright test` | 8 passed |
| `cd frontend && npx playwright test --repeat-each=3` | 24 passed |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 64 unit and 158 integration (0 failures, 0 errors, 0 skipped), frontend 50/50 (0 skipped), Playwright 8 passed |

A clean `docker compose down -v` start was not run for Task 11, to keep the owner's database.

## Task 10 verification (2026-11-03)

Run on a Mac (macOS 26, Docker Desktop) on branch `feature/task-10-search-race-and-my-bookings`.
The backend was built with JDK 23 (the build targets Java 21). The existing Compose stack and
its database were kept: the stack was rebuilt in place, not reset.

| Command | Result |
|---|---|
| `cd backend && ./mvnw -B clean verify` | Unit tests: 64 run, 0 failures, 0 errors, 0 skipped. Integration tests: 142 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 40 tests, 40 pass, 0 fail |
| `cd frontend && npm run build` | Type-check and Vite build succeed |
| `docker compose up -d --build` | postgres, backend and frontend healthy; Flyway at V10; the booking made by hand before the task was still present |
| `cd frontend && npx playwright test` | 6 passed |
| `cd frontend && npx playwright test --repeat-each=3` | 18 passed |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 64 unit and 142 integration (0 failures, 0 errors, 0 skipped), frontend 40/40 (0 skipped), Playwright 6 passed |

A clean `docker compose down -v` start was not run for Task 10, to keep the owner's database.

## Final verification (2026-11-02)

Run in the Cursor cloud agent VM (Ubuntu 24.04, Docker 29.1.3, Compose 2.40.3, OpenJDK 21.0.12,
Node 22.23.4) on branch `cursor/final-submission-audit-d450`. The source
was unchanged from `origin/main` at `3081f0d`; only documentation and the `run-tests.sh` runner
were added.

| Command | Result |
|---|---|
| `docker compose down -v` then `docker compose up --build -d --wait` | Volume removed; postgres, backend and frontend all healthy |
| `curl http://localhost:3000/actuator/health` | `{"status":"UP"}` through the frontend proxy |
| `cd backend && ./mvnw -B clean verify` | Unit tests: 59 run, 0 failures, 0 errors, 0 skipped. Integration tests: 132 run, 0 failures, 0 errors, 0 skipped. BUILD SUCCESS |
| `cd frontend && npm test` | 34 tests, 34 pass, 0 fail |
| `cd frontend && npm run build` | Type-check and Vite build succeed |
| `cd frontend && npm run test:e2e` (twice) | 3 passed, then 3 passed |
| `./run-tests.sh` (all suites, stack running) | Exit 0. Backend 59 unit and 132 integration (0 failures, 0 errors, 0 skipped), frontend 34/34 (0 skipped), Playwright 3 passed |

**Runner failure checks.** Each case was run once, and each temporary file was deleted afterwards:

| Case | Exit code and message |
|---|---|
| A failing frontend unit test | 1; `npm test` failed (`# fail 1`) |
| A skipped frontend unit test | 1; `frontend unit tests reported skipped tests` |
| A `test.skip` Playwright test | 1; `Playwright reported skipped tests` |
| Frontend container stopped | 1; `the Compose stack is not healthy at http://localhost:3000` |

The README's clean-checkout steps were also followed in a fresh `git clone`; the results are in
`docs/requirements-checklist.md`.
