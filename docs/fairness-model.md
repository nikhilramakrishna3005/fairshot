# FairShot fairness model

- **Status:** Specification, final for the MVP. Core decisions approved in the Task 02 brief;
  MVP parameters approved in two Task 02 review rounds (all 2026-12-14). Task 05 implemented
  the queue, the draw, admissions and admission-gated holds (D1–D6, D14, D16–D19, D21–D29
  for admissions and offers). Task 06 adds `RELEASED` and `OFFERED`, exclusive one-seat offers,
  and protected release. D30 is a benchmark rule; both policies were measured under it (Task 09C). Unprotected
  showtimes stay first-come-first-served ([`architecture.md`](architecture.md)). Lock-order
  conflicts C1–C4 and C6–C8 in §7.3 are verified by named tests. C5 was measured in Task 09C, which
  also found a new conflict, C9. It is fixed and verified (Task 09C.3).
- **Scope:** the seven-day MVP in [`fairshot-implementation-plan.md`](fairshot-implementation-plan.md).
- **Related:** [`threat-model.md`](threat-model.md), [`benchmark-methodology.md`](benchmark-methodology.md),
  [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

This document defines how FairShot decides **who may try to reserve scarce seats, in what
order, and who gets seats that come back**. Every rule below is approved. In §7.3, C5 is
measured; every other listed conflict names its verifying test.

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
| D1 | **One protected queue per showtime.** A showtime's queue is its **drop**. |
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

### 2.2 MVP parameters (first review round)

| # | Decision |
|---|---|
| D14 | **Outstanding admissions are capped** (see D23 for the full rule); the numeric cap is configurable (`fairshot.admission.max-outstanding`, default 10). |
| D15 | **One seat per exclusive reallocation offer.** |
| D16 | **An expired admission or offer forfeits the entry's queue position** (refined by D24: an admitted entry forfeits only when it has neither a live admission nor a live offer). |
| D17 | **No automatic second turn after an abandoned hold.** A hold that is released or expires without a booking ends that entry's turn. |
| D18 | **Admission TTL: 120 seconds** (`fairshot.admission.ttl`). |
| D19 | **Offer TTL: 60 seconds** (`fairshot.offer.ttl`). |
| D20 | **Party-size declaration is deferred.** |
| D21 | **Cancellation of a protected showtime is rejected** while live admissions, live offers, or any existing Cinéva blocker (bookings, in-flight payments, live holds) remain. |
| D22 | **The `admission` package is approved**, with no circular dependency: `booking` may call `admission`; `admission` never calls `booking` (§5.5). |

### 2.3 MVP parameters (final review round)

| # | Decision |
|---|---|
| D23 | **Outstanding admissions are limited by both the cap and available inventory**, counting admissions already outstanding: the allocator issues at most `min(cap − outstanding, AVAILABLE seats − outstanding)` new admissions, never fewer than zero (§5.1). |
| D24 | **An admitted customer who cannot obtain a seat keeps their original queue priority** and remains eligible for one-seat offers until their admission expires. **An admission and an offer can never both be used**: using either one ends the other in the same transaction (§5.7). |
| D25 | **Protected sales allow one seat per hold.** Unprotected (FCFS) sales keep Cinéva's existing limit of 10 seats per hold. |
| D26 | **`OFFERED` and `RELEASED` seats are never publicly available**: no hold path except accepting an offer can take them, and public seat maps and counts show them as unavailable. |
| D27 | **No rejoining after forfeiture within the same drop.** A forfeited (or consumed) entry cannot be replaced by a new entry in the same showtime's queue. |
| D28 | **First admissions are issued only after the randomized opening-window draw.** |
| D29 | **The allocator (sweeper) runs every second by default**, configurable (`fairshot.allocator.interval`, default `1s`). |
| D30 | **Both benchmark policies use the same one-seat purchasing limit**, so FCFS and FairShot are compared on identical demand ([`benchmark-methodology.md`](benchmark-methodology.md) §2). |

Benchmark infrastructure decisions (BCrypt cost 4 for benchmark-only users, client-side delays,
a seed script, results under `benchmarks/results/`) are recorded in
[`benchmark-methodology.md`](benchmark-methodology.md) §6.

## 3. Vocabulary

| Term | Meaning |
|---|---|
| Protected showtime | A showtime that has an admission queue (D1). Showtimes without a queue keep Cinéva's FCFS behavior, which is also the benchmark baseline. |
| Drop | One protected showtime's sale, governed by its single queue (D1). |
| Queue entry | One customer's place in one showtime's queue (D2). |
| Opening window | `[opens_at, opens_at + window)`. Entries that join inside it are ranked randomly (D3). |
| Rank | An entry's position in the queue. Opening-window entries are ordered by a random draw; later entries follow in arrival order (D4). Rank never changes after it is assigned. |
| Admission | Permission for one entry to create **one one-seat hold** on an `AVAILABLE` seat, identified by an unpredictable admission ID and valid for 120 s (D5, D18, D25). |
| Outstanding admission | An admission that is issued, not consumed, not ended and not expired at `now`. |
| Initial inventory | Seats that have never been held (`AVAILABLE`). |
| Released inventory | Seats whose hold ended without a booking (`RELEASED`), or whose offer expired. |
| Offer | Exclusive right of one entry to hold **one** specific released seat for 60 s (D8, D15, D19). |
| Live offer | An offer whose `offer_expires_at > now`. |
| Eligible customer | An entry that may receive an admission or an offer at `now` (§5.4). |
| Allocator (sweeper) | The scheduled job that runs the draw, issues admissions, expires holds, admissions and offers, and makes offers (D29). |

## 4. Queue and ranking

### 4.1 Joining

- A customer joins a protected showtime's queue once (D2). A second join returns the existing
  entry, whatever its state; the database backstop is `UNIQUE (queue_id, customer_id)`. A
  `FORFEITED` or `CONSUMED` entry is therefore never replaced within the same drop (D27).
- Joining before `opens_at` is refused. Joining is allowed until the showtime closes for holds.
- Each entry records `joined_at` from the injected UTC `Clock` and a database sequence value
  (`arrival_seq`). The sequence breaks ties between entries with the same `joined_at`.
- Joining does not reserve or consume any seat capacity (§5.6).

### 4.2 The draw (opening-window entries)

- Entries with `joined_at < opens_at + window` are in the **opening band**. Their order is
  decided by a single **draw** after the window has closed: each receives a random rank, and
  the ranks are a permutation (`UNIQUE (queue_id, rank)`).
- The draw is performed by the first allocator run at or after `opens_at + window`. **No
  admission is issued for the queue until the draw has completed** (D28). Joining at the first
  millisecond and at the last millisecond of the window are therefore equivalent (D3).
- Randomness comes from an injected random-number generator, in the same way time comes from
  the injected `Clock`:
  - **Production profile:** `SecureRandom`. The draw is unpredictable to clients.
  - **Test and benchmark profiles:** a seeded generator, so a run can be reproduced. The seed
    is recorded with the results. A seeded draw is predictable by design and must never be
    enabled outside tests and benchmarks.
- SQL `random()` is not used: it cannot be seeded per run from the application, and its use
  would not be reproducible.

### 4.3 Later arrivals

- Entries that join at or after `opens_at + window` are in the **late band**, ranked after
  every opening-band entry in `(joined_at, arrival_seq)` order (D4). A late entry receives its
  rank when it joins if the draw has completed, or immediately after the draw otherwise.
- `arrival_seq` reflects the order in which entries obtained a sequence value, not commit
  order. Two late joins committed within microseconds can be ordered either way. This is
  accepted for the MVP and stated rather than hidden.

### 4.4 Entry states

The state names may change during implementation; the transitions they encode are approved.

```mermaid
stateDiagram-v2
    [*] --> WAITING : join
    WAITING --> ADMITTED : admission issued (after the draw)
    WAITING --> OFFERED : one-seat offer of released inventory
    ADMITTED --> CONSUMED : one-seat hold created with the admission or a fallback offer
    OFFERED --> CONSUMED : offer accepted, hold created (same transaction)
    ADMITTED --> FORFEITED : admission expired and no live offer
    OFFERED --> FORFEITED : offer expired unaccepted
    WAITING --> CLOSED : showtime closed or cancelled
    CONSUMED --> [*]
    FORFEITED --> [*]
    CLOSED --> [*]
```

- **`ADMITTED` may also own one live fallback offer** (§5.7). It stays `ADMITTED` until it
  consumes one of them or both have expired.
- **`CONSUMED` is final** (D17). The entry used its one turn. Whether the hold later becomes a
  booking, is released or expires is recorded on the hold and booking, not by moving the entry.
  An abandoned hold does not return the customer to the queue.
- **`FORFEITED` is final** (D16, D27). The customer is not re-queued and cannot rejoin the same
  drop.
- An entry owns at most one admission and at most one offered seat at any time.

## 5. Admission

### 5.1 Issuing admissions (D14, D23, D28)

- The **allocator** runs every second by default (D29). It issues admissions to `WAITING`
  entries in rank order, only after the draw (D28). It may also be triggered after events that
  free capacity. Correctness never depends on when it runs; only liveness does.
- Under the queue-row lock, it counts `outstanding` admissions and stored-`AVAILABLE` seats and
  issues

  ```
  new admissions = max(0, min(cap − outstanding, AVAILABLE seats − outstanding))
  ```

  where `cap` is `fairshot.admission.max-outstanding` (default 10). Because every protected
  hold takes exactly one seat (D25) and only admissions can claim `AVAILABLE` seats, this keeps
  `outstanding ≤ AVAILABLE seats` at all times: every outstanding admission is backed by at
  least one claimable seat.
- Each admission has:
  - an **admission ID**: a random 128-bit value generated with `SecureRandom` (for example a
    version-4 UUID), distinct from the entry's own id, so knowing an entry id or a past
    admission ID reveals nothing about another; and
  - an **expiry** `admission_expires_at = now + 120 s` (D18), from the injected `Clock`.
- An admission is bound to the entry's customer. Presenting another customer's admission ID is
  refused exactly like an unknown ID (no information leak; mirrors the existing 404 policy for
  other customers' holds).

### 5.2 Consuming an admission (D6, D25)

A hold on a protected showtime requires a valid admission ID or a live offer (§6.5). For an
admission, in **one transaction**:

1. Lock in the global order (§7).
2. Check that the admission exists, belongs to the caller, is `ADMITTED` and
   `admission_expires_at > now`.
3. Run Cinéva's existing hold rules (all-or-nothing, one active hold per customer per showtime)
   with **exactly one seat** (D25), restricted to a seat whose **stored** status is `AVAILABLE`
   (§6.2).
4. Insert the hold, mark the seat `HELD`, mark the entry `CONSUMED`, link the hold to the entry,
   and, if the entry also owns a live fallback offer, return that offered seat to `RELEASED`
   (§5.7).

If any step fails, the transaction rolls back and **the admission is not consumed**: the
customer can retry with the same admission ID until it expires (for example after choosing a
seat someone else took first). A successful hold and a consumed admission therefore always
appear together, or not at all.

### 5.3 Expiry

An admission past `admission_expires_at` is treated as expired by every decision, whether or
not a writer has marked it, the same lazy-expiry rule Cinéva uses for holds. The allocator marks
the entry `FORFEITED` when its admission has expired and it has no live offer (D16, D24), which
frees a slot under the cap, and issues the next admissions.

### 5.4 Eligibility

An entry is **eligible** at `now` when all of these hold:

- its queue's showtime is `SCHEDULED` and still open for holds;
- its customer has no `ACTIVE`, unexpired hold for the showtime;
- if anti-hoarding cooldowns are implemented (optional), the customer is not in a cooldown; and
- either:
  - it is `WAITING` (eligible for an admission or an offer), or
  - it is `ADMITTED` with a live admission, owns no offered seat, and **cannot obtain a seat**
    (eligible for a fallback offer only, §5.7).

### 5.5 Package boundary (D22)

| Package | Owns | May call |
|---|---|---|
| `admission` | `admission_queue`, `queue_entry`: joining, the draw, ranks, issuing, validating and consuming admissions, entry state of offers | `theater` (to read showtimes) |
| `booking` | `show_seat` (including `RELEASED` and `OFFERED`), `seat_hold`, the allocator's seat transitions, offer seat state, bookings | `theater`, `payment`, `admission` |

- `admission` never calls `booking`, so there is no cycle. Anything that needs seat state
  (the allocator, hold creation, offer acceptance, cancellation) lives in `booking` and calls
  `admission`'s service methods inside its own transaction.
- `admission` service methods that lock or change entries join the caller's transaction
  (`Propagation.MANDATORY`), as `PaymentAttemptService` does today, so admission state and seat
  state commit together.
- `admission` writes only its own tables; only `booking` changes seat state.

### 5.6 Capacity accounting

| Item | Reserves a specific seat? | Counts against available inventory for issuing admissions (D23)? | Counts toward the cap (D14)? |
|---|---|---|---|
| `WAITING` entry | No | No | No |
| Outstanding admission | No | **Yes, one seat each** | **Yes** |
| Consumed admission | — (its hold reserves the seat) | No | No |
| Live offer | **Yes, one `OFFERED` seat** | No (the seat is not `AVAILABLE`) | No |
| `HELD` seat (unexpired) | Yes | No (not `AVAILABLE`) | — |
| `BOOKED` seat | Yes, permanently | No | — |
| `RELEASED` seat | Not to anyone; waits for an offer | No (not `AVAILABLE`) | — |
| `AVAILABLE` seat | No | Is the inventory admissions are issued against | — |

Consequences:

- Offers and admissions are independent limits: a showtime can have up to
  `min(cap, AVAILABLE seats)` outstanding admissions (default cap 10) and, at the same time, one
  live offer per released seat.
- An `OFFERED` or `RELEASED` seat is never counted as available inventory (D26).
- A `RELEASED` seat returned to `AVAILABLE` (§6.4) raises available inventory, so the next
  allocator run may issue more admissions.

### 5.7 Admitted customers and fallback offers (D24)

- An admitted customer keeps the rank they were admitted with. Ranks never change.
- **"Cannot obtain a seat"** means: at the allocator run, the showtime has no stored-`AVAILABLE`
  seat. Only then is an `ADMITTED` entry eligible for a one-seat offer, ranked by its original
  rank ahead of every lower-ranked `WAITING` entry, until its admission expires.
- With D23 and D25, `outstanding ≤ AVAILABLE seats` holds, so in normal operation every admitted
  customer can obtain a seat, and a customer who loses a race for one seat can retry with
  another. The fallback is a defined rule for any state where the bound does not hold. Tests
  construct that state directly in fixtures, and an occurrence during a benchmark is reported.
- **No simultaneous use.** An entry may own a live admission and a live fallback offer at the
  same time, but can use only one:
  - consuming the admission (§5.2) returns the offered seat to `RELEASED` in the same
    transaction;
  - accepting the offer (§6.5) ends the admission in the same transaction.

  Both paths lock the entry row first (§7.2), so two concurrent requests for one entry are
  serialized and the second sees `CONSUMED`. Cinéva's one-active-hold-per-customer unique index
  is a second backstop.
- The fallback offer has its own 60-second expiry. The entry forfeits only when neither a live
  admission nor a live offer remains.

## 6. Protected release and exclusive offers

**Scope.** Protected release covers temporary holds that expire or that the customer releases before paying, and offers that
expire. A confirmed booking is final: customers cannot cancel one, so no `BOOKED` seat is ever released or reallocated.

### 6.1 New seat states (D8)

`show_seat.status` gains two values. The row-shape `CHECK` constraint is replaced in a new
Flyway migration (V5 is never edited):

| Status | `hold_id`, `hold_expires_at` | `booking_id` | `offer_entry_id`, `offer_expires_at` | Meaning |
|---|---|---|---|---|
| `AVAILABLE` | null | null | null | Initial inventory, never held (or returned when nobody is eligible, §6.4). |
| `HELD` | set | null | null | Held by one hold (unchanged from Cinéva). |
| `BOOKED` | null | set | null | Sold. Permanent (unchanged). |
| `RELEASED` | null | null | null | Came back from a hold or an offer; waits for an offer. Never public (D26). |
| `OFFERED` | null | null | set | Exclusively offered to one queue entry until `offer_expires_at`. Never public (D26). |

`offer_entry_id` gets a composite foreign key to the queue entry of the **same showtime**,
following the pattern of `show_seat_hold_fk (hold_id, showtime_id)`. A partial unique index on
`offer_entry_id WHERE status = 'OFFERED'` enforces one offered seat per entry (D15).

### 6.2 Who may take which seats

| Seat state at `now` | Hold with an admission (protected, 1 seat) | Accepting an offer | FCFS (unprotected, up to 10 seats) |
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
  previous expired hold, that seat becomes `RELEASED`, not `AVAILABLE`.
- Cinéva's lazy takeover remains only for unprotected (FCFS) showtimes.

This rule is stricter than D7 alone requires: it does not depend on evaluating "is anyone
waiting" inside the hold transaction. It is enforced in the service and checked by concurrency
tests; no database constraint can express it because it concerns a transition.

**Public visibility (D26).** Seat maps, the admin schedule's counts and catalog queries report
`RELEASED`, `OFFERED` and expired `HELD` seats on protected showtimes as **unavailable**. The
offer owner may see their own offered seat as "offered to you"; nobody else sees it as available.

**Liveness depends on the allocator; correctness does not.** Released seats sit idle until the
allocator runs (every second by default). Every decision still re-checks expiry against the
`Clock` under lock, so a late or missing allocator run can delay a seat but never give it to two
people.

### 6.3 Making and passing offers (D10, D15, D19)

Each allocator run, under the global lock order:

1. Marks expired `ACTIVE` holds on the showtime `EXPIRED` and moves their seats to `RELEASED`.
2. Treats expired offers' seats as `RELEASED`; marks `OFFERED` entries whose offer expired, and
   `ADMITTED` entries with neither a live admission nor a live offer, `FORFEITED` (D16, D24).
3. Offers each `RELEASED` seat, **one seat per offer**, to the next eligible entry by rank
   (§5.4): the seat becomes `OFFERED` with `offer_entry_id` and `offer_expires_at = now + 60 s`;
   a `WAITING` entry becomes `OFFERED`, and an `ADMITTED` entry stays `ADMITTED` (§5.7).
4. Returns remaining `RELEASED` seats to `AVAILABLE` if no entry is eligible (§6.4).
5. Issues admissions (§5.1).

An expired offer therefore passes to the next eligible customer within one allocator interval.
An `OFFERED` entry whose offer expired loses its place. An `ADMITTED` entry whose fallback offer
expired keeps its place while its admission is live, and forfeits only when neither remains.

### 6.4 When nobody is eligible

If no eligible customer is waiting, the allocator returns `RELEASED` seats to `AVAILABLE`, where
outstanding and future admissions may claim them. D7 applies only "while eligible customers are
waiting", and a seat is never public while it is `RELEASED` (D26); it becomes public only by
this explicit transition. Customers who join later are served from `AVAILABLE` through normal
admission.

### 6.5 Accepting an offer (D9)

In **one transaction**, under the global lock order:

1. Check the offer: the entry is the caller's and is `OFFERED`, or `ADMITTED` with a fallback
   offer; its seat is `OFFERED` to this entry with `offer_expires_at > now`.
2. Create a one-seat hold with Cinéva's rules (one active hold per customer per showtime).
3. Move the seat from `OFFERED` to `HELD`, move the entry to `CONSUMED`, and end the entry's
   admission if it has one (§5.7).

Either all of step 3 happens or none of it. An offer accepted at the same instant the allocator
tries to pass it on is decided by the row locks: whichever transaction locks the entry first
wins, and the other sees the new state after its lock wait.

### 6.6 Cancellation of a protected showtime (D21)

Cancellation is **refused with 409, changing nothing**, while any of these remain:

- confirmed bookings (`SHOWTIME_HAS_BOOKINGS`, existing);
- `PENDING` or `UNKNOWN` payments (`SHOWTIME_HAS_UNRESOLVED_PAYMENTS`, existing);
- effectively active holds (`SHOWTIME_HAS_ACTIVE_HOLDS`, existing);
- outstanding admissions (new code, for example `SHOWTIME_HAS_LIVE_ADMISSIONS`);
- live offers (new code, for example `SHOWTIME_HAS_LIVE_OFFERS`).

Otherwise, in the same transaction: expired holds are marked `EXPIRED`; entries whose admission
or offer expired are marked `FORFEITED`; `WAITING` entries are marked `CLOSED`; `RELEASED`,
expired `HELD` and expired `OFFERED` seats are reset to `AVAILABLE` (the showtime is cancelled,
so they can never be sold); the queue is closed; and the showtime is set `CANCELLED`. Nothing is
deleted. The lock order for this is conflict C4 (§7.3), which is verified.

## 7. Global lock order

### 7.1 Order inherited from Cinéva (showtimes without a queue)

From [`architecture.md`](architecture.md) §5.1:

1. `showtime` row: hold creation and cancellation only.
2. `seat_hold` row(s).
3. `show_seat` rows of one showtime, ordered by `seat_id`.

Every lock wait is bounded by a transaction-local `lock_timeout` (2 s), returning
`409 SEATS_BUSY`.

### 7.2 FairShot order (implemented)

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

**Foreign keys take locks too.** Inserting a row locks the rows it references. So does updating a
row for the second time in one transaction, even if its key columns do not change: PostgreSQL then
checks every foreign key again. A transaction that updates a `show_seat` row twice must therefore
hold the `showtime` row from the start (C9). Today these are the allocator, hold creation, offer
acceptance and cancellation. Joining, releasing, paying and voiding update a seat at most once and
never need the showtime lock
(`AllocatorLockOrderIT.transactionsThatSkipTheShowtimeLockNeverWaitForIt`).

### 7.3 Ordering conflicts with existing transactions

A conflict is marked verified only when the implementation exists and a named test proves it.
C5 is a cost and was measured. C1, C6 and C7 are verified by the named races below.

| # | Existing transaction | Conflict | Proposed resolution (intent) | Status |
|---|---|---|---|---|
| C1 | `HoldService.releaseHold` locks `seat_hold` then `show_seat`. | If releasing also offered seats to the next entry, it would lock `queue_entry` after `seat_hold`, inverting levels 3 and 4. | Release only moves seats to `RELEASED` (protected showtimes) and touches no queue rows. The allocator makes offers in its own transaction. | **Verified** by `ProtectedHoldIT.releasingAProtectedHoldMovesTheSeatToReleasedAndKeepsTheEntryConsumed` and `OfferConcurrencyIT.releasingAProtectedHoldRacesTheAllocatorWithoutLosingTheSeat` |
| C2 | `CheckoutTransactions.confirmCaptured` (TX3) releases an expired hold's seats: `seat_hold` then `show_seat`. | Same inversion if TX3 created offers. It must also stop resetting seats to `AVAILABLE` on protected showtimes. | Same as C1: `RELEASED`, no queue locks in TX3. | **Verified** by `ProtectedHoldIT.aCaptureAfterAProtectedHoldExpiredIsVoidedAndTheSeatIsReleased` and `OfferConcurrencyIT.aLateCaptureRacesReallocationWithoutBookingTheSeat` |
| C3 | `HoldService.createHold` overwrites seats of **other** customers' expired holds without locking those holds (lazy takeover). | On protected showtimes this would let admissions bypass reallocation (§6.2). Any new code that locks "the previous owner's hold" after locking its seat would also create a cycle with release and checkout. | Disable takeover on protected showtimes; admissions claim stored-`AVAILABLE` seats only. Keep takeover for FCFS so the baseline is unchanged. | **Verified** by `ProtectedHoldIT.anExpiredProtectedSeatIsNotClaimableBeforeTheAllocatorRuns` and `OfferConcurrencyIT.admittedCustomersCannotTakeAReleasedSeatFromItsOfferOwner`. FCFS takeover stays covered by `HoldConcurrencyIT`. |
| C4 | `ShowtimeCancellationService.cancel` locks showtime, all `seat_hold`, then `HELD` seats. | Cancellation must also lock the queue and entries (levels 2–3) between the showtime and holds, check live admissions and offers (D21), and lock `RELEASED` and `OFFERED` seats. | Insert levels 2–3 into cancellation; the refusal policy is decided (§6.6). | **Verified** by `OfferAllocationIT.cancellingIsRefusedWhileAnAdmissionOrOfferIsLiveAndProceedsOtherwise` and `OfferConcurrencyIT.cancellationAndAcceptanceDoNotDeadlock` |
| C5 | Hold creation already serializes on the `showtime` row. | Adding the queue row and entry lock to the same path keeps every hold and offer acceptance for one showtime serialized. A throughput cost, not a correctness conflict. | Accept for the MVP; measure p95 latency in benchmarks. | **Measured** (Task 09C, [`comparison-results.md`](comparison-results.md) §4). At the approved settings the admission limit sets the pace, not the locks. The ceiling of the protected hold path is unknown: it never received more than ten holds in one second. |
| C6 | TX3 converts a hold to a booking. | If TX3 also updated the entry (for example `BOOKED`), it would lock `queue_entry` after `seat_hold`. | TX3 does not touch queue rows. Metrics derive the outcome through `seat_hold.queue_entry_id` and `booking.hold_id`. | **Verified** by `OfferConcurrencyIT.aLateCaptureRacesOfferAcceptanceWithoutBookingOrCorruptEntries` (TX3 races an entry-consuming accept) and `OfferConcurrencyIT.aLateCaptureRacesReallocationWithoutBookingTheSeat` |
| C7 | The allocator expires holds and makes offers. | It locks the showtime (since C9), the queue row, entries in id order, then holds, then seats. Offer acceptance also starts with the showtime and the queue, then locks one entry, then one hold, then seats. | Rule 3 is followed. Prove it by racing the allocator against acceptance, release and TX3. | **Verified** by `OfferConcurrencyIT.theAllocatorRacesOfferAcceptanceWithoutDoubleOffers`, `OfferConcurrencyIT.theAllocatorRacesAdmissionConsumptionWhenAFallbackOfferExists`, `OfferConcurrencyIT.concurrentAllocatorsOfferAReleasedSeatOnce`, and `OfferConcurrencyIT.releasingAProtectedHoldRacesTheAllocatorWithoutLosingTheSeat` |
| C8 | Cinéva readers compute "effective" status: `SeatMapService`, `ShowtimeRepository.findSchedule`, the catalog price query. | They know only `AVAILABLE`/`HELD`/`BOOKED`. New states would be miscounted, and expired `HELD`, `RELEASED` and `OFFERED` seats must never show as available on protected showtimes (D26). | The seat map returns the stored status on a protected sale. The admin schedule counts `RELEASED`, `OFFERED` and every protected `HELD` seat as unavailable. | **Verified** by `OfferAllocationIT.aReleasedSeatIsOfferedToTheNextWaitingEntryAndCannotBeHeldDirectly` (the map returns `OFFERED`) and `OfferAllocationIT.protectedUnavailableSeatsCountAsHeldOnTheAdminScheduleAndAreNotAvailableOnTheMap`. The catalog price query reports category totals, not how many seats are free, so it does not show a `RELEASED` or `OFFERED` seat as available. |
| C9 | The allocator expires a hold (or an offer) and offers the same seat in one transaction. | Updating the `show_seat` row twice makes PostgreSQL check its foreign keys again, which takes a key-share lock on `showtime` (level 1) after the queue row (level 2). Holds, offer acceptance and cancellation hold `showtime` and wait for the queue, so they deadlocked with the pass. | The allocator locks `showtime` first, then the queue. It reads the showtime id from the queue row without a lock; that id never changes. | **Verified** by the four deadlock tests in `AllocatorLockOrderIT`, which fail without the new lock. Found in Task 09C, fixed in Task 09C.3. The Task 09C measurements describe the version before the fix ([`comparison-results.md`](comparison-results.md) §4.3). |

## 8. Payments (D11–D13)

FairShot does not change the checkout flow ([`architecture.md`](architecture.md) §6):

- Idempotency keys, at most three attempts per hold, the in-flight guard, the ledger fence for
  stale `PENDING` attempts, and "provider never called inside a transaction" all stay.
- **An expired hold is never converted.** If a capture arrives after the hold expired, TX3
  refuses and the capture is voided. This is what makes reallocation safe: a seat offered to
  the next customer cannot also be booked by the previous one.
- **No grace period (D12).** A hold with a `PENDING` or `UNKNOWN` payment still expires at
  `expires_at`, and its seat can be offered to the next customer. The cost is more voided
  captures when payments are slow. The benchmark reports the void count so this cost is visible.
- **No second turn (D17).** A customer whose hold expired while a payment was in flight does not
  get back in the queue, even though the capture is voided.
- **Scheduled reconciliation is deferred (D13).** Limitation, inherited from Cinéva
  (failure case F10): an `UNKNOWN` attempt is resolved only when the client polls
  `GET /api/payments/{id}` or replays its key. If nobody does:
  - a captured charge stays captured and is **not** refunded automatically;
  - the attempt stays `UNKNOWN` and continues to block showtime cancellation (§6.6);
  - the seat is unaffected: the hold expires normally and the seat is reallocated.

  The benchmark must therefore account for `UNKNOWN` outcomes explicitly
  ([`benchmark-methodology.md`](benchmark-methodology.md) §3.3) instead of assuming they settle.

## 9. Invariants

Implementation must keep these true, with a database constraint where one can express it:

1. A seat is never sold twice (`booking_seat UNIQUE (showtime_id, seat_id)`, unchanged).
2. An expired hold is never converted into a booking (unchanged).
3. At most one queue entry per customer per showtime, ever (`UNIQUE`; D2, D27).
4. Ranks within a queue are unique and assigned only after the draw (`UNIQUE`; D28).
5. An `OFFERED` seat has exactly one owning entry and an expiry (row-shape `CHECK`); an entry
   owns at most one `OFFERED` seat (partial `UNIQUE`).
6. A hold on a protected showtime is created only together with consuming one admission or one
   offer (same transaction; service rule checked by tests, since it spans rows).
7. Each entry yields at most one hold (`UNIQUE` link from hold to entry), so an admission and an
   offer can never both be used (D24).
8. A hold on a protected showtime contains exactly one seat; a hold created with an admission
   claims only a seat whose stored status was `AVAILABLE` (service rules checked by tests).
9. `outstanding admissions ≤ min(cap, AVAILABLE seats)` per showtime after every allocator run
   and every hold (checked under the queue lock; tests).
10. `RELEASED` and `OFFERED` seats are never reported or accepted as available outside the offer
    path (D26; tests on every reader and hold path).

## 10. Decision log for earlier ambiguities

Every ambiguity raised in review is now decided. No open fairness ambiguity remains for the MVP.

| Former question | Decision |
|---|---|
| A1 Bound admissions by available seats? | Yes, counting outstanding admissions (D23). |
| A2 Offers to admitted customers without a seat? | Yes, by original rank, until the admission expires; never both used (D24, §5.7). |
| A3 Seats per protected hold? | One (D25). FCFS keeps 10. |
| A4 Do `OFFERED` seats count as available? | No; `OFFERED` and `RELEASED` are never available (D26). |
| A5 Rejoin after forfeiture? | No, within the same drop (D27). |
| A6 When are first admissions issued? | After the draw (D28). |
| A7 Allocator interval? | 1 s default, configurable (D29). |
