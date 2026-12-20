# FairShot research summary: does a randomized queue remove the advantage of speed?

- **Status:** Summary of completed work, 2026-12-20. It adds no experiment. Sources: [`comparison-results.md`](comparison-results.md) (Task 09C) and
  [`account-multiplicity-results.md`](account-multiplicity-results.md) (Task 09D).
- **All participants are simulated.** "Humans", "snipers" and "hoarders" are scripts. No real person took part.
- **The measured version is older than the current one.** It contains a deadlock that was fixed afterwards (§8).

## 1. In brief

In simulated sales of 500 seats to 2,000 participants with one account each:

- **If customers wait up to ten minutes,** FairShot sells every seat. Simulated humans book at a rate of 27.7% instead of 18.8% under first-come-first-served
  (FCFS): +8.9 percentage points, or 48% more in relative terms. Simulated snipers fall from 100% to 28.5%.
- **The gain goes to slower customers.** Humans with 250 ms of added delay go from 10.5% to 28.9%. Those with 20 ms show no
  consistent improvement across the five paired runs.
- **If customers leave within a minute,** FairShot sells at most 3 of 500 seats. FCFS sells all of them.
- **The price is waiting.** The median successful buyer needs 157 s instead of 5 s, and a whole run makes 2.3 to 3.1 times as many requests in total.
- **Many accounts still pay off.** With 100 accounts, one person is about 81 times as likely as another customer to get one of the first 10 places in the queue.

FairShot reduces the advantage of speed under these conditions. It does not detect bots, it does not prevent multiple accounts, and whether it is *fairer* depends on
what one means by fair (§7).

## 2. Problem and research questions

When a scarce reservation opens, FCFS gives it to whoever sends a request first. That favors scripts and fast connections.

1. Does a randomized queue remove the advantage of speed in who gets a booking?
2. Does it still sell the inventory, and does that depend on how long customers wait?
3. What does it cost in waiting time, requests and database contention?
4. What remains for an adversary with many accounts?

## 3. The two mechanisms

| | FCFS | FairShot |
|---|---|---|
| Getting a turn | Everyone requests seats at once; the first successful request wins | Join a queue. Entries of the 60 s opening window are ranked by a random draw; later entries follow in arrival order |
| Taking a seat | Any free seat, at any time | Only with an admission (valid 120 s). At most 10 are outstanding |
| A seat that comes back | Goes to the next request that asks for it | Is offered to the next entry in line for 60 s |
| Turns | Can try again | One per entry |

Both policies allow one seat per hold in these experiments, and a hold expires after 15 s without payment.

A seat comes back when a temporary hold expires or is released before payment. Cancelling a confirmed booking is not supported under either policy
and was not studied.

## 4. Method and sample

- **Participants per run:** 1,600 simulated humans with an added client delay of 20, 100 or 250 ms; 200 snipers without delay; 200 hoarders who hold a seat and
  never pay.
- **Two scenarios.** *Opening drop:* everyone competes when sales open. *Released inventory:* 300 of the humans and the hoarders come first, the others later.
- **Two patience conditions,** never pooled. *Original:* humans give up after 60 s (opening drop) or 30 s (released inventory). *Extended:* 540 s later.
- **Sample:** 40 accepted measurements, five per policy, scenario and condition. Run *i* of both policies uses the same seed and the same plan, so runs form
  pairs. Pilots and one stopped, partly invalid set are kept but not used.
- **Checks:** all 40 runs passed an independent verification, with no seat or payment invariant violation.
- **Reading the tables:** values are the median of five runs, with minimum and maximum in brackets. Differences are the median of the five paired differences, so they can
  deviate from the difference of the two medians. **pp** means percentage points; a relative change is given in percent. With five runs, no statistical
  significance is claimed.

## 5. Results

### 5.1 Who gets a booking

<!-- table:success -->

| Extended patience | FCFS | FairShot | Difference (percentage points) | Relative change |
|---|---|---|---|---|
| Opening drop: simulated humans with a booking | 18.8% | 27.7% (27.4 to 27.8) | +8.9 pp | +47.7% |
| Opening drop: simulated snipers with a booking | 100.0% | 28.5% (27.5 to 30.5) | -71.5 pp | -71.5% |
| Opening drop: snipers' share of sold seats | 40.0% | 11.4% (11.0 to 12.2) | -28.6 pp | -71.5% |
| Released inventory: simulated humans with a booking | 18.8% | 27.9% (27.8 to 28.6) | +9.2 pp | +49.0% |
| Released inventory: simulated snipers with a booking | 100.0% | 26.5% (21.0 to 28.0) | -73.5 pp | -73.5% |
| Released inventory: snipers' share of sold seats | 40.0% | 10.6% (8.4 to 11.2) | -29.4 pp | -73.5% |

<!-- /table -->

