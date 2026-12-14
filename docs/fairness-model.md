# FairShot fairness model

- **Status:** Specification. Core decisions approved in the Task 02 brief (2026-12-14); MVP
  parameters approved in the Task 02 review (2026-12-14). **Nothing in this document is
  implemented yet.** The running code is still Cinéva's first-come-first-served (FCFS) booking
  flow, described in [`architecture.md`](architecture.md).
- **Scope:** the seven-day MVP in [`fairshot-implementation-plan.md`](fairshot-implementation-plan.md).
- **Related:** [`threat-model.md`](threat-model.md), [`benchmark-methodology.md`](benchmark-methodology.md),
  [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

This document defines how FairShot decides **who may try to reserve scarce seats, in what
order, and who gets seats that come back**. Approved rules are stated as rules. What is still
ambiguous is listed in §10 and not presented as decided.

## 1. Problem

In Cinéva, as in most booking systems, the first request to lock a seat wins it. When demand
far exceeds supply, that turns a reservation into a speed contest:

- Clients with lower network latency, scripted retries or many parallel connections win the
  initial inventory.
- Seats released later (a hold expires or is cancelled) become available at an instant nobody
  is told about. Whoever polls most often wins them again.
- Holding seats costs nothing, so seats can be held without intent to pay, then released.

FairShot keeps Cinéva's correctness guarantees (no seat sold twice, an expired hold never
converts, payment idempotency) and changes **allocation**: arrival speed inside an opening
window stops mattering, and released seats go to a specific next person instead of the fastest
poller.

## 2. Approved decisions

### 2.1 Core decisions (Task 02 brief)

| # | Decision |
|---|---|
| D1 | **One protected queue per showtime.** |
| D2 | **One queue entry per eligible identity** (per customer account, under the identity assumption in [`threat-model.md`](threat-model.md) §3). |
| D3 | **Randomized ranking** for everyone who joins within the queue's opening window. |
| D4 | **Later arrivals are ordered by arrival time**, after every opening-window entry. |
| D5 | **PostgreSQL-backed admission** with a **time-limited, unpredictable admission ID**. |
| D6 | **An admission is consumed only when a hold succeeds**, in the same transaction as the hold. |
| D7 | **Released inventory is inaccessible to direct hold requests** while eligible customers are waiting. |
| D8 | **`show_seat` gains `RELEASED` and `OFFERED` states**, with offer ownership and offer expiry. |
| D9 | **Accepting an offer, creating its hold and updating queue state are one atomic transaction.** |
| D10 | **An expired offer passes to the next eligible customer.** |
| D11 | **Existing payment idempotency and late-capture void behavior are preserved.** |
| D12 | **No payment grace period in the MVP.** A hold's expiry is not extended because a payment is in flight. |
| D13 | **Scheduled payment reconciliation is deferred**; its limitation is documented in §8. |

### 2.2 MVP parameters (Task 02 review)

| # | Decision |
|---|---|
| D14 | **At most 10 outstanding admissions per showtime**, configurable (`fairshot.admission.max-outstanding`, default 10). |
| D15 | **One seat per exclusive reallocation offer.** |
| D16 | **An expired admission or an expired offer forfeits the entry's queue position.** The entry is not re-queued. |
| D17 | **No automatic second turn after an abandoned hold.** A hold that is released or expires without a booking ends that entry's turn. |
| D18 | **Admission TTL: 120 seconds** (`fairshot.admission.ttl`). |
| D19 | **Offer TTL: 60 seconds** (`fairshot.offer.ttl`). |
| D20 | **Party-size declaration is deferred.** Entries do not declare how many seats they want. |
| D21 | **Cancellation of a protected showtime is rejected** while live admissions, live offers, or any existing Cinéva blocker (bookings, in-flight payments, live holds) remain. |
| D22 | **The `admission` package is approved**, with no circular dependency: `booking` may call `admission`; `admission` never calls `booking` (§5.5). |

