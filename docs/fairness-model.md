# FairShot fairness model

- **Status:** Specification, approved in the Task 02 brief (2026-12-14). **Nothing in this
  document is implemented yet.** The running code is still Cinéva's first-come-first-served
  (FCFS) booking flow, described in [`architecture.md`](architecture.md).
- **Scope:** the seven-day MVP in [`fairshot-implementation-plan.md`](fairshot-implementation-plan.md).
- **Related:** [`threat-model.md`](threat-model.md), [`benchmark-methodology.md`](benchmark-methodology.md),
  [ADR 0004](decisions/0004-postgresql-admission-and-k6-workloads.md).

This document defines how FairShot decides **who may try to reserve scarce seats, in what
order, and who gets seats that come back**. Where a rule is approved, it is stated as a rule.
Where the design is still open, it is listed in §10 and not presented as decided.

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

## 3. Vocabulary

| Term | Meaning |
|---|---|
| Protected showtime | A showtime that has an admission queue (D1). Showtimes without a queue keep Cinéva's FCFS behavior, which is also the benchmark baseline. |
| Queue entry | One customer's place in one showtime's queue (D2). |
| Opening window | `[opens_at, opens_at + window)`. Entries that join inside it are ranked randomly (D3). |
| Rank | An entry's position in the queue. Opening-window entries are ordered by a random draw; later entries follow in arrival order (D4). |
| Admission | Permission for one entry to create **one** hold, identified by an unpredictable admission ID and valid until `admission_expires_at` (D5). |
| Initial inventory | Seats that have never been held (`AVAILABLE`). |
| Released inventory | Seats whose hold ended without a booking (`RELEASED`), or whose offer expired. |
| Offer | Exclusive, time-limited right of one entry to hold specific released seats (D8). |
| Eligible customer | An entry that is waiting, has not used its turn, and belongs to a customer allowed to hold seats for the showtime (§5.4). |

## 4. Queue and ranking

### 4.1 Joining

- A customer joins a protected showtime's queue once (D2). A second join returns the existing
  entry; the database backstop is `UNIQUE (queue_id, customer_id)`.
- Joining before `opens_at` is refused. Joining is allowed until the showtime closes for holds.
- Each entry records `joined_at` from the injected UTC `Clock` and a database sequence value
  (`arrival_seq`). The sequence breaks ties between entries with the same `joined_at`.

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

### 4.4 Entry states (proposed)

The states below are the proposed shape of the approved rules. The names may change during
implementation; the transitions they encode are what matters.

```mermaid
stateDiagram-v2
    [*] --> WAITING : join
    WAITING --> ADMITTED : admission issued (initial inventory)
    WAITING --> OFFERED : offer of released seats
    ADMITTED --> CONSUMED : hold created (same transaction)
    OFFERED --> CONSUMED : offer accepted, hold created (same transaction)
    ADMITTED --> LAPSED : admission expired unused
    OFFERED --> LAPSED : offer expired unaccepted
    WAITING --> CLOSED : showtime closed or cancelled
    ADMITTED --> CLOSED
    OFFERED --> CLOSED
```

- `CONSUMED` means the entry used its one turn. Whether the resulting hold later becomes a
  booking is recorded on the hold and booking, not by moving the entry again (§7, conflict C6).
- Whether a `LAPSED` entry may return to `WAITING` is an open question (§10, Q3). The MVP
  default is **no**: a lapsed turn is not re-queued.

## 5. Admission

### 5.1 Issuing admissions

- An **allocator** issues admissions to `WAITING` entries in rank order. It runs on a schedule
  (`@Scheduled`, like the existing outbox relay) and may also be triggered after events that
  free capacity. Correctness never depends on when it runs; only liveness does.
- Admissions for initial inventory are issued while `AVAILABLE` seats remain, bounded by a
  configurable number of outstanding admissions (§10, Q1).
- Each admission has:
  - an **admission ID**: a random 128-bit value generated with `SecureRandom` (for example a
    version-4 UUID), distinct from the entry's own id, so knowing an entry id or a past
    admission ID reveals nothing about another; and
  - an **expiry** `admission_expires_at = now + admission_ttl`, from the injected `Clock`.
- An admission is bound to the entry's customer. Presenting another customer's admission ID is
  refused exactly like an unknown ID (no information leak; mirrors the existing 404 policy for
  other customers' holds).

### 5.2 Consuming an admission (D6)

A hold on a protected showtime requires a valid admission ID. In **one transaction**:

1. Lock in the global order (§7).
2. Check that the admission exists, belongs to the caller, is `ADMITTED` and
   `admission_expires_at > now`.
3. Run Cinéva's existing hold rules (all-or-nothing, at most 10 seats, one active hold per
   customer per showtime), restricted to `AVAILABLE` seats (§6.2).
4. Insert the hold, mark the seats `HELD`, and mark the entry `CONSUMED`, linking the hold to
   the entry.

