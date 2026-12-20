# FCFS and FairShot comparison: experiment design

- **Status:** Design fixed in Task 09B on 2026-12-18, **before any FairShot benchmark run and before
  any FCFS run of the extended condition**. The harness is implemented in Task 09B and smoke-tested
  (§10). The comparative measurements (Task 09C) are complete: [`comparison-results.md`](comparison-results.md).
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

**Three kinds of outcome, reported apart.** *End-to-end allocation* says who ended up with a seat from any
source; it is the effect of the whole policy. *Initial inventory* covers seats nobody had held before.
*Released inventory* covers seats that another hold had before. An initial booking is never counted as
reallocation: in the extended released-inventory smoke run under FairShot, 39 contender bookings were
initial seats that the setup cohort had not taken.

For released seats the report puts the snipers' share of claims next to their share of the participants
**competing at that moment** (session running, no hold so far). The two values can be compared within one
policy. They are not compared between policies, because the policies release different seats to different people.

**Statistics.** For every metric and policy: mean, median, sample standard deviation (n − 1), minimum, maximum, the
value of every run, the denominator of every run, and in how many runs the value is defined. The same
statistics are given for the paired differences, FairShot minus FCFS with the same seed. An undefined value
stays undefined ("n/a", empty in the CSV) and is never replaced by zero. Five runs per policy do not support a claim
of statistical significance, and none is made.

**When a direction is reported.** "In favor of" a policy requires all of the following:

1. Five complete pairs of measurements, every run valid (§11). Smoke and pilot runs never qualify.
2. The metric answers the same question for both policies in that scenario. Human success outside the setup
   cohort, the fastest-to-slowest ratio and the bot share of initial seats do not in the released-inventory scenario (§3,
   difference 6). Metrics about released seats and the queue never do.
3. For metrics that describe only the seats sold or the customers served: both policies sold the same share of
   the seats, within 5 percentage points, in every pair.
4. The same direction in every pair.

The report prints the reason wherever no direction is given.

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
  benchmarks/.venv/bin/python benchmarks/report/compare.py "benchmarks/results/my-smoke/$condition" --kind smoke
