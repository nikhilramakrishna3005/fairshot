# Full-scale pilots, 2026-12-18 (Task 09C.1): NOT ACCEPTED

Commit `f51b4c7`, 2,000 participants, 500 seats. Pilot results are not measurements and support no conclusion about
either policy. **Six of the eight runs were made.** Both extended opening-drop runs were invalid, so the two extended
released-inventory runs were not started. Nothing was repeated, removed or tuned.

| Condition | Scenario | Policy | `validity.json` | Failed checks | HTTP 502 | Usable |
|---|---|---|---|---|---|---|
| Original | Opening drop | FCFS | valid | none | 0 | yes |
| Original | Opening drop | FairShot | valid | none | 22,234 of 60,475 (37%) | **no**, see below |
| Original | Released inventory | FCFS | valid | none | 0 | yes |
| Original | Released inventory | FairShot | valid | none | 13,091 of 41,330 (32%) | **no**, see below |
| Extended | Opening drop | FCFS | **invalid** | `generator_on_time` (112 ms, limit 100 ms) | 84 of 198,423 | no |
| Extended | Opening drop | FairShot | **invalid** | `generator_on_time` (271 ms), `service_within_patience` (last hold at 608 s, limit 570 s) | 116,567 of 392,023 (30%) | no |
| Extended | Released inventory | both | not run | | | |

All six runs: zero invariant violations, every participant finished, no dropped iterations, payments reconciled, no
attribution disagreements, clock offset below 1 ms, one identical environment. Both policies of a pair used the same plan.
All three FairShot draws were reproduced from their seeds.

## Finding 1: the benchmark proxy ran out of connections

The nginx proxy opens a new connection to the backend for every request. Each closed connection reserves its port for
60 s, and the container has 28,232 ports. Above about 470 requests/s (28,232 / 60 s) the ports run out and nginx answers
502 without asking the backend. FairShot's clients poll the queue and sent 420 to 590 requests/s; FCFS sent 180 to 310.

- In the original condition, 99% of FairShot's requests failed between 40 s and 60 s, just before the draw.
- In the extended run, errors came and went in waves until the end, so participants did not learn that their turn had come.
- The cause was reproduced separately: [`diagnostics`](diagnostics/README.md).

**This is a failure of the test stack, not a result of the policy.** The limit is the same for both policies but is reached
only under FairShot's request rate. FairShot's numbers here, including "0 seats sold" and "too slow for the extended
patience", must not be used. How FairShot performs at this size is still unknown.

**Gap in the validity rules.** The rules count server errors as results, so two contaminated runs were recorded as
valid. The stored `validity.json` files are unchanged; the last column of the table corrects them.

No earlier run is affected: the historical FCFS baseline and all smoke runs contain no server error and no unanswered
request.

## Finding 2: the load generator was late in the ten-minute runs

k6 averaged at most 2.2 of 8 cores per run. Samples above 3 cores (up to 7.8) fall in the half minute before `t0`, while k6
loads its participants. The Mac was under memory pressure: 12.2 to 14.5 GB of swap in use and a load average
of up to 45, with other applications open. The FCFS run missed the limit narrowly and had almost no 502s, so finding
1 does not explain it. Memory pressure is the likely cause, not a proven one. The check uses each participant's *worst* delay,
which tends to grow with the length of the session.

## Files

- `environment.txt`, `host-samples.csv`: environment at the start; k6 CPU and memory, load and swap every 5 s.
- `<condition>/comparison-*-pilot/`: generated reports. They state that no conclusion is supported.
- Raw k6 output: 46.6 MB, outside Git. Checksums are in each run's `k6-raw.sha256`. Packed and verified with
  `benchmarks/archive-raw.sh` in `benchmarks/raw-archive/pilot-1/` on the benchmark Mac only.
