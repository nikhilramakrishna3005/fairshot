# What one person gains by entering the draw with many accounts (Task 09D)

- **Status:** Complete, 2026-12-20. An offline simulation of the draw. No server, database or load test was run, and the application was not changed.
- **Data:** [`benchmarks/results/account-multiplicity-1`](../benchmarks/results/account-multiplicity-1/summary.md): every table, figure and raw count.

**Question:** how does a person's chance of an early place in the queue change when they control K accounts instead of one?

## 1. Findings

1. **More accounts mean more chances, almost in proportion.** With 100 accounts among 2,000 other customers, the chance of at least one place in the first
   10 is 38.7%, against 0.48% for a customer with one account: about 81 times as high.
2. **Ten accounts almost guarantee an early place somewhere.** The chance of at least one rank in the first 500 is 25.0% with one account, 94.3% with ten, and
   above 99.99% with fifty.
3. **The simulation is consistent with theory:** no statistically significant departure was detected. In theory every account has the same chance, and
   that is why the person with more accounts has more.
4. **Within the opening window, arrival order gives no theoretical advantage in rank,** because the draw ranks all its entries at random. The simulation
   detected no effect of joining first, last or in between. This does not apply to **late arrivals**: entries after the window are ranked
   behind the draw in the order they arrive, so among them an earlier arrival does get a better rank.

These are **ranks, not seats** (§2).

![Chance of at least one adversarial account in the first 1, 10 and 500 ranks](../benchmarks/results/account-multiplicity-1/figures/1-probability-by-accounts.png)

## 2. Rank, admission and booking are different things

| Stage | What it means | Covered here |
|---|---|---|
| **Rank** | The place the draw gives an entry | **yes** |
| **Admission** | Permission to hold one seat for a limited time, given in rank order, at most 10 outstanding at once | no |
| **Booking** | The customer noticed the admission in time, held a seat and paid | no |

Why these three cut-offs:

- **First rank:** the first entry in line.
- **First 10:** the entries admitted in the first round, if at least 10 seats are available.
- **First 500:** as many entries as the benchmark has seats. Such a rank is neither necessary nor sufficient for a seat. Entries that expire let later
  ranks move up, and an entry with a good rank can still miss its turn or fail to pay.

## 3. Method and assumptions

- **Population:** one adversary with K accounts (1, 10, 50, 100) and N = 2,000 other customers with one account each. The draw has N + K entries,
  so more adversarial accounts also make the draw larger.
- **Everyone joins during the opening window.** Later entries are not part of the draw; they follow in arrival order.
- **All K accounts are accepted.** FairShot allows one entry per account and does not know who owns an account.
- **Lottery:** the benchmark's reimplementation of the server's draw (`benchmarks/workload/draw.py`), which reproduced the ranks of all 20 FairShot
  measurements of Task 09C. It uses Java's seeded generator, as the benchmarks do. Production uses `SecureRandom`, which cannot be replayed; the theory applies
  to any unbiased generator.
- **Draws:** 100,000 per K, each with its own seed derived from `account-multiplicity-1`. That is ten times the required number, because the first rank at
  K = 1 is expected only once in 2,001 draws. The seed was fixed before the run and no result was discarded.
- **Adversary's position:** the accounts join first. The same draws were also evaluated with the accounts last and evenly spread.

**Theory.** The first rank goes to the adversary with probability K / (N + K). At least one of the first m ranks does so with the hypergeometric probability

> 1 − C(N, m) / C(N + K, m)

**Uncertainty.** Intervals are 95% Wilson intervals. The comparison with theory uses exact binomial tests. The rule was fixed in the code: the results count as
consistent if no p-value is below 0.05 divided by the number of comparisons.

## 4. Results

The denominator of every percentage is 100,000 draws.