done
unset BENCH_SEAT_COUNT
benchmarks/bench-env.sh reset --yes   # back to 500 seats
```

`--smoke` without `BENCH_SEAT_COUNT=50` gives 200 participants 500 seats; that only exercises the harness,
because nothing is scarce. Pilot and measurement commands are in §11.

**Raw k6 output.** Every run keeps its original k6 output as `k6-raw.json.gz`. Its SHA-256 and size are in
`k6-raw.sha256`, which is committed. The output itself is ignored by Git because a full run can exceed
GitHub's 100 MB file limit. Keep it outside the repository:

```bash
benchmarks/archive-raw.sh pack <results-set>      # parts of at most 1,900 MiB in benchmarks/raw-archive/<results-set>/
benchmarks/archive-raw.sh verify <results-set>    # unpacks and checks every file against the committed checksums
benchmarks/archive-raw.sh restore <results-set>   # puts missing raw files back into the results set
benchmarks/.venv/bin/python benchmarks/report/k6_reduce.py <run>/k6-raw.json.gz <output-dir>   # repeats the reduction
```

The script uploads nothing. The parts fit into a GitHub release (2 GiB per file); publishing them is the owner's
decision. The raw output of the runs made before this change was deleted after reduction and cannot be recovered; only
their reduced files exist.

## 9. Limitations

- **Delays are not network latency.** They are waits in the client. All traffic is local.
- **Scripted participants.** Real customers and bots adapt. One account per person is assumed; more accounts
  mean more chances in the draw (methodology §5).
- **The original condition punishes absence.** It measures what happens when customers do not wait, and
  most do not wait 60 seconds by construction of the plan.
- **The extended condition assumes patience.** Its 540 seconds come from FairShot's settings, so it
  shows FairShot with customers who stay long enough to be served.
- **Released inventory is isolated only under FCFS** (§3, difference 6). §12 proposes an experiment that isolates it
  under both.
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

**Review corrections.** The reports in that folder were written before review and are kept unchanged. Their "Where each
policy did better" lists compared values that are not comparable and should not be used. Corrected reports on the same
data are in [`20261218-comparison-smoke-corrected`](../benchmarks/results/20261218-comparison-smoke-corrected/).
By today's rules the runs are invalid as evidence: no clock check after the load and no raw output. The discarded trial
is kept in [`20261218-comparison-trial`](../benchmarks/results/20261218-comparison-trial/).

**Second smoke set.** [`20261218-comparison-smoke-2`](../benchmarks/results/20261218-comparison-smoke-2/) exercises the
corrected runner: the opening drop in the original condition and released inventory in the extended condition, both
policies. All four runs passed every check in §11. Reducing the retained raw output again gave identical files, and
packing, verifying and restoring it succeeded. These runs are not measurements either. Their raw output is small
(5 MB together) and is committed as an example.

## 11. Validity, pilots and acceptance criteria

[`report/validate.py`](../benchmarks/report/validate.py) checks every run and writes `validity.json`. These limits were
set before any full-size run and apply to both policies alike. A policy that sells few seats, answers slowly or returns
errors is not invalid; those are results.

| Check | Accepted when |
|---|---|
| `population` | 2,000 participants and 500 seats (pilots and measurements) |
| `workload_completed` | k6 exits 0, every participant finishes, no iteration is dropped |
| `proxy_reached_backend` | the proxy log is recorded and shows no failed backend connection; no response has status 502 and no request stayed unanswered |
| `generator_on_time` | p95 of late starts and p95 of each participant's worst timer delay are at most 100 ms |
| `generator_cpu` | k6 uses at most half of the host's cores |
| `clock_synchronized` | the database clock is within 100 ms of the host's, before and after the load |
| `observation_covers_sessions` | the load outlasts every session, and database sampling covers 90% of it |
| `service_within_patience` | extended condition: the last hold comes before the first participant may leave |
| `attribution_consistent` | initial and released labels equal those recomputed from the seat history |
| `payments_reconciled` | bookings, succeeded attempts and captures are equal, and no attempt is unresolved |
| `draw_reproduced`, `draw_covers_every_entry` | FairShot: ranks recomputed from the seed equal the stored ranks, and every accepted join has a place |
| `invariants` | `check-invariants.sh` exits 0 |
| `raw_output_retained` | the checksum of the raw k6 output is recorded and matches |

**Infrastructure failure or result?** The application never answers 502, so a 502 always means that the proxy had no
working connection to it. Such a run says nothing about the policy and is invalid (`proxy.json` gives the reasons). Errors
the application answers itself, and requests it accepts but does not finish in time (504), are results. This check was
added after the first pilots; no limit was changed. It also rejects earlier runs, which have no proxy record.

**The proxy.** The benchmark stack uses [`nginx/default.conf`](../benchmarks/nginx/default.conf) for both policies. It is the
application's configuration plus reuse of backend connections; a test keeps the two in step. The application's own proxy
still opens one connection per request and has the same limit of about 470 requests/s.

**The gate.** Measurements start only with `--after-pilot`: both policies need a valid pilot of the same scenario and
condition, made with the same harness and application files on the same host. Measurements stop at the first invalid
run. That run is kept, `STOPPED.txt` names it, and the results set accepts no more measurements. An interrupted run
keeps its `INCOMPLETE` marker and also blocks. After a stop, find and record the cause, then start a new results set
with a new pilot; never delete the stopped one. If `service_within_patience` fails, the premise of the extended
condition is wrong. That is a finding for the owner to decide on, not a reason to raise the patience limit.

**First pilots (2026-12-18): not accepted.** Six of eight runs were made. The benchmark proxy ran out of connections under
FairShot, and the load generator was late in the extended runs. Details:
[`pilot-1`](../benchmarks/results/pilot-1/README.md). Measurements may not start from this set.

**Second pilots (2026-12-18): accepted.** All eight runs are valid, with unchanged limits:
[`pilot-2`](../benchmarks/results/pilot-2/README.md). They remain valid for the gate only as long as no harness or application
file changes.

**Pilot commands.** One pair per scenario and condition, with its own seed (`<scenario>-pilot`):

```bash
benchmarks/bench-env.sh up
benchmarks/bench-env.sh reset --yes   # 2,000 accounts, 500 seats
for condition in original extended; do
  for scenario in opening-drop released-inventory; do
    caffeinate -i benchmarks/run-experiment.sh --scenario "$scenario" --condition "$condition" \
        --policy both --pilot --results-set pilot-1 || break 2
  done
  benchmarks/.venv/bin/python benchmarks/report/compare.py "benchmarks/results/pilot-1/$condition" --kind pilot
done
benchmarks/archive-raw.sh pack pilot-1 && benchmarks/archive-raw.sh verify pilot-1
benchmarks/bench-env.sh down
```

**A pilot is accepted when** all eight runs are valid, the comparison script accepts every pair (same plan, images,
settings and host), and the archive verifies. Whether FairShot or FCFS looks better plays no part. Pilot runs never
enter the measurements.

**Measurement command** (Task 09C, needs approval), per scenario and condition:

```bash
caffeinate -i benchmarks/run-experiment.sh --scenario opening-drop --condition extended --policy both \
    --runs 5 --after-pilot pilot-1 --results-set measurements-1
