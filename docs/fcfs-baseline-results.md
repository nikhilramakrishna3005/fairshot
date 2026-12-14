# FCFS baseline results (Task 04)

- **Status:** Measured on 2026-12-14. These are **first-come-first-served (FCFS) baseline
  results only**: Cinéva's current booking flow with no queue and no offers. FairShot is not
  implemented, so no FairShot result and no comparison exists yet.
- **Raw data and generated reports:** [`benchmarks/results/20261214-f9e23a1/`](../benchmarks/results/20261214-f9e23a1/):
  [opening drop](../benchmarks/results/20261214-f9e23a1/fcfs-opening-drop/report.md) and
  [released inventory](../benchmarks/results/20261214-f9e23a1/fcfs-released-inventory/report.md).
  Every number below is copied from those reports; every run is included.
- **Method:** [`benchmark-methodology.md`](benchmark-methodology.md); harness:
  [`benchmark-environment.md`](benchmark-environment.md) §5.

## Setup

| Item | Value |
|---|---|
| Harness commit | `f9e23a1` (k6 v1.4.2, plan generator v1) |
| Host | One cloud VM: 4 vCPU, 16 GiB. k6, nginx, the backend and PostgreSQL all ran on it. |
| Benchmark stack | Isolated `fairshot-bench` project; hold TTL 15 s; minimum time left to pay 5 s; other settings are application defaults |
| Data | Seed `fairshot-task03`: one showtime with 500 seats; 2,000 accounts (1,600 humans, 200 sniper bots, 200 hoarders) |
| Demand | Every participant wants exactly one seat; one seat per hold for every role |
| Runs | Smoke run, then 5 repetitions per scenario with seeds `<scenario>-s1` … `-s5` |

## Correctness

**All 10 measured runs and both smoke runs passed the invariant checker.** Every measured run
booked exactly 500 seats in 500 bookings, with 500 captured charges matching 500 succeeded
payments, and declined attempts matched by declined ledger entries. No payment was left `PENDING`
or `UNKNOWN` after the load (0 before and 0 after the post-run poll in every run): every provider
timeout was resolved by the client's own polling.

## Opening drop

All participants compete when sales open at `t0`: sniper bots at 0 s, humans within 0–3 s,
hoarders within 0–1.5 s.

| Metric | Median | Min–max (5 runs) |
|---|---|---|
| Human success rate | 18.8% | 18.8%–18.8% |
| Human success, 20 ms delay bucket | 25.3% | 23.0%–26.0% |
| Human success, 100 ms delay bucket | 19.9% | 19.5%–20.6% |
| Human success, 250 ms delay bucket | 11.1% | 10.5%–12.6% |
| Sniper bot success rate | 100% | 100%–100% |
| Bot share of all booked seats (of 500) | 40.0% | 40.0%–40.0% |
| Bot share of initial inventory (of seats booked from the initial inventory, 412–425 per run) | 44.2% | 39.3%–45.4% |
| Bot share of released inventory (of 75–88 released seats booked per run) | 18.5% | 14.5%–43.6% |
| Seats booked from released inventory | 81 | 75–88 |
| Hoarded seat-minutes | 32.0 | 25.8–33.8 |
| Seconds until every seat had been held once | 6.2 | 5.8–10.4 |
| p95 latency: seat map / hold / pay (ms) | 1,082 / 1,690 / 1,982 | p95 max 2,241 / 3,415 / 3,891 |

What the numbers show, without extrapolation:

- **Speed decides who among the humans books.** With identical behavior apart from the
  client-side delay before each request, humans with a 20 ms delay booked more often than humans
  with a 250 ms delay in every run: 1.8 to 2.4 times as often per run, 2.3 times on the medians.
- **Sniper bots never missed.** All 200 booked in all 5 runs, although bots are 10% of
  participants and seats cover 25% of them.
- **The human total is fixed by the workload.** Each sniper wants one seat and always gets it,
  and hoarders never pay, so humans always end with the remaining 300 seats (18.75%). Only the
  distribution among humans varies.
- **Released seats** (81 median, from expired hoarder holds) went mostly to humans who were still
  retrying, because most snipers had already booked their one seat.

## Released inventory

A setup cohort of 300 fillers and 200 hoarders takes the seats at `t0`. Hoarder holds expire after
15 s and become the released inventory. Contenders (1,300 humans arriving over 5–35 s and 200
sniper bots polling from 5 s) compete for those seats.