| K | First m ranks | Expected draws with a hit | Observed | Theory | Observed (95% interval) |
|---|---|---|---|---|---|
| 1 | 1 | 50.0 | 47 | 0.050% | 0.047% (0.035 to 0.062) |
| 1 | 10 | 499.8 | 503 | 0.500% | 0.503% (0.461 to 0.549) |
| 1 | 500 | 24,987.5 | 24,711 | 24.99% | 24.71% (24.44 to 24.98) |
| 10 | 1 | 497.5 | 507 | 0.498% | 0.507% (0.465 to 0.553) |
| 10 | 10 | 4,875.9 | 4,851 | 4.88% | 4.85% (4.72 to 4.99) |
| 10 | 500 | 94,317.0 | 94,230 | 94.32% | 94.23% (94.08 to 94.37) |
| 50 | 1 | 2,439.0 | 2,534 | 2.44% | 2.53% (2.44 to 2.63) |
| 50 | 10 | 21,923.2 | 22,030 | 21.92% | 22.03% (21.77 to 22.29) |
| 50 | 500 | 99,999.9 | 100,000 | >99.99% | 100% (>99.99 to 100) |
| 100 | 1 | 4,761.9 | 4,732 | 4.76% | 4.73% (4.60 to 4.87) |
| 100 | 10 | 38,674.6 | 38,484 | 38.67% | 38.48% (38.18 to 38.79) |
| 100 | 500 | 100,000.0 | 100,000 | >99.99% | 100% (>99.99 to 100) |

**Consistent with theory; no statistically significant departure detected.** The smallest of the 12 p-values is 0.043; the threshold is 0.0042. Eleven of the 12 intervals contain the theoretical value. The
exception is K = 1 in the first 500 (24.71% against 24.99%); with 12 intervals of 95%, 0.6 misses are expected on average. With the
other two positions included, the smallest of 36 p-values is 0.043 and the threshold 0.0014.

This is not proof that the generator is unbiased. A bias too small for 100,000 draws, or one that affects other properties than these ranks, would not
show. Production's `SecureRandom` was not tested at all.

100% observed does not mean certain: at K = 50 the theory expects a miss about once in 1.4 million draws.

## 5. Why equal chances per account are not equal chances per person

The draw treats **accounts** equally. It cannot treat **people** equally, because it does not see them. Someone with 100 accounts holds 100 tickets.

![The same draws per account and per person](../benchmarks/results/account-multiplicity-1/figures/2-per-account-and-per-person.png)

| K | Adversary: at least one rank in the first 10 | Another customer | Ratio | First 500 | Another customer | Ratio |
|---|---|---|---|---|---|---|
| 1 | 0.50% | 0.50% | 1.0 | 25.0% | 25.0% | 1.0 |
| 10 | 4.88% | 0.498% | 9.8 | 94.3% | 24.9% | 3.8 |
| 50 | 21.9% | 0.488% | 45 | >99.99% | 24.4% | 4.1 |
| 100 | 38.7% | 0.476% | 81 | >99.99% | 23.8% | 4.2 |

Values are theoretical. For the first rank the ratio is exactly K.

**The small ratio for the first 500 is misleading.** A probability cannot exceed 100%, so it stops growing, but the number of places does not. With 100 accounts the
adversary expects 23.8 of the first 500 places (23.8 observed); another customer expects 0.24. That is again a factor of 100. Each account could hold its own
seat, because the limit of one seat per hold applies per account.

Everyone else pays for this, each a little: at K = 100 their chance of a place in the first 500 falls from 25.0% to 23.8%.

**What this means for FairShot.** Removing the advantage of speed does not remove the advantage of many accounts. The fairness results of Task 09C assume one
account per person. Equal chances per person need a check outside FairShot that each person enters once, such as identity verification
([`threat-model.md`](threat-model.md), T6).

## 6. Limitations

- **One adversary, and N fixed at 2,000.** Several adversaries, or other customers with more than one account, are not modelled.
- **Ranks only.** How many seats an adversary would book depends on whether all accounts react and pay in time, and on how many customers leave.
- **No cost of accounts.** Creating, verifying and running them is free in this model.
- The full-stack multiple-account experiment in [`benchmark-methodology.md`](benchmark-methodology.md) §5 has not been run.

## 7. Reproducing this

Needs only the Python environment of the benchmarks; no Docker and no k6. It takes about a minute on 8 cores, and the same seed gives identical numbers with any
number of processes.

```bash
benchmarks/.venv/bin/python benchmarks/analysis/account_multiplicity.py --output /tmp/account-multiplicity
diff /tmp/account-multiplicity/results.json benchmarks/results/account-multiplicity-1/results.json
(cd benchmarks/analysis && ../.venv/bin/python -m unittest)
```
