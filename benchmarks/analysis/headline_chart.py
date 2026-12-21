#!/usr/bin/env python3
"""Draws the README's headline chart from the recomputed numbers of the 40 accepted runs.

  headline_chart.py [--numbers FILE] [--output DIR]

Reads benchmarks/results/research-summary-1/headline-numbers.json (written by headline_numbers.py) and writes
headline-opening-drop.png and .svg. It shows the extended-patience opening drop next to the seats sold when customers
leave within a minute, so the condition in which FairShot fails is always in the same picture. The original comparison
figures in benchmarks/results/comparison-1/figures/ are not touched.
"""
import argparse
import json
from pathlib import Path
from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
NUMBERS = REPO / "benchmarks/results/research-summary-1/headline-numbers.json"
OUTPUT = REPO / "docs/figures"
SEATS, PAYING = 500, 1800
# If everyone who would pay had the same chance: 500 seats for 1,800 paying participants.
EQUAL_CHANCE = SEATS / PAYING
POLICIES = {"fcfs": "First come, first served", "fairshot": "FairShot"}
# The colors of the comparison figures (report/compare.py), copied so this script does not import the report code.
COLORS = {"fcfs": "#257de0", "fairshot": "#f47230"}
INK, MUTED, GRID = "#191919", "#666666", "#e6e6e6"


def runs(numbers, condition, policy, key):
    return [run[key] for run in numbers[condition]["opening-drop"][policy]]


def headline(numbers):
    """Medians of the five runs per policy: the values the chart shows."""
    return {
        policy: {
            "humans": median(runs(numbers, "extended", policy, "humans")),
            "snipers": median(runs(numbers, "extended", policy, "snipers")),
            "sold_extended": SEATS * median(runs(numbers, "extended", policy, "sold")),
            "sold_original": SEATS * median(runs(numbers, "original", policy, "sold")),
        }
        for policy in POLICIES
    }


def style(ax, title):
    ax.set_title(title, loc="left", fontsize=11, color=INK, pad=10)
    ax.spines[["top", "right", "left"]].set_visible(False)
    ax.spines["bottom"].set_color(MUTED)
    ax.tick_params(colors=MUTED, length=0)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def bars(ax, groups, values, scale, label):
    """values[policy][group] -> (median, runs). Thin bars with each run as a dot, the median labelled above."""
    width = 0.34
    for offset, policy in zip((-width / 2 - 0.02, width / 2 + 0.02), POLICIES):
        for x, group in enumerate(groups):
            middle, single = values[policy][group]
            ax.bar(x + offset, middle * scale, width, color=COLORS[policy], label=POLICIES[policy] if x == 0 else None)
            ax.scatter([x + offset] * len(single), [v * scale for v in single], s=12, color="white", edgecolors=INK, linewidths=0.7, zorder=3)
            ax.text(x + offset, middle * scale + scale * 0.03, label(middle * scale), ha="center", va="bottom", fontsize=9.5, color=INK)
    ax.set_xticks(range(len(groups)), [g.replace(" (", "\n(") for g in groups], fontsize=9.5, color=INK)


def draw(numbers, out):
    fig, (left, right) = plt.subplots(1, 2, figsize=(11.5, 4.8), layout="constrained", gridspec_kw={"width_ratios": [1.35, 1]})

    groups = ["Simulated humans", "Simulated sniper bots"]
    keys = {"Simulated humans": "humans", "Simulated sniper bots": "snipers"}
    values = {p: {g: (median(r := runs(numbers, "extended", p, keys[g])), r) for g in groups} for p in POLICIES}
    bars(left, groups, values, 100, lambda v: f"{v:.1f}%" if v < 99.95 else "100%")
    left.axhline(100 * EQUAL_CHANCE, color=INK, linewidth=1, linestyle="--")
    left.text(0.5, 100 * EQUAL_CHANCE + 2, f"Equal chance for\neveryone who pays:\n{100 * EQUAL_CHANCE:.1f}%", ha="center", va="bottom", fontsize=8.5, color=INK)
    left.set_ylim(0, 112)
    left.set_ylabel("Got a booking (%)", color=MUTED)
    style(left, "Customers wait up to 10 minutes: who got a booking")

    groups = ["Wait up to 10 min", "Leave within 1 min (original condition)"]
    keys = {groups[0]: "extended", groups[1]: "original"}
    values = {p: {g: (median(r := runs(numbers, keys[g], p, "sold")), r) for g in groups} for p in POLICIES}
    bars(right, groups, values, SEATS, lambda v: f"{v:.0f}")
    right.annotate("FairShot fails:\n2 of 500 sold", xy=(1.2, 70), xytext=(1.2, 230), ha="center", fontsize=9.5, color=INK, weight="bold",
                   arrowprops={"arrowstyle": "->", "color": INK, "linewidth": 1})
    right.set_ylim(0, SEATS * 1.12)
    right.set_ylabel("Seats sold of 500", color=MUTED)
    style(right, "Seats sold, by customer patience")

    handles, names = left.get_legend_handles_labels()
    fig.legend(handles, names, frameon=False, ncols=2, loc="outside upper left", fontsize=9.5)
    fig.get_layout_engine().set(rect=(0, 0.05, 1, 0.95))
    fig.text(0.01, 0.012, "Opening drop: 500 seats, 2,000 simulated participants. Bars: median of five runs per policy and condition; dots: single runs. "
             "The two patience conditions are separate experiments, measured before the C9 fix.", fontsize=7.5, color=MUTED)
    out.mkdir(parents=True, exist_ok=True)
    fig.savefig(out / "headline-opening-drop.png", dpi=200, facecolor="white")
    fig.savefig(out / "headline-opening-drop.svg", facecolor="white", metadata={"Date": None})
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--numbers", type=Path, default=NUMBERS)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    numbers = json.loads(args.numbers.read_text())
    draw(numbers, args.output)
    for policy, value in headline(numbers).items():
        print(f"{POLICIES[policy]}: humans {100 * value['humans']:.1f}%, snipers {100 * value['snipers']:.1f}%, "
              f"sold {value['sold_extended']:.0f} (wait up to 10 min) and {value['sold_original']:.0f} (leave within 1 min)")


if __name__ == "__main__":
    main()
