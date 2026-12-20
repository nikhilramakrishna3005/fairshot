#!/usr/bin/env python3
"""How much does one person gain in the draw by entering with K accounts? Offline; needs no running system.

Usage: account_multiplicity.py --output DIR [--others 2000] [--draws 100000] [--seed TEXT] [--jobs N]

One adversary enters K accounts against N other customers with one account each. Every draw runs the benchmark's
verified reimplementation of the server's lottery (workload/draw.py) on N+K entries with its own seed. The analysis
compares how often at least one adversarial account reaches the first 1, 10 and 500 ranks with the hypergeometric
probability. It covers ranks only: admission and booking are not simulated.

Writes results.json, summary.csv, summary.md and figures into a new directory. Results and design:
docs/account-multiplicity-results.md.
"""

import argparse
import csv
import hashlib
import json
import math
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

BENCH = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(BENCH / "workload"), str(BENCH / "report")]
from draw import draw_seed, rank_order  # noqa: E402

ACCOUNTS = (1, 10, 50, 100)
FIRST = (1, 10, 500)
# Where the adversary's entries stand in arrival order. "first" is the main analysis: a bot joins before anyone else.
PLACEMENTS = ("first", "last", "spread")
Z95 = 1.959963984540054
SIGNIFICANCE = 0.05


# --- Theory ---------------------------------------------------------------------------------------------------------

def p_first(others, accounts):
    """K/(N+K): the first rank is equally likely to go to any entry."""
    return accounts / (others + accounts)


def p_any(others, accounts, first):
    """At least one of K accounts among the first m ranks: 1 - C(N, m) / C(N+K, m), as a product without huge numbers."""
    none = 1.0
    for rank in range(min(first, others + accounts)):
        none *= max(0, others - rank) / (others + accounts - rank)
    return 1 - none


def expected_accounts(others, accounts, first):
    return first * accounts / (others + accounts)


def variance_accounts(others, accounts, first):
    total = others + accounts
    return first * (accounts / total) * (others / total) * (total - first) / (total - 1)


# --- Uncertainty ----------------------------------------------------------------------------------------------------

def wilson(hits, draws):
    """95% confidence interval of a proportion; stays sensible near 0 and 1."""
    share, z2 = hits / draws, Z95 * Z95
    middle = (share + z2 / (2 * draws)) / (1 + z2 / draws)
    half = Z95 * math.sqrt(share * (1 - share) / draws + z2 / (4 * draws * draws)) / (1 + z2 / draws)
    return max(0.0, middle - half), min(1.0, middle + half)


def binomial_p_value(hits, draws, p):
    """Exact two-sided test: the probability of a count at most as likely as the observed one."""
    if p in (0, 1):
        return float(hits == draws * p)

    def log_pmf(k):
        return (math.lgamma(draws + 1) - math.lgamma(k + 1) - math.lgamma(draws - k + 1)
                + k * math.log(p) + (draws - k) * math.log1p(-p))
    limit = log_pmf(hits) + 1e-9
    return min(1.0, math.fsum(math.exp(v) for v in map(log_pmf, range(draws + 1)) if v <= limit))


# --- Simulation -----------------------------------------------------------------------------------------------------

