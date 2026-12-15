# Visa appointment architecture (Task 08A)

- **Status:** Planning proposal only. No production code, migrations, benchmark harness, workload
  plans or results are changed by this document.
- **Date:** 2026-12-15.
- **Budget:** Remaining visa-demo implementation ≈ **3 working days**. Everything that does not
  fit is in §12 (Later).
- **Product direction:** FairShot becomes a **domain-independent fair-access reservation
  platform**. Visa appointment scheduling is the flagship demonstration. The existing movie
  booking system remains the **reference implementation and benchmark workload**.
- **Related:** [`../architecture.md`](../architecture.md), [`../fairness-model.md`](../fairness-model.md),
  [`../threat-model.md`](../threat-model.md), [`../benchmark-methodology.md`](../benchmark-methodology.md),
  [`../fairshot-implementation-plan.md`](../fairshot-implementation-plan.md), [`../api.md`](../api.md),
  [`../data-model.md`](../data-model.md).

This proposal audits what can be reused unchanged, where the movie domain is coupled, compares
four adaptation approaches, and recommends a plan that fits the budget **without rewriting
proven transactional logic**.

---

## 1. Goals and non-goals

### MVP (must fit the 3-day budget)

| Requirement | Notes |
|---|---|
| Visa categories F-1, B1/B2, H-1B stamping | Catalog façade / seed; not new fairness rules |
| Consular locations: Hyderabad, Mumbai, Chennai, New Delhi, Kolkata | City + theater seed; `city.time_zone` already exists (V9) |
| Appointment release batches with dates and time slots | Map onto existing showtime + seat inventory (see §5) |
| Randomized waiting room, admission-based selection, exclusive offers, confirmation | Reuse FairShot engine as-is |
| Flat simulated application fee via existing payment flow | SUCCESS / DECLINE / TIMEOUT / UNKNOWN / late void |
| Existing seeded demo accounts only | No signup |
| Visa at `/`; movie experience preserved under its own route | Frontend routing |
| Privacy + positioning | No passport / DS-160 / immigration documents; every visa page states FairShot is an independent simulation, not affiliated with the U.S. Department of State or any embassy; no official seals or imitation of real scheduling sites |

### Explicit non-goals for this plan

- Rewriting hold, admission, offer, checkout or allocator transactions.
- Renaming `show_seat` / `seat_hold` tables or breaking FCFS benchmark API compatibility.
- Applicant registration, applicant-initiated cancellation, or a full visa admin console (**Later**).
- Movie UI visual refinement (explicitly out of scope for Task 08A).
- Running or altering the FCFS vs FairShot benchmark comparison (separate task).

---

## 2. Current architecture audit — reusable without modification

These subsystems implement domain-agnostic fairness and correctness. They are **wired to
`showtime_id` / `show_seat` vocabulary**, but their rules do not depend on movies, genres or
cinema layout. Treat movie seats as **stand-in inventory units**.

### 2.1 Randomized admission and queue ordering

| Piece | Location | Reuse |
|---|---|---|
| Fisher–Yates draw | `backend/.../admission/AdmissionDraw.java` | Pure; seed-reproducible |
| Join / draw / admit / consume | `backend/.../admission/AdmissionService.java` | Unchanged |
| Queue + entry entities | `AdmissionQueue.java`, `QueueEntry.java` | Unchanged |
| Random source | `backend/.../config/RandomConfig.java` | Prod `SecureRandom`; seeded only for `test`/`benchmark` |
| Schema | Flyway `V14__admission_queue.sql` | Unchanged |

**Behavior (approved):** one queue per showtime (D1); one entry per customer (D2); opening-window
randomized rank (D3); late band by arrival (D4); no admissions before draw (D28).

**Hidden movie assumption:** queue FK is `showtime_id`; join refuses when the showtime is not
open for holds (started/cancelled), not “visa category ineligible.”

### 2.2 Admission authorization

