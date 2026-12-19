# Full-scale pilots, second set, 2026-12-18 (Task 09C.1): ACCEPTED

Eight runs, 2,000 participants, 500 seats, one pair per scenario and condition. All eight pass every check, all four pairs
used identical plans and settings, and the raw archive verifies. **Pilots are not measurements:** one run per policy supports no
conclusion. Seeds, plans, settings and limits are those of [`pilot-1`](../pilot-1/README.md), whose failures led to two
changes: the benchmark proxy reuses its backend connections (both policies), and a run in which the proxy cannot
reach the backend is invalid. Other applications were closed this time.

| Condition | Scenario | Policy | Valid | Late start / worst delay, p95 (limit 100 ms) | Last hold (limit 570 s) | Requests | Backend connections | Failed |
|---|---|---|---|---|---|---|---|---|
| Original | Opening drop | FCFS | yes | 21 / 21 ms | n/a | 26,732 | 832 | 0 |
| Original | Opening drop | FairShot | yes | 18 / 19 ms | n/a | 62,270 | 1,258 | 0 |
| Original | Released inventory | FCFS | yes | 13 / 15 ms | n/a | 18,082 | 278 | 0 |
| Original | Released inventory | FairShot | yes | 11 / 17 ms | n/a | 42,473 | 513 | 0 |
| Extended | Opening drop | FCFS | yes | 20 / 25 ms | 96 s | 187,900 | 2,588 | 0 |
| Extended | Opening drop | FairShot | yes | 19 / 21 ms | 269 s | 423,513 | 4,861 | 0 |
| Extended | Released inventory | FCFS | yes | 11 / 20 ms | 35 s | 173,293 | 1,901 | 0 |
| Extended | Released inventory | FairShot | yes | 12 / 21 ms | 271 s | 523,577 | 5,380 | 0 |

("Last hold" has a limit only in the extended condition; for released inventory it is 560 s.)

## Findings

- **FairShot sold no seat in the original condition, and this is a result.** No request failed. Participants leave at about the
  time the 60 s registration window closes, so only ten were admitted and none took a seat.
- **The extended patience is sufficient.** The last hold came at 269 s and 271 s. The "too slow" verdict in `pilot-1` was
  caused by the proxy.
- **What fixed the generator's timing is not separated.** The proxy and the memory pressure (swap 12-14 GB before, below 3 GB
  now) changed together.
- **FCFS was slowed in `pilot-1` too:** its median time to a booking in the opening drop was 9.5 s there and 4.8 s here. The
  historical FCFS baseline ran on other hardware without connection reuse. Do not compare its times with these.

## Files

`environment.txt` (start), `host-samples.csv` (k6 CPU and memory, load, swap, free memory, idle CPU), generated reports in
`<condition>/comparison-*-pilot/`. The raw k6 output (88.6 MB) is outside Git, in `benchmarks/raw-archive/pilot-2/` on the
benchmark Mac only; SHA-256 of its single part: `a009f92134b679c1951540c274d3e9850d568010cecfc06b1ab7631449029dee`.