def adversary_entries(others, accounts, placement):
    """Entry ids 1..N+K are the arrival order."""
    total = others + accounts
    if placement == "first":
        return frozenset(range(1, accounts + 1))
    if placement == "last":
        return frozenset(range(others + 1, total + 1))
    return frozenset((2 * i + 1) * total // (2 * accounts) + 1 for i in range(accounts))


def simulate_chunk(task):
    """For each placement: hits per m, accounts per m, and the best adversarial rank of every draw."""
    others, accounts, seed, start, stop = task
    entries = {p: adversary_entries(others, accounts, p) for p in PLACEMENTS}
    hits = {p: dict.fromkeys(FIRST, 0) for p in PLACEMENTS}
    counts = {p: dict.fromkeys(FIRST, 0) for p in PLACEMENTS}
    best = []
    for draw in range(start, stop):
        order = rank_order(range(1, others + accounts + 1), draw_seed(f"{seed}:k{accounts}:{draw}"))
        for placement, owned in entries.items():
            for first in FIRST:
                found = len(owned.intersection(order[:first]))
                hits[placement][first] += found > 0
                counts[placement][first] += found
        best.append(next(rank for rank, entry in enumerate(order, 1) if entry in entries["first"]))
    return hits, counts, best


def simulate(others, accounts, draws, seed, jobs=1, chunk=500):
    tasks = [(others, accounts, seed, start, min(start + chunk, draws)) for start in range(0, draws, chunk)]
    if jobs == 1:
        parts = list(map(simulate_chunk, tasks))
    else:
        with ProcessPoolExecutor(jobs) as pool:
            parts = list(pool.map(simulate_chunk, tasks))
    add = lambda part: {p: {m: sum(x[part][p][m] for x in parts) for m in FIRST} for p in PLACEMENTS}  # noqa: E731
    best = [rank for part in parts for rank in part[2]]
    return {"hits": add(0), "accounts_found": add(1), "best_rank_sha256": hashlib.sha256(",".join(map(str, best)).encode()).hexdigest()}


def analyze(others, draws, seed, jobs):
    rows = []
    digests = {}
    for accounts in ACCOUNTS:
        result = simulate(others, accounts, draws, seed, jobs)
        digests[str(accounts)] = result["best_rank_sha256"]
        for placement in PLACEMENTS:
            for first in FIRST:
                hits, p = result["hits"][placement][first], p_any(others, accounts, first)
                low, high = wilson(hits, draws)
                found = result["accounts_found"][placement][first]
                rows.append({
                    "accounts": accounts, "entries": others + accounts, "first_ranks": first, "placement": placement, "draws": draws,
                    "hits": hits, "expected_hits": draws * p, "observed": hits / draws, "theory": p, "ci_low": low, "ci_high": high,
                    "p_value": binomial_p_value(hits, draws, p),
                    "mean_accounts": found / draws, "expected_accounts": expected_accounts(others, accounts, first),
                    "mean_accounts_se": math.sqrt(variance_accounts(others, accounts, first) / draws),
                    "other_customer_theory": min(1.0, first / (others + accounts)),
                    # Ranks that the adversary did not take went to the N others.
                    "other_customer_observed": (first * draws - found) / (others * draws),
                })
        print(f"K={accounts}: {draws} draws done", flush=True)
    return {"others": others, "draws_per_configuration": draws, "seed": seed, "best_rank_sha256": digests, "rows": rows}


def check(rows):
    """Consistent with theory if no comparison is significant after Bonferroni correction."""
    main = [r for r in rows if r["placement"] == "first"]
    threshold = SIGNIFICANCE / len(main)
    return {
        "comparisons": len(main), "threshold": threshold, "smallest_p_value": min(r["p_value"] for r in main),
        "inside_95_interval": sum(r["ci_low"] <= r["theory"] <= r["ci_high"] for r in main),
        "consistent": all(r["p_value"] >= threshold for r in main),
        "all_placements": {"comparisons": len(rows), "threshold": SIGNIFICANCE / len(rows), "smallest_p_value": min(r["p_value"] for r in rows),
                           "consistent": all(r["p_value"] >= SIGNIFICANCE / len(rows) for r in rows)},
    }


# --- Output ---------------------------------------------------------------------------------------------------------

def percent(value):
    """Three significant digits, and never 100% for a value below it."""
    text = f"{100 * value:.3g}" if value < 0.1 else f"{100 * value:.2f}"
    return ">99.99%" if value < 1 and text == "100.00" else f"{text}%"


def summary(data):
    main = [r for r in data["rows"] if r["placement"] == "first"]
    lines = ["# Account multiplicity: result tables", "",
             f"Generated by `benchmarks/analysis/account_multiplicity.py`. N = {data['others']:,} other customers with one account each, "
             f"{data['draws_per_configuration']:,} draws per K, seed `{data['seed']}`. Ranks only; no admission or booking.", "",
             "## At least one adversarial account in the first m ranks", "",
             "| K | Entries N+K | First m ranks | Expected draws | Observed draws | Theory | Observed (95% interval) | Exact p-value |", "|---|---|---|---|---|---|---|---|"]
    lines += [f"| {r['accounts']} | {r['entries']:,} | {r['first_ranks']} | {r['expected_hits']:,.1f} | {r['hits']:,} | {percent(r['theory'])} | "
              f"{percent(r['observed'])} ({percent(r['ci_low'])} to {percent(r['ci_high'])}) | {r['p_value']:.2f} |" for r in main]
    lines += ["", "## Accounts in the first m ranks, and what is left for others", "",
              "| K | First m ranks | Adversarial accounts, expected | Adversarial accounts, observed mean (standard error) | One other customer, theory | One other customer, observed |",
              "|---|---|---|---|---|---|"]
    lines += [f"| {r['accounts']} | {r['first_ranks']} | {r['expected_accounts']:.4f} | {r['mean_accounts']:.4f} ({r['mean_accounts_se']:.4f}) | "
              f"{percent(r['other_customer_theory'])} | {percent(r['other_customer_observed'])} |" for r in main]
    lines += ["", "## Does the arrival position matter?", "", "Same draws; the adversary's accounts arrive first, last or evenly spread.", "",
              "| K | First m ranks | Theory | First | Last | Spread |", "|---|---|---|---|---|---|"]
    for r in main:
        same = {x["placement"]: x for x in data["rows"] if (x["accounts"], x["first_ranks"]) == (r["accounts"], r["first_ranks"])}
        lines.append(f"| {r['accounts']} | {r['first_ranks']} | {percent(r['theory'])} | " + " | ".join(percent(same[p]["observed"]) for p in PLACEMENTS) + " |")
    c = data["check"]
    lines += ["", f"Consistency rule, fixed in the code: no exact p-value below 0.05 divided by the number of comparisons. Main analysis: smallest p-value "
              f"{c['smallest_p_value']:.3f} of {c['comparisons']}, threshold {c['threshold']:.4f}, **{'consistent' if c['consistent'] else 'NOT consistent'} with theory**; "
              f"{c['inside_95_interval']} of {c['comparisons']} intervals contain the theoretical value. All positions: smallest {c['all_placements']['smallest_p_value']:.4f} "
              f"of {c['all_placements']['comparisons']}, threshold {c['all_placements']['threshold']:.4f}, "
              f"{'consistent' if c['all_placements']['consistent'] else 'NOT consistent'}.", ""]
    return "\n".join(lines)


def draw_figures(data, out):
    import compare as c
    plt = c.plt
    plt.rcParams["svg.hashsalt"] = "fairshot"
    others, draws = data["others"], data["draws_per_configuration"]
    adversary, customer = c.SERIES[1], c.SERIES[0]
    main = [r for r in data["rows"] if r["placement"] == "first"]

    def save(fig, name, note):
        fig.get_layout_engine().set(rect=(0, 0.06, 1, 0.94))
        fig.text(0.01, 0.012, note, fontsize=8, color=c.MUTED)
        fig.savefig(out / f"{name}.png", dpi=200, facecolor="white")
        fig.savefig(out / f"{name}.svg", facecolor="white", metadata={"Date": None})
        plt.close(fig)

    fig, axes = plt.subplots(1, 3, figsize=(12, 4.2), layout="constrained")
    for ax, first in zip(axes, FIRST, strict=True):
        ks = range(0, max(ACCOUNTS) + 1)
        ax.plot(ks, [100 * p_any(others, k, first) for k in ks], color=c.INK, linewidth=1.4, label="Theory")
        rows = [r for r in main if r["first_ranks"] == first]
        ax.errorbar([r["accounts"] for r in rows], [100 * r["observed"] for r in rows],
                    yerr=[[100 * (r["observed"] - r["ci_low"]) for r in rows], [100 * (r["ci_high"] - r["observed"]) for r in rows]],
                    fmt="o", markersize=7, color=adversary, ecolor=c.INK, elinewidth=1.2, capsize=4, zorder=3, label="Simulated, 95% interval")
        for r in rows:
            offset, align = ((9, -4), "left") if r["accounts"] == 1 else ((9, -13), "left") if r["accounts"] == 10 else \
                ((0, -17), "center") if first == 500 else ((-8, 8), "right")
            ax.annotate(percent(r["observed"]), (r["accounts"], 100 * r["observed"]), xytext=offset, textcoords="offset points", ha=align,
                        fontsize=8.5, color=c.INK)
        c.style(ax, "First rank" if first == 1 else f"First {first} ranks")
        ax.set_xlabel("Accounts of the adversary (K)", color=c.MUTED)
        top = 112 if first == 500 else 120 * max(r["ci_high"] for r in rows)
        ax.set_ylim(-0.05 * top, top)
        ax.set_xlim(-3, 113)
    axes[0].set_ylabel("Draws with at least one\nadversarial account (%)", color=c.MUTED)
    axes[0].legend(frameon=False, loc="upper left", fontsize=9)
    save(fig, "1-probability-by-accounts", f"N = {others:,} other customers, {draws:,} draws per K. The vertical scales differ. Rank only: not admission, not booking.")

    fig, axes = plt.subplots(1, 2, figsize=(11, 4.4), layout="constrained", sharey=True)
    rows = [r for r in main if r["first_ranks"] == 10]
    per_account = [(100 * r["mean_accounts"] / r["accounts"], 100 * r["other_customer_observed"]) for r in rows]
    per_person = [(100 * r["observed"], 100 * r["other_customer_observed"]) for r in rows]
    for ax, title, values in ((axes[0], "Per account: equal", per_account), (axes[1], "Per person: not equal", per_person)):
        for offset, color, label, index in ((-0.2, customer, "Another customer (1 account)", 1), (0.2, adversary, "The adversary (K accounts)", 0)):
            xs = [i + offset for i in range(len(rows))]
            ys = [v[index] for v in values]
            ax.bar(xs, ys, 0.37, color=color, label=label)
            for x, y in zip(xs, ys, strict=True):
                ax.annotate(f"{y:.2f}%" if y < 10 else f"{y:.1f}%", (x, y), xytext=(0, 4), textcoords="offset points", ha="center", fontsize=8.5, color=c.INK)
        ax.set_xticks(range(len(rows)), [f"K = {r['accounts']}" for r in rows])
        c.style(ax, title)
    axes[0].set_ylabel("Chance of a rank in the first 10 (%)", color=c.MUTED)
    axes[0].legend(frameon=False, loc="upper left", fontsize=9)
    save(fig, "2-per-account-and-per-person", f"Simulated; N = {others:,} other customers, {draws:,} draws per K. Left: one account. Right: at least one account of the person.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--others", type=int, default=2000, help="N: other customers, one account each")
    parser.add_argument("--draws", type=int, default=100_000, help="independent draws per K")
    parser.add_argument("--seed", default="account-multiplicity-1")
    parser.add_argument("--jobs", type=int, default=os.cpu_count(), help="processes; does not change the result")
    args = parser.parse_args(argv)
    if args.output.exists():
        parser.error(f"{args.output} exists; results are never overwritten")
    if args.draws < 1 or args.others < max(FIRST):
        parser.error(f"--draws must be positive and --others at least {max(FIRST)}")
    data = analyze(args.others, args.draws, args.seed, args.jobs)
    data["check"] = check(data["rows"])
    (args.output / "figures").mkdir(parents=True)
    (args.output / "results.json").write_text(json.dumps(data, indent=1) + "\n")
    with open(args.output / "summary.csv", "w", newline="") as handle:
        writer = csv.DictWriter(handle, data["rows"][0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(data["rows"])
    (args.output / "summary.md").write_text(summary(data))
    draw_figures(data, args.output / "figures")
    print(f"wrote {args.output}; consistent with theory: {data['check']['consistent']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