Benchmark decisions approved in the same review (BCrypt cost 4 for benchmark-only users,
client-side delays, a seed script, results under `benchmarks/results/`) are recorded in
[`benchmark-methodology.md`](benchmark-methodology.md) §6.

## 3. Vocabulary

| Term | Meaning |
|---|---|
| Protected showtime | A showtime that has an admission queue (D1). Showtimes without a queue keep Cinéva's FCFS behavior, which is also the benchmark baseline. |
| Queue entry | One customer's place in one showtime's queue (D2). |
| Opening window | `[opens_at, opens_at + window)`. Entries that join inside it are ranked randomly (D3). |
| Rank | An entry's position in the queue. Opening-window entries are ordered by a random draw; later entries follow in arrival order (D4). |
| Admission | Permission for one entry to create **one** hold on `AVAILABLE` seats, identified by an unpredictable admission ID and valid for 120 s (D5, D18). |
| Outstanding admission | An admission that is issued, not consumed, and not expired at `now`. |
| Initial inventory | Seats that have never been held (`AVAILABLE`). |
| Released inventory | Seats whose hold ended without a booking (`RELEASED`), or whose offer expired. |
| Offer | Exclusive right of one entry to hold **one** specific released seat for 60 s (D8, D15, D19). |
| Live offer | An offer whose `offer_expires_at > now`. |
| Eligible customer | An entry that may receive an admission or an offer at `now` (§5.4). |

## 4. Queue and ranking

### 4.1 Joining

- A customer joins a protected showtime's queue once (D2). A second join returns the existing
  entry; the database backstop is `UNIQUE (queue_id, customer_id)`.
- Joining before `opens_at` is refused. Joining is allowed until the showtime closes for holds.
- Each entry records `joined_at` from the injected UTC `Clock` and a database sequence value
  (`arrival_seq`). The sequence breaks ties between entries with the same `joined_at`.
- Joining does not reserve or consume any seat capacity (§5.6).

### 4.2 The draw (opening-window entries)

- Entries with `joined_at < opens_at + window` are in the **opening band**. Their order is
  decided by a single **draw** once the window has closed: each receives a random rank, and
  the ranks are a permutation (`UNIQUE (queue_id, rank)`).
- Until the draw, no opening-band entry is admitted. Joining at the first millisecond and at
  the last millisecond of the window are therefore equivalent (D3).
- Randomness comes from an injected random-number generator, in the same way time comes from
  the injected `Clock`:
  - **Production profile:** `SecureRandom`. The draw is unpredictable to clients.
  - **Test and benchmark profiles:** a seeded generator, so a run can be reproduced. The seed
    is recorded with the results. A seeded draw is predictable by design and must never be
    enabled outside tests and benchmarks.
- SQL `random()` is not used: it cannot be seeded per run from the application, and its use
  would not be reproducible.

### 4.3 Later arrivals

- Entries that join at or after `opens_at + window` are in the **late band**, ordered by
  `(joined_at, arrival_seq)` (D4). Every late-band entry ranks after every opening-band entry.
- `arrival_seq` reflects the order in which entries obtained a sequence value, not commit
  order. Two late joins committed within microseconds can be ordered either way. This is
  accepted for the MVP and stated rather than hidden.

### 4.4 Entry states

The state names may change during implementation; the transitions they encode are approved.

```mermaid
stateDiagram-v2
    [*] --> WAITING : join
    WAITING --> ADMITTED : admission issued (initial inventory)
    WAITING --> OFFERED : one-seat offer of released inventory
    ADMITTED --> CONSUMED : hold created (same transaction)
    OFFERED --> CONSUMED : offer accepted, hold created (same transaction)
    ADMITTED --> FORFEITED : admission expired unused (D16)
    OFFERED --> FORFEITED : offer expired unaccepted (D16)
    WAITING --> CLOSED : showtime closed or cancelled
    CONSUMED --> [*]
    FORFEITED --> [*]
    CLOSED --> [*]
```

