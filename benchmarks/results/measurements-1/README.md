# Comparative measurements, first set, 2026-12-18 (Task 09C.2): STOPPED after 27 of 40 runs

Benchmark and application files as validated by `pilot-2` (same harness hash), 2,000 participants, 500 seats, five seeds,
one build of the images for all runs. The set stopped at the first invalid run and accepts no more runs.

| Condition | Scenario | Valid pairs | Conclusions |
|---|---|---|---|
| Original | Opening drop | 5 of 5 | supported |
| Original | Released inventory | 5 of 5 | supported, except where the report says not comparable |
| Extended | Opening drop | 3 of 5; FairShot run-4 invalid | **none** |
| Extended | Released inventory | not started | none |

## Why it stopped

`extended/fairshot-opening-drop/run-4`: the p95 of each participant's worst timer delay was 104 ms; the limit is 100 ms.
Every other check passed. The limit was not changed and the run was not repeated.

Completed requests paused for 214 ms at 22:30:06 and 173 ms at 22:30:08. Nothing else in this run paused for more than
69 ms. The macOS system log shows a burst of Contacts synchronization (`AddressBookSourceSync`, `contactsd`, `tccd`) from
22:30:05 to 22:30:08. The same job ran every hour at about half past all evening. The match in time is close, but it does not prove
the cause. The job does not always cause a pause: the runs active at 19:30 and 21:30 were valid. The proxy, the memory
(77% free) and the CPU (over 55% idle around the pause) were not the problem. Google Chrome was open during the whole set.

## Results of the original condition (complete)

Median of five runs, minimum to maximum in brackets.

| | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |
|---|---|---|---|---|
| Seats booked of 500 | 500 (500-500) | 2 (1-3) | 500 (500-500) | 0 (0-2) |
| Success, humans and setup buyers | 18.75% | 0.06% (0-0.13%) | 18.75% | 0% (0-0.13%) |
| Sniper success | 100% | 0.5% | 100% | 0% |

**With the original patience FairShot leaves almost all seats unsold.** Participants leave at about the time the 60 s
registration window closes. FCFS sells everything, gives every sniper a seat, and favors fast humans: 24.7% succeed at 20 ms
delay, 11.3% at 250 ms.

**Read the lock-wait lines with care.** The reports list fewer lock waits "in favor of FairShot". In this condition FairShot
created at most three holds per run, so there was almost nothing to wait for. This says nothing about the cost of
serialization (C5), which only the extended condition can show. C5 stays open.

The extended tables cover three pairs. They are kept for the record and support no conclusion. The generated report lists
FairShot run-4 as "no partner"; it is also invalid.

## Files

Reports and charts: `<condition>/comparison-<scenario>/`. `host-samples.csv` and `environment.txt` as in `pilot-2`. Raw k6 output of
all 27 runs: 182 MB in `benchmarks/raw-archive/measurements-1/` on the benchmark Mac only, SHA-256
`aa2ae9f621d71bd2f3a4687d41f21c9082bf6ef11ae1d9b986d595405335ec60`, verified.