If any step fails, the transaction rolls back and **the admission is not consumed**: the
customer can retry with the same admission ID until it expires (for example after choosing
seats someone else took first). A successful hold and a consumed admission therefore always
appear together, or not at all.

### 5.3 Expiry

An admission past `admission_expires_at` is treated as expired by every decision, whether or
not a writer has marked it (`LAPSED`), the same lazy-expiry rule Cinéva uses for holds. The
allocator marks lapsed admissions and issues the next ones.

### 5.4 Eligibility

An entry is **eligible** for an admission or an offer when all of the following hold at `now`:

- it is `WAITING`;
- its queue's showtime is `SCHEDULED` and still open for holds;
- its customer has no `ACTIVE`, unexpired hold for the showtime; and
- if anti-hoarding cooldowns are implemented (optional), the customer is not in a cooldown.

## 6. Protected release and exclusive offers

### 6.1 New seat states (D8)

`show_seat.status` gains two values. The row-shape `CHECK` constraint is replaced in a new
Flyway migration (V5 is never edited):

| Status | `hold_id`, `hold_expires_at` | `booking_id` | `offer_entry_id`, `offer_expires_at` | Meaning |
|---|---|---|---|---|
| `AVAILABLE` | null | null | null | Initial inventory, never held (or returned when nobody is waiting, §6.4). |
| `HELD` | set | null | null | Held by one hold (unchanged from Cinéva). |
| `BOOKED` | null | set | null | Sold. Permanent (unchanged). |
| `RELEASED` | null | null | null | Came back from a hold or an offer; waits for an offer. |
| `OFFERED` | null | null | set | Exclusively offered to one queue entry until `offer_expires_at`. |

`offer_entry_id` gets a composite foreign key to the queue entry of the **same showtime**,
following the pattern of `show_seat_hold_fk (hold_id, showtime_id)`.

### 6.2 Who may take which seats

| Seat state at `now` | Direct hold with an admission | Accepting an offer | FCFS (unprotected showtime) |
|---|---|---|---|
| `AVAILABLE` | yes | no | yes |
| `HELD`, unexpired | no | no | no |
| `HELD`, expired | **no** (effectively `RELEASED`) | no | yes (Cinéva's lazy takeover, unchanged) |
| `RELEASED` | **no** while any eligible customer is waiting (D7) | no | n/a |
| `OFFERED` to this entry, unexpired | no | yes | n/a |
| `OFFERED`, expired | no (effectively `RELEASED`) | no | n/a |
| `BOOKED` | no | no | no |

Two consequences matter:

- **Lazy takeover is disabled on protected showtimes.** In Cinéva, a seat whose hold expired
  is immediately available to anyone (`ShowSeat.effectiveStatusAt`). On a protected showtime
  that would hand released seats to the fastest client, contradicting D7. An expired `HELD`
  seat there is **effectively `RELEASED`** until the allocator offers it.
- **Liveness depends on the allocator; correctness does not.** Released seats sit idle until
  the allocator runs. Every decision still re-checks expiry against the `Clock` under lock, so
  a late or missing allocator run can delay a seat but never give it to two people.

### 6.3 Making and passing offers (D10)

The allocator, under the global lock order:

1. Marks expired `ACTIVE` holds on the showtime `EXPIRED` and moves their seats to `RELEASED`.
2. Treats expired offers as `RELEASED` and marks their entries `LAPSED`.
3. Offers `RELEASED` seats to the next eligible entry by rank: seats become `OFFERED` with
   `offer_entry_id` and `offer_expires_at = now + offer_ttl`, and the entry becomes `OFFERED`.

An expired offer therefore passes to the next eligible customer on the next allocator run.
How many seats one offer contains is open (§10, Q2).

### 6.4 When nobody is waiting

If no eligible customer is waiting, `RELEASED` seats are returned to `AVAILABLE`, where any
admitted customer may hold them. D7 applies only "while eligible customers are waiting".
Customers who join later are served from `AVAILABLE` through normal admission.

### 6.5 Accepting an offer (D9)

In **one transaction**, under the global lock order:

1. Check the offer: the entry is the caller's, `OFFERED`, and `offer_expires_at > now`; the
   seats are `OFFERED` to this entry.
2. Create the hold with Cinéva's rules (one active hold per customer per showtime,
   all-or-nothing).
3. Move the seats from `OFFERED` to `HELD`, and the entry to `CONSUMED`.

Either all three happen or none. An offer accepted at the same instant the allocator tries to
pass it on is decided by the row locks: whichever transaction locks the entry first wins, and
the other sees the new state after its lock wait.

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

None of the following has been verified in code or tests. They are the cases implementation
must resolve and prove with concurrency tests (plan Day 4). "Proposed resolution" is a design
intent, not a claim that the conflict is solved.