| Piece | Location |
|---|---|
| Bound admission to caller + showtime; lazy expiry | `AdmissionService.lockAdmission` |
| Protected hold requires `admissionId`; one seat; consume after hold+seat write | `HoldService.createProtectedHold` |
| API | `POST /api/showtimes/{id}/holds` with optional `admissionId` (`docs/api.md`) |
| Authz | `SecurityConfig`: queue/holds/offers = `CUSTOMER`; protect = `THEATER_ADMIN` |

**Hidden assumption:** identity = demo HTTP Basic account (Sybil unmitigated —
`docs/threat-model.md` §3). No visa-category eligibility filter.

### 2.3 Transactional inventory locking (`FOR UPDATE`, ordered)

| Piece | Location |
|---|---|
| Seat locks `ORDER BY seat_id FOR UPDATE` | `ShowSeatRepository.java` |
| Hold locks | `SeatHoldRepository.java` |
| Queue / entry locks | `AdmissionQueueRepository`, `QueueEntryRepository` |
| Bounded wait | `SET LOCAL lock_timeout` → 409 `SEATS_BUSY` |

**Global lock order** ([`fairness-model.md`](../fairness-model.md) §7; comments on `HoldService`,
`OfferService`, `AdmissionAllocator`, `ShowtimeCancellationService`):

1. `showtime`
2. `admission_queue`
3. `queue_entry` (by `id`)
4. `seat_hold` (by `id`)
5. `show_seat` (by `seat_id`)
6. `payment_attempt` only after hold lock

**Hidden assumption:** inventory unit is `(showtime_id, seat_id)`.

### 2.4 Protected release and exclusive offers

| Piece | Location |
|---|---|
| `RELEASED` / `OFFERED` transitions | `ShowSeat.releaseToPool` / `offerTo` / `endOffer` |
| Protected release (no queue lock — C1) | `HoldService.releaseHold` |
| Allocator reallocation + offers | `AdmissionAllocator` |
| Atomic accept → hold | `OfferService.accept` |
| Protect showtime | `ProtectedSaleService` + admin API |
| Schema | `V15__protected_hold_admission_link.sql`, `V16__released_and_offered_seats.sql` |

### 2.5 Expiration (lazy + protected-sale check)

| Path | Rule |
|---|---|
| Holds / admissions / offers | Effective expiry via injected `Clock`; writers mark terminal status when touched |
| Protected vs FCFS | Protected: admissions claim **stored** `AVAILABLE` only; expired HELD / RELEASED / OFFERED are not stealable. FCFS: `effectiveStatusAt` allows lazy takeover of expired HELD |
| Seat map | Protected sales expose **stored** status (`SeatMapService`) |

### 2.6 Payment flow (UNKNOWN, late-capture void)

| Piece | Location |
|---|---|
| Orchestration outside DB txs | `CheckoutService` |
| TX2 start attempt | `CheckoutTransactions.startAttempt` |
| TX3 confirm / void decision | `CheckoutTransactions.confirmCaptured` — **hold lock then seats**; expired protected → `releaseToPool`, never book |
| Provider never inside a transaction | `SimulatedPaymentProvider` guard |
| States | PENDING / SUCCEEDED / DECLINED / UNKNOWN / VOIDED |

Preserved FairShot rules (D11–D13): no grace period; late capture voided; UNKNOWN never treated
as decline by default.

**Hidden assumption:** `amount > 0` CHECKs on `payment_attempt` and seat prices (`V5`). Flat
visa fee must remain positive (e.g. `$185.00` simulated MRV-style fee — fictional for demo).

### 2.7 Concurrency guarantees and tests