For comparison: if everyone who would pay had the same chance, 500 of 1,800 would book, or 27.8%. Under FCFS all 200 snipers book in every run, which leaves 300
seats for 1,600 humans (18.8%).

![Seats sold, and the share of simulated humans and snipers with a booking](../benchmarks/results/comparison-1/figures/1-outcomes.png)

### 5.2 Booking success by network delay

Simulated humans in the opening drop, extended patience. SD is the sample standard deviation over five runs.

<!-- table:delay -->

| Added delay | FCFS | SD | FairShot | SD | Difference (percentage points) | Relative change | FairShot higher in |
|---|---|---|---|---|---|---|---|
| 20 ms | 26.2% (24.0 to 27.5) | 1.5 pp | 27.3% (25.1 to 27.5) | 1.1 pp | -0.2 pp | -0.7% | 2 of 5 pairs |
| 100 ms | 19.3% (18.0 to 23.6) | 2.2 pp | 27.8% (26.5 to 30.4) | 1.5 pp | +7.9 pp | +42.4% | 5 of 5 pairs |
| 250 ms | 10.5% (8.6 to 10.7) | 0.9 pp | 28.9% (25.7 to 30.0) | 1.8 pp | +18.8 pp | +185.7% | 5 of 5 pairs |

<!-- /table -->

Under FCFS, success falls as the delay grows. Under FairShot, the three groups lie within the variation between runs. **The 20 ms group shows no
consistent improvement across the five paired runs:** FairShot was higher in two pairs and not higher in the other three, and the median paired difference
is -0.2 pp, although FairShot's median is higher than FCFS's. That is no evidence of a gain, and no proof that there is no effect.

![Booking success by added delay; every dot is one run](../benchmarks/results/comparison-1/figures/2-success-by-delay.png)

### 5.3 Inventory utilization depends on patience

<!-- table:utilization -->

| Seats sold of 500 | FCFS | FairShot |
|---|---|---|
| Original patience, opening drop (humans wait up to 60 s) | 500 | 2 (1 to 3) |
| Original patience, released inventory (humans wait up to 30 s) | 500 | 0 (0 to 2) |
| Extended patience, opening drop (humans wait up to 600 s) | 500 | 500 |
| Extended patience, released inventory (humans wait up to 570 s) | 500 | 500 |

<!-- /table -->

With the original patience, most customers have left when the first admissions are issued after 60 s. Their entries stay in the queue and block the ten
admission slots for 120 s each. FairShot's low sniper success in that condition (0.5% and 0%) is therefore not a fairness result. No patience between the two
conditions was tested.

![Seats booked over time, one line per run](../benchmarks/results/comparison-1/figures/3-bookings-over-time.png)

### 5.4 Waiting, requests and serialization

<!-- table:cost -->

| Extended patience | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |
|---|---|---|---|---|
| Start to confirmed booking, median | 4.6 s (4.4 to 4.6) | 156.6 s (155.8 to 159.1) | 1.8 s (1.8 to 1.9) | 132.8 s (130.4 to 137.6) |
| Start to confirmed booking, p95 | 36.7 s (36.3 to 38.2) | 239.4 s (235.9 to 242.7) | 12.5 s (12.4 to 12.6) | 209.4 s (204.8 to 216.4) |
| Last booking after | 82 s (69 to 116) | 268 s (263 to 284) | 25 s (24 to 40) | 255 s (244 to 259) |
| Requests per run | 184k (182 to 186) | 422k (418 to 426) | 172k (171 to 173) | 528k (523 to 536) |
| Requests per second | 290 (287 to 293) | 641 (636 to 647) | 270 (269 to 272) | 829 (822 to 841) |
| Hold request, p95 response time | 399 ms (323 to 478) | 7 ms (6 to 8) | 184 ms (175 to 232) | 9 ms (7 to 10) |
| Payment request, p95 response time | 914 ms (755 to 935) | 12 ms (12 to 13) | 220 ms (217 to 288) | 14 ms (12 to 16) |

<!-- /table -->

- **Waiting:** the first row runs from a participant's planned start to the confirmed booking and covers successful buyers only. The limit of ten outstanding
  admissions sets FairShot's pace: about 8.7 of 10 slots were busy, for about 3 s each. That gives about three customers per second.
- **Requests, two different measures.** *Requests per run* is the total overhead: all requests that 2,000 participants send from start to end. FairShot's
  customers poll their place in the queue, so the total is 2.3 (opening drop) to 3.1 (released inventory) times as high. *Requests per second* is that total
  divided by the length of the run, about eleven minutes under both policies. It is an average rate, not a peak and not the capacity of the system. The
  two ratios are similar here only because the runs are equally long.
- **Serialization:** every protected hold locks the same two rows. At this pace that costs little, and hold and payment requests respond faster than under FCFS because
  fewer arrive at once. The burst moves to joining: in the first 10 s of the opening drop, estimated lock waiting was 18.0 connection-seconds under FairShot and 13.5
  under FCFS. The protected path never received more than 10 holds in one second, so its ceiling is unknown.

