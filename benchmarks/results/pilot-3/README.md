# Extended-condition pilots, third set, 2026-12-18 (Task 09C.2 recovery): NOT ACCEPTED

Four runs, 2,000 participants, 500 seats; same plans, seeds, settings and limits as `pilot-2`. Three are valid. The fourth is not,
so no measurement was started. Nothing was repeated.

| Scenario | Policy | Valid | Worst timer delay per participant, p95 (limit 100 ms) | Longest pause in completed requests |
|---|---|---|---|---|
| Opening drop | FCFS | yes | 31 ms | 100 ms |
| Opening drop | FairShot | yes | 20 ms | 51 ms |
| Released inventory | FCFS | yes | 26 ms | 116 ms |
| Released inventory | FairShot | **no** | **239 ms** | **301 ms, at 23:29:29** |

Every other check passed in all four runs.

## What happened at 23:29:29

macOS synchronized Contacts from 23:29:15 to 23:29:28 (system log), and `contactsd`, `AddressBookSourceSync`, `trustd` and `tccd` were
among the busiest processes in the sample taken at 23:29:28 (`background-activity.csv`). Google Chrome was closed, 82% of the memory was
free and about half of the CPU was idle.

The job runs every hour at about half past. Since the proxy fix it fell into four extended runs: two were valid (19:30, 21:30) and two failed
(22:30 in `measurements-1`, 23:29 here). No extended run without it failed. This is a consistent association from few cases, not
proof of the cause.

## Files

`environment.txt`, `host-samples.csv`, `background-activity.csv` (processes using at least 5% of a core). Raw k6 output in
`benchmarks/raw-archive/pilot-3/` on the benchmark Mac only, verified, SHA-256
`b5daa620498ba6093ccea86f1900b4df7deacb00c1090622d9af8bb9fc6db7ae`.