| Guarantee | Verifying tests (representative) |
|---|---|
| One seat winner under race | `HoldConcurrencyIT` |
| Idempotent charge / one booking | `PaymentConcurrencyIT` |
| One queue entry per customer | `ProtectedConcurrencyIT`, `AdmissionQueueApiIT` |
| Cap / outstanding ≤ AVAILABLE | `ProtectedConcurrencyIT`, `AdmissionQueueApiIT` |
| One hold per admission | `ProtectedConcurrencyIT` |
| Released seat not stealable | `OfferConcurrencyIT`, `ProtectedHoldIT` |
| Late capture vs reallocation / accept (C2, C6) | `ProtectedHoldIT`, `OfferConcurrencyIT` |
| Allocator vs accept / release / cancel (C1, C4, C6, C7) | `OfferConcurrencyIT`, `OfferAllocationIT` |

C5 (throughput cost of serialization) remains unmeasured until benchmarking —
[`fairness-model.md`](../fairness-model.md) §7.3.

### 2.8 Benchmark infrastructure and invariant checker

| Path | Role |
|---|---|
| `benchmarks/compose.benchmark.yaml`, `bench-env.sh`, `bench.env` | Isolated stack |
| `benchmarks/seed.sh`, `sql/seed.sql`, `sql/bench-schema.sql` | Synthetic load |
| `benchmarks/sql/check-invariants.sql` | Double-book, hold/payment/booking agreement, RELEASED/OFFERED shape |
| `benchmarks/k6/fcfs-client.js`, `workload/generate_plan.py` | FCFS workload |
| `docs/fcfs-baseline-results.md`, `benchmarks/results/**` | Frozen baseline artifacts |

**Hidden assumption:** checker and clients speak movie schema/API names (`show_seat`,
`/showtimes/{id}/seats`, `seatIds`). They must stay byte-compatible.

---

## 3. Current architecture audit — coupling to the movie domain

### 3.1 Schema constraints and FK spine (Flyway V1–V16)

| Migration | Movie / venue coupling |
|---|---|
| **V2** | `movie.duration_minutes` 1–600; `certification IN (G,PG,PG-13,R,NC-17,NR)`; genres; languages |
| **V3** | `seat.row_label ~ '^[A-Z]{1,2}$'`; `seat_number` 1–100; `category IN (STANDARD,PREMIUM)`; showtime requires `movie_id` + `language_code`; **`showtime_no_overlap_ex`** GiST on `(screen_id, tstzrange(starts_at,ends_at))` for SCHEDULED |
| **V4** | Roles `CUSTOMER` \| `THEATER_ADMIN`; `theater_admin_assignment` → theater |
| **V5** | Inventory/payment spine; prices `> 0` |
| **V6** | Trigram search on `movie.title`, `theater.name` |
| **V7–V8, V11** | Sample movies / demo + Playwright users |
| **V9** | `city.time_zone` (**reuse for consulate local days**) |
| **V10–V13** | History index; outbox/inbox |
| **V14–V16** | Fairness tables still keyed by `showtime_id` |

**FK spine:**

```
city → theater → screen → seat
                  ↘ showtime → show_seat ← seat
movie → showtime
app_user → seat_hold → show_seat (while HELD) → payment_attempt → booking
showtime → admission_queue → queue_entry ↔ seat_hold.queue_entry_id / show_seat.offer_entry_id
```

### 3.2 Java packages

| Package | Coupling | Fairness reuse |
|---|---|---|
| `catalog` | Movies, genres, languages, showtime search | None |
| `theater` | Cities, theaters, screens, seat layouts; `movie.duration + 15m cleaning`; STANDARD/PREMIUM pricing | Showtime as drop container |
| `admission` | Only via `showtime_id` | **Core lottery engine** |
| `booking` | Seat/showtime DTO names; ticket joins movie/theater | Hold / checkout / allocator / offers |
| `payment` | Amount from seat prices | Reusable with flat fee |
| `admin` | Theater-scoped schedule / cancel / protect | Protect is FairShot entry point |
| `security` | Realm `"movie-booking"`; theater admin assignments | Customer ownership pattern |

### 3.3 API contracts