- **`CONSUMED` is final** (D17). The entry used its one turn. Whether the hold later becomes a
  booking, is released or expires is recorded on the hold and booking, not by moving the entry.
  An abandoned hold does not return the customer to the queue.
- **`FORFEITED` is final** (D16). An expired admission or offer loses its queue position; the
  customer is not re-queued automatically. Whether the customer may join again with a new entry
  is ambiguity A5 (§10); `UNIQUE (queue_id, customer_id)` currently prevents it.
- An entry holds at most one admission or one offer at a time.

## 5. Admission

### 5.1 Issuing admissions

- An **allocator** issues admissions to `WAITING` entries in rank order. It runs on a schedule
  (`@Scheduled`, like the existing outbox relay) and may also be triggered after events that
  free capacity. Correctness never depends on when it runs; only liveness does.
- **Cap (D14):** the number of outstanding admissions for a showtime never exceeds
  `fairshot.admission.max-outstanding` (default 10). The allocator counts outstanding
  admissions under the queue-row lock before issuing more.
- **Precondition:** admissions are issued only while the showtime has at least one
  `AVAILABLE` seat (§5.6).
- Each admission has:
  - an **admission ID**: a random 128-bit value generated with `SecureRandom` (for example a
    version-4 UUID), distinct from the entry's own id, so knowing an entry id or a past
    admission ID reveals nothing about another; and
  - an **expiry** `admission_expires_at = now + 120 s` (D18), from the injected `Clock`.
- An admission is bound to the entry's customer. Presenting another customer's admission ID is
  refused exactly like an unknown ID (no information leak; mirrors the existing 404 policy for
  other customers' holds).

### 5.2 Consuming an admission (D6)

A hold on a protected showtime requires a valid admission ID or a live offer (§6.5). For an
admission, in **one transaction**:

1. Lock in the global order (§7).
2. Check that the admission exists, belongs to the caller, is `ADMITTED` and
   `admission_expires_at > now`.
3. Run Cinéva's existing hold rules (all-or-nothing, at most 10 seats, one active hold per
   customer per showtime), restricted to seats whose **stored** status is `AVAILABLE` (§6.2).
4. Insert the hold, mark the seats `HELD`, and mark the entry `CONSUMED`, linking the hold to
   the entry.

If any step fails, the transaction rolls back and **the admission is not consumed**: the
customer can retry with the same admission ID until it expires (for example after choosing
seats someone else took first). A successful hold and a consumed admission therefore always
appear together, or not at all.

### 5.3 Expiry

An admission past `admission_expires_at` is treated as expired by every decision, whether or
not a writer has marked it, the same lazy-expiry rule Cinéva uses for holds. The allocator marks
the entry `FORFEITED` (D16), which frees a slot under the cap, and issues the next admission.

### 5.4 Eligibility

An entry is **eligible** for an admission or an offer when all of the following hold at `now`:

- it is `WAITING` (so it has never been admitted, offered, consumed or forfeited);
- its queue's showtime is `SCHEDULED` and still open for holds;
- its customer has no `ACTIVE`, unexpired hold for the showtime; and
- if anti-hoarding cooldowns are implemented (optional), the customer is not in a cooldown.

Whether an `ADMITTED` entry that found no seats should also be eligible for offers is
ambiguity A2 (§10).

### 5.5 Package boundary (D22)

| Package | Owns | May call |
|---|---|---|
| `admission` | `admission_queue`, `queue_entry`: joining, the draw, ranks, issuing, validating and consuming admissions and offers' entry state | `theater` (to read showtimes) |
| `booking` | `show_seat` (including `RELEASED` and `OFFERED`), `seat_hold`, the allocator's seat transitions, offer seat state, bookings | `theater`, `payment`, `admission` |

- `admission` never calls `booking`, so there is no cycle. Anything that needs seat state
  (the allocator, hold creation, offer acceptance, cancellation) lives in `booking` and calls
  `admission`'s service methods inside its own transaction.
- `admission` service methods that lock or change entries join the caller's transaction
  (`Propagation.MANDATORY`), as `PaymentAttemptService` does today, so admission state and seat
  state commit together.
