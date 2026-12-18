# FCFS and FairShot comparison: experiment design

- **Status:** Design fixed in Task 09B on 2026-12-18, **before any FairShot benchmark run and before
  any FCFS run of the extended condition**. The harness is implemented in Task 09B. The comparative
  measurements (Task 09C) have not been made.
- **Related:** [`benchmark-methodology.md`](benchmark-methodology.md) (metrics and controls),
  [`benchmark-environment.md`](benchmark-environment.md) (how to run),
  [`fairness-model.md`](fairness-model.md), [`threat-model.md`](threat-model.md).

## 1. Fixed settings

These are approved values. They are not tuned for this experiment, and they do not differ between
runs.

| Setting | Value | Source |
|---|---|---|
| Registration (opening) window | 60 s, opening at `t0` | methodology §4.1, D3 |
| Outstanding admissions | at most `min(10, AVAILABLE seats)` | D14, D23 |
| Admission TTL / offer TTL / allocator interval | 120 s / 60 s / 1 s | D18, D19, D29 |
| Hold TTL / minimum time left to pay | 15 s / 5 s, both policies | methodology §4.1 |
| Seats / participants / seats per hold | 500 / 2,000 / 1 | methodology §4.1, D30 |
| Runs | 5 per policy, scenario and condition; run *i* uses seed `<scenario>-s<i>` | methodology §2 |

## 2. Two experimental conditions

The conditions are separate experiments. Results are never pooled across them, and both are reported
whatever they show.

### 2.1 Original condition

The Task 04 plans, byte for byte. Humans give up after 60 s in the opening drop and 30 s in the
released-inventory scenario.

**Expected before measuring:** FairShot does badly here. Nobody is admitted until the 60-second
window has closed, and by then most participants have left. Their entries stay in the queue, because
there is no way to leave it, so admissions go to absent customers and each blocks one of ten slots
for 120 seconds. This is a real cost of a registration window when customers will not wait for it.
The condition is kept for that reason.

### 2.2 Extended-session condition

Every participant's patience limit (`sessionMs`) is increased by the same **540 seconds**. Nothing else
in the plan changes: participants, roles, start times, delays, think, retry and refresh ranges,
payment outcomes and per-participant seeds are identical to the original plan with the same seed. A
test enforces this. Because the increase is one constant, everyone who was less patient than someone
else still is, by the same amount, and hoarders still never pay.

| Role | Opening drop, original → extended | Released inventory, original → extended |
|---|---|---|
| Sniper | 90 → 630 s | 55 → 595 s |
| Human | 60 → 600 s | 30 → 570 s |
| Hoarder | 30 → 570 s | 20 → 560 s |
| Filler (setup cohort) | n/a | 20 → 560 s |

**Why 540 seconds.** The condition asks how each policy allocates seats when customers wait long enough
to be served. The limit must therefore cover the longest time FairShot's approved settings can need
to offer every seat once. It is derived from those settings and the plan's slowest human only, not
from any measurement:

| Step | Time |
|---|---|
| Registration window, then at most one allocator interval until the draw | 61 s |
| One admission turn, worst case: allocator 1 s + refresh 6 s + think 1.5 s + three requests at 0.25 s | 9.25 s |
| 500 seats through 10 slots = 50 turns | 462.5 s |
| **All initial seats claimed** | **523.5 s** |
| A hold taken last expires (15 s), and its seat is offered and accepted (one more turn) | 547.75 s |

540 s is 523.5 s rounded up to a whole minute. The least patient participant in any scenario then stays
for 560 s, which also covers the last line. Server response time is not included, so a slow server can
still leave seats unsold. If that happens it is reported, not corrected by changing the limit.

**What the condition does not show.** Real customers may not wait ten minutes. The extended condition
says nothing about whether they would; the original condition shows the result when they do not.
FCFS needs no extra patience, but it runs with the same extended plan so that demand is identical.

## 3. How each policy receives the same demand

Both clients use the same plan and the same code for timing, seat choice and payment. Neither client
branches on a participant's role. The role is only a label on recorded metrics and is never sent to
the server.

| Plan field | FCFS | FairShot |
|---|---|---|
| `startOffsetMs` | First seat map request | Join the queue |
| `refreshMs` | Seat map poll while nothing is available | Queue status poll while waiting |
| `thinkMs` | Before choosing a seat | Before choosing a seat, and before accepting an offer |
| `retryMs` | After a conflict on a hold | After a conflict on join, hold or accept |
| `latencyMs` | Before every request | Before every request |
| `sessionMs` | Give up looking for a seat | Give up waiting for a turn |
| `payThinkMs`, `payments` | Same | Same |

**Unavoidable differences**, which belong to the policies and are part of what is compared:

1. **One turn.** A FairShot entry gives one hold. A participant whose admission or offer expires, or
   whose hold ends without a booking, cannot try again. Both clients make at most one hold per
   participant, so this only matters through expiry.
2. **Waiting replaces racing.** Snipers poll their queue status every 0.5 s, as they poll the seat map
   under FCFS. Under FairShot this earns them a faster reaction once admitted, but not an earlier turn.
3. **Reallocation.** Under FCFS, an expired seat goes to whoever asks next. Under FairShot, it is
   offered to the next entry. The customer is offered one specific seat and cannot choose another.
4. **Absent customers.** FairShot has no endpoint to leave the queue. A participant who gives up stays
   registered, and may still be admitted or offered a seat.
5. **Authenticated polling.** The queue status needs a login, which costs one BCrypt check per poll.
   The seat map that FCFS clients poll is public but returns every seat.
6. **The released-inventory setup cohort is not isolated under FairShot.** Fillers, hoarders and
   contenders all join within the 60-second window, so they are ranked in one draw. Under FCFS the
   setup cohort takes the seats first. Demand is identical; the isolation is not. The contender-only
   share is therefore not a like-for-like measure between policies and is labeled so in the report.

## 4. Randomness

| Source | Controlled by | Reproducible? |
|---|---|---|
| Participants, start times, payments, think times | Run seed, in the plan | Yes, byte for byte |
| The draw, given the entries in arrival order | Draw seed, derived from the run seed | Yes, verified after every run |
| Which participant arrives in which position | Network, scheduling, lock waits | **No** |
| Which of two conflicting requests wins | Database lock order | **No** |

The draw permutes arrival *positions*. Two runs with the same draw seed and the same number of entries
give position *n* the same rank, but a different participant may be in position *n*. Repeating a run
therefore does not repeat its exact winners, which is why each configuration has five runs.

The backend creates its random generator once, at startup. Every run, under **both** policies, starts a
fresh backend with the run's draw seed and then the same 15-second warm-up of the seat map, hold and
payment paths. The warm-up is erased before the run. Queue and offer code is not warmed up, which
can only count against FairShot.
