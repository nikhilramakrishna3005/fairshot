# FCFS and FairShot: measured comparison (Task 09C)

- **Status:** Complete. 40 valid runs: five per policy, scenario and condition. Measured 2026-12-18 to 2026-12-20 on one Mac.
- **Application version measured:** commits `1387ecb` (original condition) and `51e648e` (extended condition), with identical application code (Git tree
  `1f5f02d` of `backend/`). **This is the version before the C9 deadlock fix** (`1a2defc`, Task 09C.3). The fixed version has not been
  measured, and no number here describes it.
- **Design:** [`comparison-experiment.md`](comparison-experiment.md), fixed before any of these runs.
- **Data:** [`benchmarks/results/comparison-1`](../benchmarks/results/comparison-1/): every metric and run, figures, verification record.

Values are the median of five runs, with the minimum and maximum in brackets. "In every pair" means the same direction for all five seeds.
That is a description of these runs, not a claim of statistical significance.

**Scope of every fairness statement here.** It holds for the tested participant model (§2: scripted humans, snipers and hoarders in fixed numbers, one
account each, four fixed client delays) and, unless stated otherwise, for the **extended condition**, in which customers wait up to 600 s. It is not a
statement about real customers, real bots or shorter patience. §6 lists the limits.

## 1. Findings

1. **In the extended condition, the modelled speed advantage nearly disappears under FairShot.** Simulated humans and snipers succeed at about the
   same rate, close to an equal chance for everyone who pays. Both policies sell all 500 seats.
2. **In the original condition, where customers leave after a minute or less, FairShot fails.** It sells at most 3 of 500 seats. FCFS sells all of them.
3. **The price is time.** The median buyer waits 157 s instead of 5 s in the opening drop. The limit of ten admissions sets this pace, not locks.
4. **Safety: zero seat or payment invariant violations** in all 40 runs. No seat was sold twice, no expired hold was booked, and every capture
   belongs to one booking.
5. **Liveness: FairShot has a concurrency defect.** Nine long-wait incidents occurred across seven of the ten extended FairShot runs. Each stalled
   requests for up to about a second, and eight requests were refused. The cause, a deadlock between the allocator and hold requests, was reproduced
   independently of these runs. It is present in the measured version and was fixed afterwards (§4.3). Finding 4 does not mean that the system is free of concurrency
   defects: the invariant checks look at the final state, not at stalls or refused requests.

![Seats sold, and the share of humans and snipers who got a seat](../benchmarks/results/comparison-1/figures/1-outcomes.png)

## 2. What was compared

2,000 participants compete for 500 seats, one seat each. 200 are snipers (no delay, polling twice a second) and 200 are hoarders, who hold a seat and
never pay. The other 1,600 are humans, with client delays of 20, 100 or 250 ms. In the *opening drop* all compete when sales
open. In *released inventory* 300 of the humans and the hoarders arrive first, and the rest compete for what is released.

| Condition | Humans wait up to | Source |
|---|---|---|
| Original | 60 s (opening drop), 30 s (released inventory) | `measurements-1/original`, 20 runs |
| Extended | 540 s longer | `measurements-2/extended`, 20 runs |

The conditions are separate experiments and are never pooled. Both policies got identical plans. The application code was the same
for all 40 runs; the images were rebuilt between the two sets.

**Equal-chance reference: 27.8%**, which is 500 seats for the 1,800 participants who would pay.

## 3. Outcomes

### 3.1 Extended condition: customers wait

| | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |
|---|---|---|---|---|
| Seats sold | 100% | 100% | 100% | 100% |
| Humans who got a seat (1) | 18.8% | **27.7%** (27.4-27.8) | 18.8% | **27.9%** (27.8-28.6) |
| Snipers who got a seat | 100% | 28.5% (27.5-30.5) | 100% | 26.5% (21.0-28.0) |
| Snipers' share of sold seats | 40.0% | **11.4%** (11.0-12.2) | 40.0% | **10.6%** (8.4-11.2) |
| Success at 20 ms / at 250 ms | 2.57 (2.45-2.78) | **0.95** (0.84-1.06) | not comparable | not comparable |
| Median time to a booking | **4.6 s** | 156.6 s (155.8-159.1) | **1.8 s** | 132.8 s (130.4-137.6) |
| Last booking after | 82 s (69-116) | 268 s (263-284) | 25 s (24-40) | 255 s (244-259) |
| Requests per second | 290 | 641 | 270 | 829 |