Movie browsing: `GET /movies`, `/cities`, `/languages`, `/showtimes`, `/showtimes/{id}/seats`.  
FairShot: queue / admission / offer / protect endpoints (`docs/api.md`).  
Checkout: holds → payment → bookings.  
Admin: screens, layouts, showtimes — cinema-shaped.

### 3.4 Frontend

| Route (`frontend/src/App.tsx`) | Coupling |
|---|---|
| `/` Discover | Heavy: movies, posters, genres |
| `/movies/:movieId` | Heavy |
| `/showtimes/:showtimeId/seats` | Heavy seat map; **hosts waiting room** |
| `/checkout/:holdId` | Medium: showtime/seat prices; payment generic |
| `/bookings/:bookingId`, `/tickets` | Heavy ticket copy |
| `/admin` | Heavy cinema admin + protect form |

Reusable without rewrite: `AuthContext`, `features/checkout/*`, `features/admission/*`,
`useProtectedSale`, `WaitingRoom`, hold/pay/queue methods in `api/client.ts`.

### 3.5 Auth and administration

- Stateless HTTP Basic; seeded users only.
- Theater admins scoped by assignment — maps awkwardly to “consular officer” but works for demo
  protect/schedule if one admin is assigned per consulate theater.
- No applicant profile, passport or DS-160 fields exist (and must not be added in MVP).

---

## 4. Approach comparison

| Criterion | **A.** Seed + UI only | **B.** Thin appointment API/DTO + UI; tables/services unchanged | **C.** Extract generic reservation engine + adapters | **D.** Separate appointment domain sharing fairness services |
|---|---|---|---|---|
| Effort (3-day fit) | Fits, but leaky UX (seat maps, movie URLs) | **Fits** with clear boundaries | Does not fit | Borderline / does not fit |
| Migration risk | Low (data only) | Low (optional read façade + seed migration) | High (rename/rewrite) | Medium–high (new tables + dual writers) |
| Existing tests | Intact | Intact if core APIs unchanged | Mass rewrite | New suite; risk of dual inventory bugs |
| Benchmark comparability | Preserved | **Preserved** (same FCFS/FairShot APIs) | Breaks until full remeasure | Preserved only if movie path untouched |
| Maintainability | Poor (lie to the user with movie DTOs) | Good for demo horizon | Best long-term, premature now | Two domains to explain in review |
| Architectural quality | Weak | Honest façade over proven core | Over-abstracted for budget | Splits ownership of inventory (violates “only booking mutates seats”) |

### Recommendation: **Approach B**

**Keep existing tables and transactional services unchanged.** Add:

1. A **visa presentation layer** (routes, pages, copy, disclaimer).
2. A **thin appointment-facing read/DTO façade** that maps catalog/inventory fields to visa
   vocabulary (category, consulate, slot) without changing hold/queue/pay transactions.
3. A **new Flyway seed** (V17+) that inserts consulates, categories, flat-fee slots and protects
   demo drops — never editing prior migrations.

**Reject A** as the sole strategy: leaking cinema seat maps and `/movies` URLs undermines the
flagship demo and privacy/positioning requirements.  
**Reject C** for the budget: extracting a generic engine would touch every test and invalidate
benchmark reproducibility.  
**Reject D** for MVP: a second inventory writer path risks double-book bugs and duplicates the
allocator; sharing only `admission` while reimplementing holds is explicitly out of scope.

Proven transactional logic stays where it is. Abstractions “ports/adapters” are deferred until a
second real domain forces them.

---

## 5. Inventory mapping (what the current model supports cleanly)

