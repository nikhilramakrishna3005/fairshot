# FCFS and FairShot comparison: experiment design

- **Status:** Design fixed in Task 09B on 2026-12-18, **before any FairShot benchmark run and before
  any FCFS run of the extended condition**. The harness is implemented in Task 09B and smoke-tested
  (§10). The comparative measurements (Task 09C) have not been made.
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

## 5. What every run does

`benchmarks/run-experiment.sh` runs the same steps under both policies:

1. Recreate the backend and proxy containers from the already built images, with the run's draw seed.
   PostgreSQL keeps running. The runner refuses to start if the images were not built from the current
   commit, or if harness or application files are uncommitted.
2. Clear all run state, check the seed data, warm up for 15 s, and clear again. The reset removes holds,
   bookings, payments, the provider ledger, queue, draw, entries, admissions and offers in one
   transaction that locks every table, and fails if anything is left. It runs only against a
   `*_bench` database that carries the benchmark marker.
3. Generate the plan and record the environment: image IDs and digests, Docker VM, versions, PostgreSQL
   settings, host, seeds and the offset between the database clock and k6's clock.
4. Run k6. For FairShot, `setup()` opens the queue at `t0` through the admin API as `bench.admin`, then
   confirms that a hold without an admission is refused with `ADMISSION_REQUIRED`.
5. Poll unresolved payments once, then **stop the backend**, so that the checks and exports all describe
   one final state. Run the invariant checker, verify the draw, and export.

Stored results are never overwritten. With `--policy both`, the policy that goes first alternates from run
to run, so slow drift of the host does not favor either one.

## 6. Correctness checks

The checks listed in [`benchmark-environment.md`](benchmark-environment.md) §4 run for both policies.
For protected sales, two triggers in the benchmark database record every change of a seat or queue
entry, and these checks read that whole history, not only the final state:

| Question | Checks |
|---|---|
| Was the admission cap ever exceeded, after any transaction? | `ADMISSION_CAPACITY_EXCEEDED` |
| Did anyone get a seat without a turn, or bypass reallocation? | `HOLD_WITHOUT_TURN`, `UNAUTHORIZED_DIRECT_CLAIM`, `CLAIM_WITHOUT_LIVE_ADMISSION` |
| Were offers exclusive, and made only for released seats? | `OFFER_NOT_EXCLUSIVE`, `OFFER_WITHDRAWN_EARLY`, `OFFER_OF_NEVER_HELD_SEAT`, `OFFER_ENTRY_NOT_ELIGIBLE` |
| Did each entry get one turn, after the draw and in rank order? | `TURN_AND_HOLD_DISAGREE`, `TURN_BEFORE_DRAW`, `TURN_OUT_OF_RANK_ORDER`, `RANKS_NOT_CONTIGUOUS`, `LATE_ENTRY_RANKED_EARLY` |
| Did the run use the policy and settings it claims? | `RUN_SETTINGS_MISSING`, `POLICY_MISMATCH`, `QUEUE_WINDOW_MISMATCH`, `ADMISSION_TTL_MISMATCH` |
| Was the draw the one its seed determines? | `workload/draw.py verify`, an independent implementation of `java.util.Random` and `Collections.shuffle` |

`BenchmarkToolingIT` breaks the data on purpose to prove that each SQL check detects it, except
`RANKS_NOT_CONTIGUOUS`, which has no such test. `test_draw.py` does the same for the draw.

**Initial or released.** A booked seat is *released inventory* only if another hold had it before. A seat
that the setup cohort failed to claim was never held, so it is *initial* inventory even when a
contender books it late. The report also counts those leftover bookings separately.

## 7. Metrics and denominators

`comparison.md` prints the definition next to each metric; the definitions live in `METRICS` in
[`report/compare.py`](../benchmarks/report/compare.py). The main choices:

- **Success** is always bookings in the database divided by *everyone in the plan* with that role or
  delay, including those who gave up.
- **Bot share** divides by booked seats of the same source (initial or released), not by all seats.
- **Fastest-to-slowest ratio** is success at 20 ms divided by success at 250 ms. It is undefined, not
  infinite, when the slowest group got nothing.
- **Times** cover only participants who reached that step. Read them next to the success rates: a policy
  that serves few people can look fast.
- **Hoarded seat-minutes** count every hold that ended without a booking, whoever held it.
- **Serialization (C5)** has no single number. The report shows p95 latency by operation, peak holds and
  bookings per second, `SEATS_BUSY` refusals, and database connections waiting for a lock, sampled
  every 0.5 s.

**Journeys.** Every participant is counted in exactly one group: booked, held without paying (a hoarder's
intended end), gave up, lost turn, refused, payment failed, or incomplete (cut off, or the payment stayed
unresolved).

**Failed runs and warnings.** A run **fails** on an invariant violation, a wrong draw, a k6 error or an
unfinished participant. It is still included and labeled. A run gets a **warning** for dropped
iterations, a saturated load generator (more than 5% of participants starting over 100 ms late), a clock
offset above 100 ms, server errors, requests without a response, or a client and database that disagree.
Runs with different plans, seed data, settings, images or hosts are refused, not compared.