(1) Including the 300 early buyers in the released-inventory scenario. Bold: better in every pair.

![Success by delay](../benchmarks/results/comparison-1/figures/2-success-by-delay.png)

FCFS cannot change its first two rows here: all 200 snipers win, so 300 seats are left for 1,600 humans. FairShot does not punish snipers. It
gives them the same chance as everyone else.

**Released seats.** Under FCFS snipers were 15.2% of those competing and took 97.4% of the released seats. Under FairShot they were 10.3% and took
10.5% (3.6-17.5). Each FairShot run has only 55 to 66 released seats, so single runs vary. Compare the two numbers within a policy: the policies
release different seats to different people. FairShot takes longer to pass a released seat on: 3.3 s against 0.1 s (median).

![Released seats](../benchmarks/results/comparison-1/figures/4-released-seats.png)

### 3.2 Original condition: customers do not wait

| | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |
|---|---|---|---|---|
| Seats sold of 500 | **500** | 2 (1-3) | **500** | 0 (0-2) |
| Humans who got a seat (1) | **18.8%** | 0.1% (0-0.1) | **18.8%** | 0% (0-0.1) |
| Snipers who got a seat | 100% | 0.5% | 100% | 0% |

Nobody is admitted before the 60-second registration window closes, and most customers leave by then. Their entries stay in the queue because
there is no way to leave it. Admissions go to absent customers, and each blocks one of ten slots for 120 s. The design document predicted this
before the measurement. FairShot's low sniper numbers here are not a fairness result: almost nothing was sold.

![Bookings over time](../benchmarks/results/comparison-1/figures/3-bookings-over-time.png)

## 4. Serialization and throughput (C5)

C5 asks what it costs that every hold of a protected showtime waits for the showtime row and then the queue row.

### 4.1 Locks do not set FairShot's pace

| Extended condition | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |
|---|---|---|---|---|
| Most holds in one second | 226 (188-239) | 9 (8-10) | 225 (204-228) | 9 (9-9) |
| Admissions per second | n/a | 2.77 (2.71-2.80) | n/a | 3.11 (3.02-3.15) |
| Admission to hold, mean | n/a | 3.2 s | n/a | 2.8 s |
| **Admission slots in use (limit 10)** | n/a | **8.7** | n/a | **8.6** |
| Hold p95 after the first 10 s | 14.7 ms (9.2-22.1) | 6.8 ms (6.3-7.6) | 193.6 ms (179.3-244.9) | 9.1 ms (6.7-10.1) |

A slot is busy for about 3 s, almost all of it the customer noticing the admission and choosing a seat. Ten slots therefore serve about
three customers per second, whatever the database does. The rest of the slot time is probably the wait for the next allocator pass (1 s interval);
this was not measured separately. Serving 500 seats takes about 180 s after the 60 s window.

### 4.2 The arrival burst moves from holds to joins

In the first 10 s of the opening drop, connections waited an estimated 18.0 connection-seconds for locks under FairShot (14.0-20.5) and 13.5 under
FCFS (11.0-16.5). At that moment FairShot's customers are only joining: p95 403 ms (384-469), up to 802 joins in one second. FCFS customers meet
the same congestion when they hold (p95 556 ms) and pay (p95 978 ms).

Lock wait per hold was higher under FairShot in every opening-drop pair: 39.5 ms against 21.0 ms. In the released-inventory scenario the direction
varied. Both are small next to the waiting time of minutes.

FairShot sends 2.2 (opening drop) to 3.1 (released inventory) times as many requests, because customers poll their place in the queue. The benchmark
proxy had to be changed to carry this; the application's own proxy still has that limit (about 470 requests/s,
[`comparison-experiment.md`](comparison-experiment.md) §11).