| Visa concept | Existing entity | MVP mapping |
|---|---|---|
| Metro / local day | `city` (+ `time_zone`) | Five Indian metros (reuse or seed cities) |
| Consular post | `theater` | Hyderabad, Mumbai, Chennai, New Delhi, Kolkata posts |
| Interview capacity pool | `screen` + `seat` | One screen per post; seats = concurrent capacity units |
| Visa category | `movie` | Three catalog rows: F-1, B1/B2, H-1B (certification/duration filled with harmless placeholders) |
| Release batch / drop | Protected `showtime` + `admission_queue` | One protected showtime = one (post × category × clock time) drop |
| Appointment time slot | `showtime.starts_at` | **Individual slots = separate showtimes** (see below) |
| Bookable unit | `show_seat` | Capacity at that slot (usually 1 seat for a single interview room; >1 if concurrent rooms) |
| Flat fee | Seat `STANDARD` price | Same price on every seat; no PREMIUM |

### Blocks vs individual slots

The schema’s natural grain is **one showtime with N concurrent seats**, not a calendar of
independent clock times inside one row. The GiST overlap exclusion (`showtime_no_overlap_ex`)
prevents overlapping SCHEDULED showtimes on the same screen.

**Decision for MVP:** model **individual time slots as separate showtimes** (e.g. 09:00, 09:30,
10:00), each with capacity = seat count on that screen for that interval, each optionally
protected with its own admission queue (D1: one queue per showtime).

**Why not encode times as seat labels inside one day-long showtime?** Seat labels are constrained
to `^[A-Z]{1,2}$` + 1–100 and STANDARD/PREMIUM — cinema layout, not clock times. A façade could
*display* synthetic labels, but the showtime’s single `starts_at` would lie about which clock
time the applicant chose. Separate showtimes keep confirmation times honest.

**Tradeoff (document, accept for MVP):** applicants join a waiting room **per slot**, not one
unified day queue across all times. A single cross-slot day queue needs schema/API work →
**Later**.

### Payment

Keep the payment step. Use one flat positive amount (seeded). Exercise SUCCESS / DECLINE /
TIMEOUT via the existing simulator. Do not remove payment — late-capture void and UNKNOWN
handling are load-bearing invariants ([`fairness-model.md`](../fairness-model.md) §8).

---

## 6. Entity relationship (logical view for the visa façade)

Physical tables stay movie-named. The diagram shows **logical visa labels** and the underlying
table.

```mermaid
erDiagram
  CITY ||--o{ CONSULAR_POST : contains
  CONSULAR_POST ||--o{ CAPACITY_POOL : has
  CAPACITY_POOL ||--o{ SLOT_UNIT : layout
  VISA_CATEGORY ||--o{ APPOINTMENT_SLOT : scheduled_as
  CAPACITY_POOL ||--o{ APPOINTMENT_SLOT : hosts
  APPOINTMENT_SLOT ||--o| ADMISSION_QUEUE : may_protect
  ADMISSION_QUEUE ||--o{ QUEUE_ENTRY : ranks
  APPOINTMENT_SLOT ||--o{ SHOW_SEAT : inventory
  SLOT_UNIT ||--o{ SHOW_SEAT : realizes
  APP_USER ||--o{ QUEUE_ENTRY : joins
  APP_USER ||--o{ SEAT_HOLD : holds
  SEAT_HOLD ||--o{ SHOW_SEAT : locks
  QUEUE_ENTRY ||--o| SEAT_HOLD : admission_or_offer
  SEAT_HOLD ||--o{ PAYMENT_ATTEMPT : pays
  PAYMENT_ATTEMPT ||--o| BOOKING : confirms
  BOOKING ||--o{ SHOW_SEAT : books

  CITY {
    string name
    string time_zone
  }
  CONSULAR_POST {
    string name
    string address
  }
  VISA_CATEGORY {
    string code "F-1 | B1/B2 | H-1B"
  }
  APPOINTMENT_SLOT {
    timestamptz starts_at
    timestamptz ends_at
    string status "SCHEDULED|CANCELLED"
  }
  SHOW_SEAT {
    string status "AVAILABLE|HELD|RELEASED|OFFERED|BOOKED"
  }
```

