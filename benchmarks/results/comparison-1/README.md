# Consolidated comparison of FCFS and FairShot (Task 09C)

Made from 40 recorded runs: `measurements-1/original` and `measurements-2/extended`. No run was made for this directory.
**Application version: before the C9 deadlock fix** (commits `1387ecb` and `51e648e`, identical application code). These results do not describe later versions.
**Read the findings in [`docs/comparison-results.md`](../../../docs/comparison-results.md).**

| File | Content |
|---|---|
| `summary.md`, `summary.csv` | Every metric per condition and scenario, with contention tables; mean, median, sample SD, minimum, maximum |
| `<condition>/comparison-<scenario>/` | Full report with the value of every run |
| `figures/` | Five figures, PNG and SVG |
| `contention.json` | Lock waits, latency by phase, admission slots and long waits of every run (C5) |
| `verification.json` | The independent check of every run, with its source, commit and raw-output checksum |

The reports in `measurements-1/original` hold the same values. Only the direction of three lock metrics differs: a later rule stopped
crediting FairShot with fewer lock waits where it sold almost nothing.