### 4.3 Liveness defect: long waits and the deadlock behind them

**Observed in the measurements:** nine long-wait incidents across seven of the ten extended FairShot runs.

| FairShot, extended condition, 10 runs | Count |
|---|---|
| Long-wait incidents (a lock wait of 200 ms or more after the arrivals) | 9 |
| Runs with at least one incident | 7 of 10 |
| Hold or offer requests refused with `SEATS_BUSY` after about 1 s | 8 |
| Requests that took 200 ms or more during these waits | 40 |
| Offers made in total | 557 |
| Seat or payment invariant violations; turns lost | 0 |

FCFS had none. The original condition had none, because no seat was released. Earlier pilots show the same pattern.

![Contention](../benchmarks/results/comparison-1/figures/5-contention.png)

**Cause, established by reproduction.** The runs recorded lock waits and refusals, but not PostgreSQL's error codes. That the nine incidents are this
deadlock is therefore an inference, although a close fit.

1. A hold or offer request locks the `showtime` row and waits for the `admission_queue` row.
2. The allocator holds the queue row. In one transaction it releases a seat whose hold expired and offers the same seat to the next customer, so it
   updates the `show_seat` row twice.
3. PostgreSQL checks foreign keys again when a transaction updates a row it already changed. The second update therefore needs a key-share lock on
   the `showtime` row, which the request holds.

Each waits for the other until PostgreSQL cancels one of them after its `deadlock_timeout` of 1 s. This breaks the global lock order
([`fairness-model.md`](fairness-model.md) §7): the allocator takes `showtime` after `admission_queue`, through a foreign key and not through a visible
statement.

**Evidence.**

- *Recorded runs:* in eight of the nine cases the seat history shows 997 to 1,002 ms between release and offer; the median of all offers is
  about 1.5 ms. The same eight each refused one request. In the ninth no request was refused, which fits the allocator being the one cancelled, but
  this was not recorded.
- *Independent reproduction:* a temporary test, separate from the benchmark, ran the real allocator on PostgreSQL 16 against a transaction that took the request's first two locks.
  It ended with `40P01 deadlock detected` after 1,007 ms. When the seat had been released before the pass, the allocator did not wait at all. Task 09C.3
  replaced it with permanent tests (`AllocatorLockOrderIT`), which also show the deadlock with offer acceptance and cancellation.

**Why the tests missed it.** `OfferConcurrencyIT` races the allocator against release, acceptance and payment, but never raced a pass that expires
*and* reoffers a seat against a new hold request.

**Fixed after these measurements** (Task 09C.3, commit `1a2defc`). The allocator now locks the `showtime` row first, as the global lock order requires.
Allocation rules, limits and timing settings did not change. The alternative, a weaker showtime lock (`FOR NO KEY UPDATE`), was not chosen because the
FCFS path uses the same query.

- *Proof:* four tests force the deadlock. They fail with `40P01` on the old code and pass with the fix.
- *Smoke runs:* four small runs of the fixed version were valid, without long waits
  ([`20261220-c9-fix-smoke`](../benchmarks/results/20261220-c9-fix-smoke/README.md)). With 12 offers they are too small to show the effect.
- *Not measured:* how the fix changes lock waits or latency at full size. A pass now holds the showtime row for its whole duration. Hold requests already
  waited for the pass at the queue row, so no large change is expected, but that is an expectation.

### 4.4 Conclusion on C5

At the approved settings the cost of serialization is small compared with the admission limit, apart from the deadlock. **The ceiling of the protected
hold path is still unknown:** it never received more than ten holds in one second. With a higher admission limit, or many more customers joining at
once, locks could become the limit.

## 5. Trade-offs

| FairShot gains | FairShot pays |
|---|---|
| Similar success at every tested delay | Buyers wait minutes instead of seconds |
| Snipers' share of seats falls from 40% to about 11% | Almost nothing is sold if customers do not wait |
| 8.9 to 9.2 percentage points more humans get a seat | 2.2 to 3.1 times the requests |
| Released seats go to the next in line, not to the fastest | Released seats stay idle for about 3 s |
| | Occasional stalls of about 1 s (measured version; the cause is fixed since) |