**Physical aliases:** CONSULAR_POST=`theater`, CAPACITY_POOL=`screen`, SLOT_UNIT=`seat`,
VISA_CATEGORY=`movie`, APPOINTMENT_SLOT=`showtime`.

---

## 7. Reservation lifecycle and state transitions

Inventory unit = `show_seat` (unchanged).

```mermaid
stateDiagram-v2
  [*] --> AVAILABLE
  AVAILABLE --> HELD: admission hold or FCFS hold
  HELD --> BOOKED: TX3 confirmCaptured success
  HELD --> AVAILABLE: FCFS release or expiry
  HELD --> RELEASED: protected release or late-void path
  RELEASED --> OFFERED: allocator exclusive offer
  OFFERED --> HELD: accept offer
  OFFERED --> RELEASED: offer expiry then next / or AVAILABLE if nobody waiting
  RELEASED --> AVAILABLE: allocator returns leftover when queue empty
  BOOKED --> [*]
```

Rules that must not change:

- Protected path never lets admissions claim RELEASED/OFFERED/expired-HELD as AVAILABLE.
- Exclusive offer is the only way to take RELEASED/OFFERED (D26).
- Expired hold never converts to booking (TX3).
- One seat per protected hold (D25).

---

## 8. Transaction boundaries and lock ordering

Unchanged. Visa work must not add locks or invert levels.

### Checkout TX3 (`CheckoutTransactions.confirmCaptured`)

Order: **`seat_hold` → `show_seat`** (no showtime, no queue — C2/C6).

```text
lock hold → lock seats held by hold
if not confirmable and hold expired:
  protected → releaseToPool (RELEASED)
  else → release (AVAILABLE)
  expire hold; return mustVoid
else:
  insert booking + booking_seat; book seats; convert hold; markSucceeded; outbox
```

Provider void runs **after** TX3 commits (`CheckoutService.completeCapture`).

### Protected hold

Order: **showtime → queue → entry → customer ACTIVE hold → seats**.  
Admission consumed only after hold+seat written.

### Offer accept

Order: **showtime → queue → entry → (active hold) → seats**; then protected hold + `consumeOffer`.

### Allocator

Order: **queue → entries → expired holds → reallocation inventory**; does not lock showtime
(cancellation locks showtime before queue).

---

## 9. Proposed API contracts

### 9.1 Keep (movie / engine) — required for benchmarks and reference UI

All existing paths in [`api.md`](../api.md) remain. Movie UI continues to call them.

### 9.2 Add (thin visa façade) — Approach B