| # | Existing transaction | Conflict | Proposed resolution |
|---|---|---|---|
| C1 | `HoldService.releaseHold` locks `seat_hold` then `show_seat`. | If releasing also offered seats to the next entry, it would lock `queue_entry` after `seat_hold`, inverting levels 3 and 4. | Release only moves seats to `RELEASED` (protected showtimes) and touches no queue rows. The allocator makes offers in its own transaction. |
| C2 | `CheckoutTransactions.confirmCaptured` (TX3) releases an expired hold's seats: `seat_hold` then `show_seat`. | Same inversion if TX3 created offers. It must also stop resetting seats to `AVAILABLE` on protected showtimes. | Same as C1: `RELEASED`, no queue locks in TX3. |
| C3 | `HoldService.createHold` overwrites seats of **other** customers' expired holds without locking those holds (lazy takeover). | On protected showtimes this violates D7. Any new code that locks "the previous owner's hold" after locking its seat would also create a cycle with release and checkout. | Disable takeover on protected showtimes (§6.2). Keep it for FCFS so the baseline is unchanged. |
| C4 | `ShowtimeCancellationService.cancel` locks showtime, all `seat_hold`, then `HELD` seats. | Cancellation must also close the queue and invalidate admissions and offers, and handle `RELEASED` and `OFFERED` seats. Locking the queue and entries must happen between levels 1 and 4. Its refusal policy for live admissions and offers is undecided. | Insert levels 2–3 into cancellation. Policy question Q5. |
| C5 | Hold creation already serializes on the `showtime` row. | Adding the queue row and entry lock to the same path keeps every hold and offer acceptance for one showtime serialized. This is a throughput cost, not a correctness conflict. | Accept for the MVP; measure it in benchmarks (p95 latency). |
| C6 | TX3 converts a hold to a booking. | If TX3 also updated the entry (for example `BOOKED`), it would lock `queue_entry` after `seat_hold`. | TX3 does not touch queue rows. Metrics derive the outcome through `seat_hold.queue_entry_id` and `booking.hold_id`. |
| C7 | The allocator (new) expires holds and makes offers. | It locks entries in rank order, then holds, then seats. Hold creation with an admission and offer acceptance lock one entry, then one hold, then seats. Rank order versus id order is safe only if every multi-entry locker holds the queue row (§7.2 rule 3). | Enforce rule 3; prove with a test racing the allocator against acceptance, release and TX3. |
| C8 | Cinéva readers compute "effective" status: `SeatMapService`, `ShowtimeRepository.findSchedule`, the catalog price query. | They know only `AVAILABLE`/`HELD`/`BOOKED`. New states would be miscounted, and expired `HELD` would show as available on protected showtimes. | Update every reader; add tests for each state on both showtime kinds. |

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
- **Scheduled reconciliation is deferred (D13).** Limitation, inherited from Cinéva
  (failure case F10): an `UNKNOWN` attempt is resolved only when the client polls
  `GET /api/payments/{id}` or replays its key. If nobody does:
  - a captured charge stays captured and is **not** refunded automatically;
  - the attempt stays `UNKNOWN` and continues to block showtime cancellation;
  - the seats are unaffected: the hold expires normally and the seats are reallocated.

  The benchmark must therefore account for `UNKNOWN` outcomes explicitly
  ([`benchmark-methodology.md`](benchmark-methodology.md) §3.3) instead of assuming they settle.

## 9. Invariants

Implementation must keep these true, with a database constraint where one can express it:

1. A seat is never sold twice (`booking_seat UNIQUE (showtime_id, seat_id)`, unchanged).
2. An expired hold is never converted into a booking (unchanged).
3. At most one queue entry per customer per showtime (`UNIQUE`).
4. Ranks within a queue are unique (`UNIQUE`).
5. An `OFFERED` seat has exactly one owning entry and an expiry (row-shape `CHECK`).
6. A hold on a protected showtime is created only together with consuming one admission or one
   offer (same transaction; enforced in the service and checked by tests, since it spans rows).
7. Each admission or offer yields at most one hold (`UNIQUE` link from hold to entry).
8. On a protected showtime, a `RELEASED` or expired seat is never held directly while an
   eligible customer is waiting (service rule, checked by concurrency tests).

## 10. Open questions

| # | Question | MVP default if not decided |
|---|---|---|
| Q1 | How many admissions may be outstanding at once, relative to `AVAILABLE` seats? | A configured cap, the same in every benchmark run. |
| Q2 | How many seats does one offer contain? Can the customer accept a subset? | The seats released together by one hold, up to 10; a subset may be accepted and the rest return to `RELEASED`. |
| Q3 | Does a lapsed entry (admission or offer expired) return to the queue? | No. |
| Q4 | After a hold ends without a booking, does that customer get another turn? | No: one turn per entry. |
| Q5 | Should cancellation be refused while admissions or offers are live, or invalidate them? | Refuse, consistent with Cinéva's live-hold policy. |
| Q6 | Admission and offer TTLs relative to the 8-minute hold TTL. | Configurable, recorded with each benchmark run. |
| Q7 | Should a customer declare party size when joining, so offers match it? | Not in the MVP. |