The gains were measured in the extended condition with the tested participant model only.

All seats were sold within 284 s in the extended condition. The measurements do not show where between one and five minutes of patience FairShot
starts to work, because no other patience was tested.

## 6. Limitations

- **One machine, local traffic, scripted participants.** The load generator shares the Mac with the system. Delays are waits in the client, not
  network latency. Compare the policies with each other; do not read the times as production performance.
- **One account per person is assumed.** FairShot limits the advantage of speed, not of many accounts: more accounts mean more chances in the draw.
  It does not detect bots ([`threat-model.md`](threat-model.md)).
- **The extended patience is an assumption.** Nothing here shows that real customers would wait.
- **Released inventory is not a like-for-like test of reallocation,** because the policies release different seats to different people. A
  controlled design is proposed in [`comparison-experiment.md`](comparison-experiment.md) §12.
- **Lock waits are sampled** twice a second. Shorter waits can be missed, and waiting times are estimates.
- **"Peak holds per second" (busiest 10 s) is capped in the generated tables.** FCFS gives out all 500 seats within 10 s, so it always shows 50. §4.1 uses the
  busiest single second.
- **Five runs per policy.** No significance is claimed.
- **Start times of the extended set were chosen** to avoid an hourly background job of the Mac that had invalidated two earlier runs. The rule was the same
  for both policies and changed no limit.
- **Breakdown of contention (§4) was designed after seeing the data.** The other metrics and their rules were fixed before.

## 7. Verification

`verify_measurements.py` does not use the code that computed the metrics. For all 40 runs it confirmed:

- the raw k6 output matches its checksum and reduces to the stored files;
- each plan follows from its seed, and extended plans differ from the original ones only by 540 s of patience;
- all 20 draws follow from their seeds;
- no seat was sold twice, taken from a live hold, or taken past its offer owner; no expired hold was booked;
- every booking has exactly one captured payment;
- recounted seats sold, success rates and snipers' share equal the reported values.

| Data set | Runs | Used for conclusions |
|---|---|---|
| `measurements-1/original` | 20, all valid | yes |
| `measurements-2/extended` | 20, all valid | yes |
| `measurements-1/extended` | 7, one invalid; stopped | no |
| `pilot-1` to `pilot-4` | 22, of which 19 marked valid; two of those unusable (proxy failure) | no, pilots never are |

Everything is kept, including the failed runs and their original reports. The raw k6 output is outside Git, in `benchmarks/raw-archive/` on the benchmark
Mac; its checksums are committed.

## 8. Reproducing this

**The analysis**, from the recorded runs. Without the raw output, `verify_measurements.py` fails by design; the recorded `verification.json` can be
used instead.

```bash
for set in measurements-1 measurements-2; do benchmarks/archive-raw.sh verify $set && benchmarks/archive-raw.sh restore $set; done
benchmarks/.venv/bin/python benchmarks/report/verify_measurements.py \
    benchmarks/results/measurements-1/original benchmarks/results/measurements-2/extended --output /tmp/verification.json
benchmarks/.venv/bin/python benchmarks/report/consolidate.py --original benchmarks/results/measurements-1/original \
    --extended benchmarks/results/measurements-2/extended --verification /tmp/verification.json --output /tmp/comparison
```

**The experiment.** New runs need new results sets and take several hours. The winners will differ, because arrival order is not
reproducible ([`comparison-experiment.md`](comparison-experiment.md) §4).

```bash
benchmarks/bench-env.sh up && benchmarks/bench-env.sh reset --yes
# For each condition (original, extended) and scenario (opening-drop, released-inventory): the pilots, then the measurements
caffeinate -i benchmarks/run-experiment.sh --scenario opening-drop --condition extended --policy both --pilot --results-set <pilots>
caffeinate -i benchmarks/run-experiment.sh --scenario opening-drop --condition extended --policy both \
    --runs 5 --after-pilot <pilots> --results-set <measurements>
benchmarks/bench-env.sh down
```

The extended set was made with `benchmarks/overnight-extended.sh`, which runs the pilots and measurements of that condition in one batch.