| Metric | Median | Min–max (5 runs) |
|---|---|---|
| Bot share of released inventory among contenders (setup cohort excluded) | 97.9% | 94.4%–99.5% |
| Bot share of all released seats booked (setup cohort included) | 97.4% | 92.9%–97.9% |
| Seats booked from released inventory | 194 | 192–198 |
| Contending human success rate | 0.3% | 0.1%–0.8% |
| Sniper bot success rate | 100% | 96%–100% |
| Released seats booked by snipers / humans / fillers | 188 / 4 / 3 | |
| Hoarded seat-minutes | 48.8 | 48.2–49.5 |
| p95 latency: seat map / hold / pay (ms) | 84 / 467 / 686 | p95 max 129 / 707 / 938 |

- **Polling wins released seats.** Snipers polling every 0.5 s took almost every seat freed by
  expiring holds, within about 5 s of the expiry (see the cumulative bookings chart). Humans
  refreshing every 3–6 s booked a median of 4 of the 1,300.

## Review corrections (2026-12-14, before merge)

A review of these results checked every share against the raw per-run CSVs. No value was wrong,
but two labels hid their denominators, and the reports now state them:

- **"Bot share of initial inventory" is not bots' share of all bookings.** Its denominator is the
  seats booked from the initial inventory only (412–425 per run in the opening drop), because
  75–88 seats per run were booked from released inventory instead. In the median run, snipers
  booked 185 of 419 initial-inventory seats (44.2%) and 15 of 81 released seats; their share of
  all 500 booked seats is 200 / 500 = **40.0% in every opening-drop run**. The reports now also
  show that share.
- **Released-inventory denominator.** The original released share counts every released seat,
  including 1–4 per run booked by the setup cohort (fillers retrying after a failed setup hold).
  Excluding the setup cohort, snipers took **97.9%** (median, 94.4%–99.5%) of the released seats
  that contenders booked. Both values are now reported.
- **Unclaimed setup seats are excluded from released-inventory metrics,** as intended. In the
  released-inventory scenario, every initial-inventory booking was a seat never held by anyone
  before (for example 306 of 306 in run 1), and every released-seat booking's previous holder was
  a hoarder (194 of 194 in run 1; all runs alike). The 8–12 leftover setup seats therefore count
  as initial inventory.
- **Raw results.** Every run directory keeps the plan, database exports, invariant output, k6
  summary and run metadata. k6's raw JSON stream was reduced by design, not kept: every request's
  time, endpoint, role, status and duration is preserved in `requests.csv.gz`, and response codes
  and outcomes are aggregated in `responses.csv` and `outcomes.csv`. k6's other per-request timing
  breakdowns (connect, wait, receive) and byte counts were dropped.

The reports were regenerated from the stored run data by report generator commit `3fe3d83`; the
run data itself is unchanged.

## Limitations (read before citing)

1. **One shared 4-vCPU host.** k6 with 2,000 virtual users ran on the same machine as the
   application stack. Absolute latencies, especially the 1–2 s p95 in the opening drop, reflect
   this contention and are not capacity measurements. Comparisons are only meaningful against
   future runs on the same setup.
2. **Delays are client-side, not network latency.** Each bucket adds a fixed wait before every
   request; round-trip time, jitter and loss are not modelled.
3. **Run 1 of the opening drop was slower:** its p95 latencies (2.2 / 3.4 / 3.9 s for seat map /
   hold / pay) are 1.6 to 2.1 times those of runs 2–5. The cause was not investigated (a JVM warm-up
   after an idle period is possible but unverified). It is included in every aggregate, and it
   is the run with the highest bot share of released inventory (43.6%).
4. **The setup cohort did not exactly exhaust the inventory.** In the released-inventory scenario,
   a few fillers and hoarders failed to obtain a hold within their session (median 3 and 5), so
   about 8–12 initial seats remained when snipers arrived at 5 s. Snipers booked them (median
   12), which is the 3.9% bot share of initial inventory there.
5. **Bots respect the opening time.** FCFS has no server-side sales-opening time; the workload
   simply starts every participant at or after `t0`. Real bots could send requests earlier.
6. **Scripted behavior.** Bots, humans and hoarders follow fixed scripts with one account each;
   seats are picked at random among available ones; hoarders hold once and do not re-hold.
7. **Benchmark-only settings.** The 15 s hold TTL and 5 s payment minimum differ from the
   application defaults (8 min, 60 s), and the benchmark database records every seat change with
   a trigger. Both apply identically to every policy.
8. **No warm-up run was excluded,** and all runs are reported.