```

**First measurements (2026-12-18): stopped after 27 of 40 runs.** The original condition is complete and valid (20 runs). In the
extended condition one run missed the load generator's timing limit by 4 ms during a background job of the Mac, so it supports
no conclusion yet: [`measurements-1`](../benchmarks/results/measurements-1/README.md).

**Third pilots (2026-12-18, extended condition only): not accepted.** One of four runs missed the same limit during the same
background job: [`pilot-3`](../benchmarks/results/pilot-3/README.md).

**Scheduling around the Mac's Contacts synchronization.** Two full-size extended runs were invalidated by a pause of the whole host
during this job (4 of 15 extended runs since the proxy fix met it, 2 of those failed; none of the other 11 did). That is an association
from few cases, not a proven cause. The system log of the benchmark Mac from 2026-12-14 to 2026-12-19 shows:

| Period | Synchronization activity |
|---|---|
| Until 2026-12-18 10:41 | Irregular, often 2 to 35 minutes apart, with a few hours at about every 30 minutes |
| 2026-12-18 11:29 to 2026-12-19 20:33 | About hourly: 34 synchronizations of about 30 s, 51 to 72 minutes apart, median 60 |

So it is neither every 30 minutes nor at a fixed minute: most began between :29 and :31, but on 2026-12-19 they came at 17:30, 18:42, 19:33
and 20:33. Fixed minutes to avoid would have missed the one at 18:42. `benchmarks/schedule/quiet_window.py` therefore follows the last
synchronization in the log. With a margin of 2 minutes, a pilot or measurement:

- does not start from the beginning of a synchronization until 2 minutes after its last log entry;
- starts only if it would end at least 2 minutes before the earliest next one (51 minutes after the last). An extended run is counted as
  13 minutes, so it starts at most 36 minutes after the last synchronization; an original-condition run is counted as 4 minutes;
- otherwise waits for the next one. If none is seen for 74 minutes, there is nothing to time against and it starts.

The check comes before every full-size run, is the same for both policies and never interrupts a run. Only start times change; each run
records its decision in `schedule.json`. Limits: the job could become irregular again, and other background jobs are not avoided. A run
that misses a validity limit is still invalid, whatever the reason.

**Unattended extended batch.** `benchmarks/overnight-extended.sh` runs four extended pilots (`pilot-4`) and, only if all are valid and both
pairs comparable, the 20 extended measurements (`measurements-2`). It stops at the first invalid run and always archives, verifies, writes
`benchmarks/results/pilot-4/overnight-summary.txt` and stops the benchmark stack. `--check` only tests whether it could start.

**Fourth pilots and extended measurements (2026-12-19 to 2026-12-20): accepted and complete.** All four pilots
([`pilot-4`](../benchmarks/results/pilot-4/README.md)) and all 20 measurements ([`measurements-2`](../benchmarks/results/measurements-2/README.md)) are valid.

**Reading the lock metrics (C5).** A policy that creates almost no holds has almost nothing to wait for. Lock waits therefore get a
direction only when both policies sold the same share of the seats, and the report adds the lock wait per hold created. The reports in
`measurements-1` predate this rule: their lines about fewer lock waits under FairShot are not evidence of better concurrency.

## 12. Proposal: a controlled released-inventory experiment

**Status: proposed, not implemented, not run.** It would be a separate scenario with its own plans. The existing
scenarios, plans and conditions stay as they are.

**Question.** When the same seats are released at the same moments to the same waiting people, who gets them?

**Equal starting point.** When the contenders arrive, the setup cohort holds or has booked all 500 seats under both
policies.

1. The setup cohort has exactly 500 participants, one per seat: 300 buyers whose payments succeed and 200 hoarders.
   Under FairShot only they join during the opening window, so the draw ranks only them. Each is admitted and takes one
   initial seat. Under FCFS they take the seats directly.
2. Contenders start only after every seat is taken. Under FairShot they join after the draw, behind the whole setup
   cohort, and find no available seat.
3. Hoarders give their seats back through the normal release request (`DELETE /holds/{id}`) at times fixed in the plan,
   after all contenders have arrived. This replaces hold expiry, which cannot give equal conditions: with 15-second holds,
   the first seats would be released while most of the setup cohort still waits for admission, and would go to them.
4. Both policies use the same longer hold time, Cinéva's default of 8 minutes, so that no hoarder's hold expires
   during setup. This is a benchmark setting. The window, admission limit, lifetimes and allocator stay unchanged.

Everything uses public endpoints and normal accounts. No seat is written directly and no protection is skipped.
Protecting the showtime after the setup cohort has taken its seats is not possible: a showtime with holds is refused
(`SHOWTIME_HAS_HOLDS`).

**Valid only if** the setup cohort took all 500 initial seats, no contender got an initial seat, and every release
happened after the last contender arrived and within 1 s of its planned time. Primary metric: the snipers' share of
released seats claimed, against their share of the contenders waiting. Released-only metrics could then be compared
between policies, which they cannot be today.

**What it cannot show.** Contenders join after the window, and FairShot ranks late entries by arrival (D4). The
experiment would compare a *race at the moment of release* with a *queue in arrival order*. It would not test the
random draw for released seats. Two arms keep this visible:

- **Equal arrival:** snipers and humans arrive at random times from the same distribution. Speed at the release is
  then the only advantage a sniper has.
- **Early snipers:** snipers arrive first. FairShot is expected to favor them here, and the report must say so.

Testing randomized ranking with equal starting points is not possible without changing the policy. Contenders who join
during the window share the draw with the setup cohort and can win initial seats. That limitation is documented, not
worked around.