- `admission` writes only its own tables; only `booking` changes seat state.

### 5.6 Capacity accounting

What counts toward capacity, and toward which limit:

| Item | Reserves seats? | Counts toward the admission cap (D14)? | Notes |
|---|---|---|---|
| `WAITING` entry | No | No | Joining is unlimited; entries are not capacity. |
| Outstanding admission | **No** | **Yes** | Permission to try, not a reservation. An admitted customer can still find no seats (`SEATS_UNAVAILABLE`). |
| Consumed admission | — | No | The resulting hold reserves its seats. |
| Live offer | **Yes**, exactly one seat (`OFFERED`) | **No** | Offers are bounded by released seats: one offer per released seat. |
| `HELD` seat (unexpired) | Yes | — | As in Cinéva. |
| `BOOKED` seat | Yes, permanently | — | As in Cinéva. |
| `RELEASED` seat | Yes, until offered or returned to `AVAILABLE` | — | Not holdable directly (§6.2). |
| `AVAILABLE` seat | No | — | The only seats an admission can claim. |

Consequences, stated so they are not mistaken for guarantees:

- Because admissions do not reserve seats and one hold may take up to 10 seats, up to 10
  outstanding admissions can compete for fewer remaining `AVAILABLE` seats. The loser keeps its
  admission until it expires, then forfeits. Whether to also bound outstanding admissions by
  the number of `AVAILABLE` seats is ambiguity A1 (§10).
- Offers and admissions are independent limits: a showtime can have 10 outstanding admissions
  and, at the same time, one live offer per released seat.

## 6. Protected release and exclusive offers

### 6.1 New seat states (D8)

`show_seat.status` gains two values. The row-shape `CHECK` constraint is replaced in a new
Flyway migration (V5 is never edited):

| Status | `hold_id`, `hold_expires_at` | `booking_id` | `offer_entry_id`, `offer_expires_at` | Meaning |
|---|---|---|---|---|
| `AVAILABLE` | null | null | null | Initial inventory, never held (or returned when nobody is eligible, §6.4). |
| `HELD` | set | null | null | Held by one hold (unchanged from Cinéva). |
| `BOOKED` | null | set | null | Sold. Permanent (unchanged). |
| `RELEASED` | null | null | null | Came back from a hold or an offer; waits for an offer. |
| `OFFERED` | null | null | set | Exclusively offered to one queue entry until `offer_expires_at`. |

`offer_entry_id` gets a composite foreign key to the queue entry of the **same showtime**,
following the pattern of `show_seat_hold_fk (hold_id, showtime_id)`. A partial unique index on
`offer_entry_id WHERE status = 'OFFERED'` enforces one offered seat per entry (D15).

### 6.2 Who may take which seats