New controllers **delegate** to existing services; they do not open new transactions for holds.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/visa/categories` | F-1, B1/B2, H-1B (maps `movie`) |
| `GET` | `/api/visa/consulates` | Five posts with city + `timeZone` |
| `GET` | `/api/visa/slots` | Query: `consulateId`, `categoryId`, local `date` → slot list with `showtimeId`, local start/end, capacity, `protected` |
| `GET` | `/api/visa/slots/{showtimeId}` | Slot detail + fairness flags |
| `GET` | `/api/visa/slots/{showtimeId}/inventory` | Maps seat map → slot units (id, label as clock index or room#, status, flat `fee`) — **no cinema row UI required** |
| Queue / offer / hold / pay | **Reuse** `/api/showtimes/.../queue`, `.../offer`, `.../holds`, `/api/holds/.../payment` | Same JSON; visa UI may wrap types in TS |

Optional aliases (only if UI clarity needs them; still same handlers):

- `POST /api/visa/slots/{showtimeId}/queue` → join queue  
- `POST /api/visa/slots/{showtimeId}/holds` → create hold  

Admin: reuse `POST /api/admin/showtimes/{id}/admission-queue` and existing schedule/cancel. No new
visa admin console in MVP.

**DTO sketch (read model):**

```json
{
  "slotId": 9001,
  "consulate": { "id": 1, "name": "U.S. Consulate General — Hyderabad (simulated)", "timeZone": "Asia/Kolkata" },
  "category": { "code": "F-1", "name": "F-1 student visa (simulated)" },
  "startsAt": "2026-12-20T03:30:00Z",
  "localStartsAt": "2026-12-20T09:00:00+05:30",
  "capacity": 1,
  "fee": { "amount": "185.00", "currency": "USD" },
  "protected": true,
  "disclaimer": "FairShot is an independent simulation and is not affiliated with the U.S. Department of State or any embassy."
}
```

No passport, DS-160, name, or address fields.

---

## 10. Frontend page structure and routing

```text
/                          → Visa home (categories + consulates + disclaimer)
/visa/consulates/:id       → Category + date → slot list (local time)
/visa/slots/:showtimeId    → Waiting room + inventory picker + hold CTA
/checkout/:holdId          → Shared checkout (visa-aware copy when session flagged)
/bookings/:bookingId       → Confirmation (appointment wording + disclaimer)
/tickets                   → “My appointments” when visa; keep movie tickets for movie surface
/movies                    → Today’s Discover (moved from /)
/movies/:movieId           → Existing movie page
/showtimes/:id/seats       → Existing movie seat map (unchanged for reference/E2E)
/admin                     → Existing admin (protect/schedule); sufficient for demo ops
```

**Implementation notes:**

- Move current `DiscoverPage` from `index` to `movies` in `App.tsx`; retarget Header / NotFound /
  Playwright helpers that assume `/` is Discover.
- New visa pages compose `WaitingRoom` / `useProtectedSale` / checkout hooks; prefer a **list of
  slot units** over the cinema `SeatMap` for visa.
- Every visa page footer/banner: independent simulation disclaimer (also expand global footer).
- Visual design: FairShot brand continuity; **do not** imitate embassy/CGI/AIS layouts or seals.

---

## 11. Migration strategy

| Rule | Detail |
|---|---|
| New versions only | Next migration e.g. `V17__visa_demo_seed.sql` — **never edit** V1–V16 |
| Prefer data over DDL | Insert cities/theaters/screens/seats/movies/showtimes/prices; call protect via SQL insert into `admission_queue` **or** document one-time admin protect in runbook |
| DDL only if unavoidable | Avoid for MVP. Do **not** relax seat regex or overlap constraints for the demo |
| Movie sample data | Keep; visa seed is additive so `/movies` still works |
| Benchmark DB | Untouched (`_bench` isolation); visa seed is for the main Compose stack only |

---

## 12. Test strategy

### Already guaranteed (do not weaken)

- Concurrency / fairness ITs in §2.7.
- Payment UNKNOWN / late void tests.
- Playwright FCFS suite + FairShot `fair-sale.spec.ts` against movie routes.
- `benchmarks/sql/check-invariants.sql` on the bench stack.

### New tests for visa MVP (budgeted)

| Layer | Cases |
|---|---|
| Unit | Visa DTO mapping: category/consulate/slot labels; local-time formatting from `time_zone` |
| API IT | `GET /api/visa/*` returns seeded posts/categories/slots; inventory statuses match seat map; 404 for unknown |
| Playwright (2+) | Join waiting room on a protected visa slot → pay SUCCESS → confirmation shows disclaimer; DECLINE then retry books once |
| Regression | Existing movie Playwright still green under `/movies` |

### Not in MVP test scope

- Applicant cancellation, registration, cross-slot single queue, real IDV.

---

## 13. Benchmark preservation

| Artifact | Action |
|---|---|
| `docs/fcfs-baseline-results.md` | **Freeze** — do not edit for visa |
| `benchmarks/results/**` | **Freeze** |
| `benchmarks/k6/*`, `workload/*`, `sql/*`, scripts, `compose.benchmark.yaml` | **Freeze** for visa work |
| Unprotected FCFS semantics | **Freeze** |

**Is the existing benchmark still the controlled evaluation of the shared fairness engine?**  
**Yes.** The FCFS baseline measures the same hold→pay path and inventory locking the visa demo
will call. It is movie-schema-shaped but **policy-comparable**. The planned FCFS vs FairShot
comparison run remains a **separate task** and must not be delayed or altered by visa UI/seed
work.

**Appointment-specific benchmark:** **Later.** Not required to ship the demo. If added later, it
must be a new experiment id with its own seed/plans — never overwrite `20261214-*` FCFS results.

---

## 14. Risks and effort by phase (3-day budget)

Assumptions: one implementer; Docker stack healthy; Approach B; no transactional refactors.

### Day 1 — Seed + façade API + routing shell

| Work | Risk |
|---|---|
| V17 seed: 5 consulates, 3 categories, flat-fee slots, at least one protected drop | Seed overlap with demo showtimes on same screen — use dedicated screens or non-overlapping times |
| `GET /api/visa/categories|consulates|slots|…` read façade | Keep thin; no business rules |
| Move Discover to `/movies`; visa home at `/` | Update Playwright discovery helpers |

### Day 2 — Waiting room + hold + pay on visa surface

| Work | Risk |
|---|---|
| Visa slot page reusing `useProtectedSale` / `WaitingRoom` | Copy/disclaimer only; do not fork queue logic |
| Inventory list (not cinema map) calling same hold API | One-seat protected rule already enforced |
| Checkout/confirmation visa copy + disclaimer | Keep payment scenarios |

### Day 3 — E2E, polish, admin demo path, docs

| Work | Risk |
|---|---|
| Playwright visa flows + movie regression | Port collisions / TTL: use `docker-compose.e2e.yml` for expiry only |
| Document demo script (which admin protects which slot) | Avoid building new admin UI |
| README positioning + privacy statement | Must be unmistakable |

**Cut order if behind:** drop optional visa URL aliases → drop multi-capacity slots (keep capacity 1) → reduce consulates/categories in seed → keep engine untouched at all costs.

### Later (document only — do not plan in detail)

- Applicant registration and real identity verification.
- Applicant-initiated cancellation and refunds.
- Scheduling admin UI beyond existing theater admin.
- Single waiting room spanning all slots in a release day (cross-showtime queue).
- Schema rename / generic inventory engine (Approach C).
- Separate appointment tables (Approach D).
- Appointment-specific benchmark workloads.
- Zero-price appointments (requires CHECK + payment rule changes).
- Eligibility rules by visa category beyond separate catalog rows.
- Movie UI visual refinement.

---

## 15. Privacy and positioning checklist (implementation gate)

Every visa page and confirmation email/outbox payload analogue must include:

> FairShot is an independent engineering demonstration of fair-access reservation technology.
> It is **not** affiliated with the U.S. Department of State, any U.S. embassy or consulate, or
> any official visa scheduling provider. No real appointments are created. Do not enter passport
> numbers, DS-160 confirmation numbers, or other immigration documents — this demo does not
> collect them.

Forbidden: official seals, flag emblems as branding, “cgi.com”/AIS-like layout imitation,
fields for passport/DS-160/A-number.

---

## 16. Summary

| Question | Answer |
|---|---|
| What is reusable unchanged? | Admission, locking, RELEASED/OFFERED, expiry, payment UNKNOWN/void, concurrency tests, benchmarks |
| What is coupled? | Catalog/theater schema, cinema seat constraints, movie APIs/UI, theater-admin framing |
| Recommended approach? | **B** — thin appointment façade + visa UI; transactional core frozen |
| Slot model? | Individual showtimes as clock slots; per-slot queues; flat STANDARD fee |
| Benchmarks? | Preserved; FCFS vs FairShot comparison stays a separate task; no appointment bench now |
| Budget fit? | Three implementation days as phased above; remainder → Later |

**Cinéva (`movie-ticket-booking-system`) is out of scope and must not be modified for this work.**
)