### 5.5 Many accounts

An offline simulation of the draw: one adversary with K accounts against 2,000 other customers with one account each, 100,000 draws per K. The values are **queue
ranks, not bookings**.

| K | At least one of the first 10 ranks: theory | Simulated | Another customer, theory | Ratio (theory) |
|---|---|---|---|---|
| 1 | 0.50% | 0.50% | 0.50% | 1.0 |
| 10 | 4.88% | 4.85% | 0.50% | 9.8 |
| 50 | 21.92% | 22.03% | 0.49% | 45 |
| 100 | 38.67% | 38.48% | 0.48% | 81 |

The simulation is consistent with theory; no statistically significant departure was detected. The draw gives each **account** the same chance, so a person with more accounts
has more chances. This was not measured on the running system.

![Equal chances per account are not equal chances per person](../benchmarks/results/account-multiplicity-1/figures/2-per-account-and-per-person.png)

## 6. Answers

1. **Speed:** in the extended condition, the measured differences between fast and slow participants nearly disappear.
2. **Inventory:** sold completely with ten minutes of patience, almost not at all with one minute or less.
3. **Cost:** minutes of waiting and 2.3 to 3.1 times the requests. Lock contention is a minor cost at this pace, apart from the deadlock (§8).
4. **Many accounts:** the advantage remains, almost in proportion to the number of accounts for the first places.

## 7. Two meanings of fair

| | Arrival-order fairness | Equal opportunity within an opening window |
|---|---|---|
| Principle | Whoever comes first is served first | Everyone who comes in time has the same chance |
| Rewards | Being early, which includes being fast | Nothing within the window |
| FCFS | The aim, although in a burst the order is decided by milliseconds | No |
| FairShot, opening window | **Given up on purpose** | In theory yes, per account |
| FairShot, after the window | Yes: later entries are ranked in arrival order, so an earlier arrival has an advantage again | No |

Someone who was first in line and loses the draw can reasonably call FairShot unfair. The experiments show how each mechanism distributes bookings. They cannot show
which principle is right.

## 8. Limitations

- **Abandonment decides the result.** The favorable results need customers who wait up to ten minutes. That is an assumption; nothing here shows that real
  customers would. There is no way to leave the queue, which makes abandonment worse.
- **Account multiplicity.** The booking results assume one account per person. FairShot does not check this.
- **Released inventory is not like for like.** Under FCFS the early group takes the seats before the others arrive; under FairShot everyone is in one draw. The
  policies also release different numbers of seats to different people. Only results for all humans together are compared here.
- **The C9 fix came after the measurements.** The measured version (commits `1387ecb` and `51e648e`, identical application code) could deadlock. Nine long-wait
  incidents occurred in seven of the ten extended FairShot runs; eight requests were refused and no invariant was violated. That these incidents were the
  deadlock is an inference: it was reproduced separately, but the runs did not record database error codes. The fix (`1a2defc`) was tested, but
  not measured at full size. **No number here describes the current version.**
- **One machine and one demand level.** Load generator and system share a Mac; delays are waits in the client, not real network latency. 2,000 participants, 500 seats
  and the mix of roles were fixed. Read the times as a comparison, not as production performance.
- **The benchmark proxy is not the application's proxy.** Both policies ran behind an nginx configuration that reuses connections to the backend
  ([`benchmarks/nginx/default.conf`](../benchmarks/nginx/default.conf)). The regular one ([`frontend/nginx/default.conf`](../frontend/nginx/default.conf)) opens a
  connection for every request. In the [first pilots](../benchmarks/results/pilot-1/README.md) this ran out of ports and answered 502 above about 470 requests per second. FairShot's
  average rates in the extended condition (641 and 829) are above that, so the regular stack could not carry this demand. This limit has not been removed.
- **Simple adversaries.** The snipers do not adapt, for example by using many accounts or sharing admissions.

## 9. Checking the numbers

The tables in §5.1 to §5.4 are generated from values that were recomputed from the recorded bookings and requests of the 40 runs, without the code
that made the original report. Seats sold, success rates, waiting times and request rates equal the published values exactly.

```bash
cd benchmarks/analysis
../.venv/bin/python headline_numbers.py --output /tmp/headline-numbers.json       # recompute and compare
diff /tmp/headline-numbers.json ../results/research-summary-1/headline-numbers.json
../.venv/bin/python -m unittest                                                   # includes: the tables match these values
```

Slots, lock waiting and C9 counts are from [`contention.json`](../benchmarks/results/comparison-1/contention.json), account multiplicity from
[`results.json`](../benchmarks/results/account-multiplicity-1/results.json). Design and settings: [`comparison-experiment.md`](comparison-experiment.md).