| Seat state at `now` | Hold with an admission | Accepting an offer | FCFS (unprotected showtime) |
|---|---|---|---|
| `AVAILABLE` | yes | no | yes |
| `HELD`, unexpired | no | no | no |
| `HELD`, expired | **no** | no | yes (Cinéva's lazy takeover, unchanged) |
| `RELEASED` | **no** | no | n/a |
| `OFFERED` to this entry, unexpired | no | yes | n/a |
| `OFFERED`, expired, or to another entry | no | no | n/a |
| `BOOKED` | no | no | no |

**Outstanding admissions cannot bypass exclusive reallocation.** On a protected showtime:

- An admission can claim a seat only if its **stored** status is `AVAILABLE`. The check is on
  the locked row's stored `status`, not on Cinéva's "effective" status
  (`ShowSeat.effectiveStatusAt`, which treats an expired `HELD` seat as available).
- An expired `HELD` seat, a `RELEASED` seat and any `OFFERED` seat (expired or not) are refused
  with `SEATS_UNAVAILABLE`, **whether or not anyone is waiting**. Such a seat becomes claimable
  by an admission only after the allocator has explicitly moved it back to `AVAILABLE` (§6.4).
- The same applies to a customer's own stale hold: when hold creation expires the customer's
  previous expired hold, those seats become `RELEASED`, not `AVAILABLE`.
- Cinéva's lazy takeover remains only for unprotected (FCFS) showtimes.

This rule is stricter than D7 alone requires: it does not depend on evaluating "is anyone
waiting" inside the hold transaction, which would need queue reads the hold path should not
depend on. It is enforced in the service and checked by concurrency tests; no database
constraint can express it because it concerns a transition.

**Liveness depends on the allocator; correctness does not.** Released seats sit idle until the
allocator runs. Every decision still re-checks expiry against the `Clock` under lock, so a late
or missing allocator run can delay a seat but never give it to two people.

### 6.3 Making and passing offers (D10, D15, D19)

The allocator, under the global lock order:

1. Marks expired `ACTIVE` holds on the showtime `EXPIRED` and moves their seats to `RELEASED`.
2. Treats expired offers' seats as `RELEASED` and marks their entries `FORFEITED` (D16).
3. Offers each `RELEASED` seat, **one seat per offer**, to the next eligible entry by rank:
   the seat becomes `OFFERED` with `offer_entry_id` and `offer_expires_at = now + 60 s`, and the
   entry becomes `OFFERED`.

An expired offer therefore passes to the next eligible customer on the next allocator run, and
the customer whose offer expired loses their place.

Because party size is deferred (D20), a customer who wanted several seats can receive only one
seat through an offer. This is an accepted MVP limitation.

### 6.4 When nobody is eligible

If no eligible customer is waiting, the allocator returns `RELEASED` seats to `AVAILABLE`, where
outstanding admissions may claim them. D7 applies only "while eligible customers are waiting".
Customers who join later are served from `AVAILABLE` through normal admission.

### 6.5 Accepting an offer (D9)

In **one transaction**, under the global lock order:

1. Check the offer: the entry is the caller's and `OFFERED`; its seat is `OFFERED` to this entry
   with `offer_expires_at > now`.
2. Create a one-seat hold with Cinéva's rules (one active hold per customer per showtime).
3. Move the seat from `OFFERED` to `HELD`, and the entry to `CONSUMED`.

Either all three happen or none. An offer accepted at the same instant the allocator tries to
pass it on is decided by the row locks: whichever transaction locks the entry first wins, and
the other sees the new state after its lock wait.

### 6.6 Cancellation of a protected showtime (D21)

Cancellation is **refused with 409, changing nothing**, while any of these remain:

- confirmed bookings (`SHOWTIME_HAS_BOOKINGS`, existing);
- `PENDING` or `UNKNOWN` payments (`SHOWTIME_HAS_UNRESOLVED_PAYMENTS`, existing);
- effectively active holds (`SHOWTIME_HAS_ACTIVE_HOLDS`, existing);
- outstanding admissions (new code, for example `SHOWTIME_HAS_LIVE_ADMISSIONS`);
- live offers (new code, for example `SHOWTIME_HAS_LIVE_OFFERS`).

Otherwise, in the same transaction: expired holds are marked `EXPIRED`; expired admissions and
offers are marked `FORFEITED`; `WAITING` entries are marked `CLOSED`; `RELEASED`, expired `HELD`
and expired `OFFERED` seats are reset to `AVAILABLE`; the queue is closed; and the showtime is
set `CANCELLED`. Nothing is deleted. The lock order for this is conflict C4 (§7.3), which is
unverified.

## 7. Global lock order

### 7.1 Current order (Cinéva, implemented and tested)

From [`architecture.md`](architecture.md) §5.1:

1. `showtime` row: hold creation and cancellation only.
2. `seat_hold` row(s).
3. `show_seat` rows of one showtime, ordered by `seat_id`.

Every lock wait is bounded by a transaction-local `lock_timeout` (2 s), returning
`409 SEATS_BUSY`.

### 7.2 Proposed FairShot order

1. `showtime` row (`FOR UPDATE`)
2. `admission_queue` row of that showtime
3. `queue_entry` rows, ordered by `id`. **Any transaction that locks more than one entry must
   already hold the queue row**, so the allocator can lock entries in rank order without
   deadlocking against another multi-entry locker.
4. `seat_hold` rows, ordered by `id`
5. `show_seat` rows of one showtime, ordered by `seat_id`
6. `payment_attempt` rows are only changed after their `seat_hold` lock (unchanged from
   Cinéva: the hold lock serializes all payment activity for that hold).

A transaction may skip levels but must never lock a lower-numbered level after a
higher-numbered one.

### 7.3 Ordering conflicts with existing transactions

**All eight conflicts are unresolved.** None has been verified in code or tests. The proposed
resolutions are design intent only. A conflict may be marked resolved only when the
implementation exists and a concurrency test proves it (plan Day 4); the test must be named in
this table when that happens.

| # | Existing transaction | Conflict | Proposed resolution (intent) | Status |
|---|---|---|---|---|
| C1 | `HoldService.releaseHold` locks `seat_hold` then `show_seat`. | If releasing also offered seats to the next entry, it would lock `queue_entry` after `seat_hold`, inverting levels 3 and 4. | Release only moves seats to `RELEASED` (protected showtimes) and touches no queue rows. The allocator makes offers in its own transaction. | **Unresolved, unverified** |
| C2 | `CheckoutTransactions.confirmCaptured` (TX3) releases an expired hold's seats: `seat_hold` then `show_seat`. | Same inversion if TX3 created offers. It must also stop resetting seats to `AVAILABLE` on protected showtimes. | Same as C1: `RELEASED`, no queue locks in TX3. | **Unresolved, unverified** |
| C3 | `HoldService.createHold` overwrites seats of **other** customers' expired holds without locking those holds (lazy takeover). | On protected showtimes this would let admissions bypass reallocation (§6.2). Any new code that locks "the previous owner's hold" after locking its seat would also create a cycle with release and checkout. | Disable takeover on protected showtimes; admissions claim stored-`AVAILABLE` seats only. Keep takeover for FCFS so the baseline is unchanged. | **Unresolved, unverified** |
| C4 | `ShowtimeCancellationService.cancel` locks showtime, all `seat_hold`, then `HELD` seats. | Cancellation must also lock the queue and entries (levels 2–3) between the showtime and holds, check live admissions and offers (D21), and lock `RELEASED` and `OFFERED` seats. | Insert levels 2–3 into cancellation; the refusal policy is decided (§6.6), the ordering is not proven. | **Unresolved, unverified** |
| C5 | Hold creation already serializes on the `showtime` row. | Adding the queue row and entry lock to the same path keeps every hold and offer acceptance for one showtime serialized. A throughput cost, not a correctness conflict. | Accept for the MVP; measure p95 latency in benchmarks. | **Unresolved, unverified** |
| C6 | TX3 converts a hold to a booking. | If TX3 also updated the entry (for example `BOOKED`), it would lock `queue_entry` after `seat_hold`. | TX3 does not touch queue rows. Metrics derive the outcome through `seat_hold.queue_entry_id` and `booking.hold_id`. | **Unresolved, unverified** |
| C7 | The allocator (new) expires holds and makes offers. | It locks entries in rank order, then holds, then seats. Hold creation with an admission and offer acceptance lock one entry, then one hold, then seats. Rank order versus id order is safe only if every multi-entry locker holds the queue row (§7.2 rule 3). | Enforce rule 3; prove with a test racing the allocator against acceptance, release and TX3. | **Unresolved, unverified** |
| C8 | Cinéva readers compute "effective" status: `SeatMapService`, `ShowtimeRepository.findSchedule`, the catalog price query. | They know only `AVAILABLE`/`HELD`/`BOOKED`. New states would be miscounted, and expired `HELD` would show as available on protected showtimes. | Update every reader; test each state on both showtime kinds. | **Unresolved, unverified** |

## 8. Payments (D11–D13)

FairShot does not change the checkout flow ([`architecture.md`](architecture.md) §6):

- Idempotency keys, at most three attempts per hold, the in-flight guard, the ledger fence for
  stale `PENDING` attempts, and "provider never called inside a transaction" all stay.
- **An expired hold is never converted.** If a capture arrives after the hold expired, TX3
  refuses and the capture is voided. This is what makes reallocation safe: a seat offered to
  the next customer cannot also be booked by the previous one.
- **No grace period (D12).** A hold with a `PENDING` or `UNKNOWN` payment still expires at
  `expires_at`, and its seats can be offered to the next customer. The cost is more voided
  captures when payments are slow. The benchmark reports the void count so this cost is visible.
- **No second turn (D17).** A customer whose hold expired while a payment was in flight does not
  get back in the queue, even though the capture is voided.
- **Scheduled reconciliation is deferred (D13).** Limitation, inherited from Cinéva
  (failure case F10): an `UNKNOWN` attempt is resolved only when the client polls
  `GET /api/payments/{id}` or replays its key. If nobody does:
  - a captured charge stays captured and is **not** refunded automatically;
  - the attempt stays `UNKNOWN` and continues to block showtime cancellation (§6.6);
  - the seats are unaffected: the hold expires normally and the seats are reallocated.

  The benchmark must therefore account for `UNKNOWN` outcomes explicitly
  ([`benchmark-methodology.md`](benchmark-methodology.md) §3.3) instead of assuming they settle.

## 9. Invariants

Implementation must keep these true, with a database constraint where one can express it:

1. A seat is never sold twice (`booking_seat UNIQUE (showtime_id, seat_id)`, unchanged).
2. An expired hold is never converted into a booking (unchanged).
3. At most one queue entry per customer per showtime (`UNIQUE`).
4. Ranks within a queue are unique (`UNIQUE`).
5. An `OFFERED` seat has exactly one owning entry and an expiry (row-shape `CHECK`); an entry
   owns at most one `OFFERED` seat (partial `UNIQUE`).
6. A hold on a protected showtime is created only together with consuming one admission or one
   offer (same transaction; service rule checked by tests, since it spans rows).
7. Each admission or offer yields at most one hold (`UNIQUE` link from hold to entry).
8. On a protected showtime, a hold created with an admission contains only seats whose stored
   status was `AVAILABLE` (service rule checked by concurrency tests).
9. Outstanding admissions per showtime never exceed the configured cap (checked under the queue
   lock; tests).

## 10. Remaining ambiguities

These are not decided. Each has a proposed default that implementation will use unless the
owner decides otherwise before the relevant plan day; the default must be recorded as a decision
when chosen.

| # | Ambiguity | Proposed default |
|---|---|---|
| A1 | Should outstanding admissions also be bounded by the number of `AVAILABLE` seats (`min(cap, available seats)`), so 10 customers are not admitted for 2 seats? | Yes: issue only while `outstanding < min(cap, AVAILABLE seat count)`. |
| A2 | An `ADMITTED` entry that found no `AVAILABLE` seats ranks above `WAITING` entries. Should it be eligible for one-seat offers before them? | No for the MVP: offers go to `WAITING` entries only; the admitted entry forfeits at expiry. This can disadvantage higher-ranked customers and is measured. |
| A3 | Admission holds keep Cinéva's limit of 10 seats per hold. Should protected showtimes use a lower per-customer limit? | Keep 10, recorded with each benchmark run. |
| A4 | Does an `OFFERED` seat count toward the admission precondition "at least one `AVAILABLE` seat"? | No: only stored `AVAILABLE` seats count. |
| A5 | May a customer whose entry is `FORFEITED` or `CONSUMED` join again with a new entry? | No: `UNIQUE (queue_id, customer_id)` prevents it. |
| A6 | Are the draw and the first admissions run by the allocator's schedule or immediately when the window closes? | The allocator's next run; the delay is bounded by its interval and measured. |
| A7 | Allocator interval. | Configurable, identical in every benchmark run. |