A policy is listed as better on a metric only if it did better in **every** paired run. With five runs per
policy, no significance is claimed.

## 8. Commands

```bash
scripts/setup-macos.sh                # or scripts/setup-dev-env.sh on Ubuntu
benchmarks/bench-env.sh up            # builds the images from the current commit

# Smoke: 200 participants for 50 seats, the same 4:1 demand as a full run
export BENCH_SEAT_COUNT=50
benchmarks/bench-env.sh reset --yes   # seed data of another size is refused until the reset
for condition in original extended; do
  for scenario in opening-drop released-inventory; do
    caffeinate -i benchmarks/run-experiment.sh --scenario "$scenario" --condition "$condition" \
        --policy both --smoke --results-set my-smoke
  done
  benchmarks/.venv/bin/python benchmarks/report/compare.py "benchmarks/results/my-smoke/$condition" --smoke
done
unset BENCH_SEAT_COUNT
benchmarks/bench-env.sh reset --yes   # back to 500 seats
```

For the full experiment (Task 09C, not started), leave out `BENCH_SEAT_COUNT` and `--smoke` and add
`--runs 5`. `--smoke` without `BENCH_SEAT_COUNT=50` gives 200 participants 500 seats; that only exercises the
harness, because nothing is scarce.

## 9. Limitations

- **Delays are not network latency.** They are waits in the client. All traffic is local.
- **Scripted participants.** Real customers and bots adapt. One account per person is assumed; more accounts
  mean more chances in the draw (methodology §5).
- **The original condition punishes absence.** It measures what happens when customers do not wait, and
  most do not wait 60 seconds by construction of the plan.
- **The extended condition assumes patience.** Its 540 seconds come from FairShot's settings, so it
  shows FairShot with customers who stay long enough to be served.
- **Released inventory is isolated only under FCFS** (§3, difference 6).
- **The load generator shares the machine** with the system under test. Its CPU use and timer delays are
  recorded.
- **Lock waits are sampled.** The sampler looks twice a second, so waits that begin and end between samples
  are missed. Read zero waits together with the p95 latencies.
- **The instrumentation costs something.** FairShot pays for one more trigger than FCFS, on queue entries.
- **Short hold time.** Holds last 15 s in the benchmark, not 8 minutes, under both policies.
- **Clocks.** `t0` comes from k6's host and event times from the database. The offset is recorded with each run
  and not corrected.

## 10. Smoke runs (2026-12-18)

[`20261218-comparison-smoke`](../benchmarks/results/20261218-comparison-smoke/): one run per policy, scenario and
condition, with 200 participants for 50 seats, on the Mac described in `run.json`. **These runs check
the harness. They are not measurements, and no conclusion about either policy follows from them.**

| Condition | Scenario | Policy | Seats booked (of 50) | Bookings by humans / fillers / snipers | Offers made / accepted | Violations |
|---|---|---|---|---|---|---|
| Original | Opening drop | FCFS | 50 | 30 / – / 20 | – | 0 |
| Original | Opening drop | FairShot | 5 | 4 / – / 1 | 0 / 0 | 0 |
| Original | Released inventory | FCFS | 50 | 0 / 30 / 20 | – | 0 |
| Original | Released inventory | FairShot | 0 | 0 / 0 / 0 | 0 / 0 | 0 |
| Extended | Opening drop | FCFS | 50 | 30 / – / 20 | – | 0 |
| Extended | Opening drop | FairShot | 50 | 43 / – / 7 | 4 / 4 | 0 |
| Extended | Released inventory | FCFS | 50 | 0 / 30 / 20 | – | 0 |
| Extended | Released inventory | FairShot | 50 | 38 / 8 / 4 | 7 / 7 | 0 |

What they establish about the harness:

- **Complete execution:** all 200 participants finished in all eight runs, with no dropped iterations,
  unanswered requests, server errors or unresolved payments.
- **Comparable runs:** plans were byte-identical between policies, with the same images, host and settings.
- **Sufficient observation time:** in the extended condition the last booking came at most 116 s after `t0`,
  while the least patient participant stays 560 s. In the original condition FairShot ran out of
  participants, not of observation time, as predicted in §2.1. With 500 seats service takes longer (§2.2),
  so Task 09C must check this again.
- **Deterministic draw, nondeterministic arrival:** every draw matched its seed. Two original-condition
  FairShot opening-drop runs with the same seed (the second was a discarded trial) drew the same arrival
  positions but ranked different participants; 5 and 2 seats were booked.
- **Attribution:** in the original released-inventory run under FCFS, a sniper booked one seat that the
  setup cohort had left over. It was counted as initial inventory.

The extended runs were made at a later commit than the original ones; only report code and documentation
changed in between. `run.json` names the commit of each run.
