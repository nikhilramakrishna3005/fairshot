#!/usr/bin/env python3
"""Recomputes the numbers of docs/research-summary.md from the recorded runs, and writes its tables.

  headline_numbers.py --output FILE       recompute, compare with the published comparison, write the numbers
  headline_numbers.py --tables FILE       write the tables from FILE into docs/research-summary.md

Works on the exported bookings, holds, queue entries and requests of the 40 accepted measurements. It does not import
the code that made the published comparison (report/metrics.py, report/compare.py); it stops if a value differs.
"""

import argparse
import csv
import gzip
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from statistics import median, stdev

REPO = Path(__file__).resolve().parents[2]
RESULTS = REPO / "benchmarks/results"
DOCUMENT = REPO / "docs/research-summary.md"
SOURCES = {"original": "measurements-1/original", "extended": "measurements-2/extended"}
SCENARIOS = ("opening-drop", "released-inventory")
POLICIES = ("fcfs", "fairshot")
RUNS = range(1, 6)
# Name here: name in the published comparison.
PUBLISHED = {"sold": "utilization", "humans": "human_class_success", "snipers": "sniper_success", "sniper_share": "bot_share_all",
             "booking_p50_s": "reservation_p50", "booking_p95_s": "reservation_p95", "last_booking_s": "last_booking", "requests_per_s": "requests_per_s"}


def percentile(values, q):
    """Linear interpolation between the closest ranks."""
    values = sorted(values)
    if not values:
        return None
    at = (len(values) - 1) * q
    low = math.floor(at)
    return values[low] + (values[min(low + 1, len(values) - 1)] - values[low]) * (at - low)


def rows(path):
    with (gzip.open if path.suffix == ".gz" else open)(path, "rt", newline="") as handle:
        return list(csv.DictReader(handle))


def recompute(plan, accounts, bookings, requests, t0_ms, elapsed_s):
    """Everyone but snipers and hoarders is a human, including the released-inventory setup cohort ("filler")."""
    people = {p["ordinal"]: p for p in plan["participants"]}
    person = {a["user_id"]: people[int(a["ordinal"])] for a in accounts if int(a["ordinal"]) in people}
    winners = [person[b["user_id"]] for b in bookings]
    if len({p["ordinal"] for p in winners}) != len(winners):
        raise SystemExit("a participant has two bookings")

    def success(chosen):
        group = [p for p in people.values() if chosen(p)]
        return sum(chosen(p) for p in winners) / len(group)

    def human(p):
        return p["role"] in ("human", "filler")
    times = [(float(b["created_ms"]) - t0_ms - person[b["user_id"]]["startOffsetMs"]) / 1000 for b in bookings]
    durations = defaultdict(list)
    for request in requests:
        durations[request["endpoint"]].append(float(request["duration_ms"]))
    return {
        "sold": len(bookings) / plan["seatCount"], "humans": success(human), "snipers": success(lambda p: p["role"] == "sniper"),
        "sniper_share": sum(p["role"] == "sniper" for p in winners) / len(winners) if winners else None,
        "humans_by_delay": {str(ms): success(lambda p: p["role"] == "human" and p["latencyMs"] == ms) for ms in (20, 100, 250)},
        "booking_p50_s": percentile(times, 0.5), "booking_p95_s": percentile(times, 0.95),
        "last_booking_s": (max(float(b["created_ms"]) for b in bookings) - t0_ms) / 1000 if bookings else None,
        "requests": len(requests), "requests_per_s": len(requests) / elapsed_s,
        "hold_p95_ms": percentile(durations["hold"], 0.95), "pay_p95_ms": percentile(durations["pay"], 0.95),
    }


def read_run(directory):
    def load(name):
        return json.loads((directory / name).read_text())
    if not load("validity.json")["valid"]:
        raise SystemExit(f"{directory} is not valid")
    return recompute(load("plan.json"), rows(directory / "accounts.csv"), rows(directory / "bookings.csv"), rows(directory / "requests.csv.gz"),
                     load("drop.json")["t0_ms"], load("run.json")["k6_elapsed_s"])


def differences(numbers):
    """Where a recomputed value is not the published one."""
    found = []
    for condition in SOURCES:
        for scenario in SCENARIOS:
            data = json.loads((RESULTS / "comparison-1" / condition / f"comparison-{scenario}/comparison.json").read_text())
            for policy in POLICIES:
                runs = numbers[condition][scenario][policy]
                pairs = [(name, [r[name] for r in runs], data["metrics"][key][policy]["values"]) for name, key in PUBLISHED.items()]
                pairs += [(f"humans at {ms} ms", [r["humans_by_delay"][ms] for r in runs], data["success_by_bucket"][f"human:{ms}"][policy]["values"])
                          for ms in ("20", "100", "250")]
                found += [f"{condition} {scenario} {policy} {name}: {ours} and {theirs}" for name, ours, theirs in pairs
                          if len(ours) != len(theirs) or any((a is None) != (b is None) or a is not None and not math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9)
                                                             for a, b in zip(ours, theirs, strict=True))]
    return found


# --- Tables ---------------------------------------------------------------------------------------------------------

def spread(values, text):
    values = [v for v in values if v is not None]
    if not values:
        return "n/a"
    middle, low, high = text(median(values)), text(min(values)), text(max(values))
    return middle if low == high else f"{middle} ({re.sub(r'[^0-9.]+$', '', low)} to {re.sub(r'[^0-9.]+$', '', high)})"


def percent(value):
    return f"{100 * value:.1f}%"


def signed(value, unit):
    return f"{100 * value:+.1f}{unit}"


def change(fcfs, fairshot):
    """Median over the five pairs: absolute difference in percentage points, and relative change in percent."""
    points = median(b - a for a, b in zip(fcfs, fairshot, strict=True))
    relative = median(b / a - 1 for a, b in zip(fcfs, fairshot, strict=True)) if all(fcfs) else None
    return signed(points, " pp"), "n/a" if relative is None else signed(relative, "%")


def tables(numbers):
    def values(condition, scenario, policy, read):
        return [read(r) for r in numbers[condition][scenario][policy]]

    def line(label, condition, scenario, read, text=percent):
        fcfs, fairshot = (values(condition, scenario, p, read) for p in POLICIES)
        return f"| {label} | {spread(fcfs, text)} | {spread(fairshot, text)} |", fcfs, fairshot

    out = {}
    lines = ["| Extended patience | FCFS | FairShot | Difference (percentage points) | Relative change |", "|---|---|---|---|---|"]
    for scenario, name in zip(SCENARIOS, ("Opening drop", "Released inventory"), strict=True):
        for label, key in (("simulated humans with a booking", "humans"), ("simulated snipers with a booking", "snipers"), ("snipers' share of sold seats", "sniper_share")):
            text, fcfs, fairshot = line(f"{name}: {label}", "extended", scenario, lambda r, key=key: r[key])
            lines.append(text + " {} | {} |".format(*change(fcfs, fairshot)))
    out["success"] = lines

    lines = ["| Added delay | FCFS | SD | FairShot | SD | Difference (percentage points) | Relative change | FairShot higher in |", "|---|---|---|---|---|---|---|---|"]
    for ms in ("20", "100", "250"):
        fcfs, fairshot = (values("extended", "opening-drop", p, lambda r, ms=ms: r["humans_by_delay"][ms]) for p in POLICIES)
        higher = sum(b > a for a, b in zip(fcfs, fairshot, strict=True))
        lines.append("| {} ms | {} | {:.1f} pp | {} | {:.1f} pp | {} | {} | {} of 5 pairs |".format(
            ms, spread(fcfs, percent), 100 * stdev(fcfs), spread(fairshot, percent), 100 * stdev(fairshot), *change(fcfs, fairshot), higher))
    out["delay"] = lines

    lines = ["| Seats sold of 500 | FCFS | FairShot |", "|---|---|---|"]
    for condition, patience in (("original", ("60 s", "30 s")), ("extended", ("600 s", "570 s"))):
        for scenario, name, limit in zip(SCENARIOS, ("opening drop", "released inventory"), patience, strict=True):
            lines.append(line(f"{condition.capitalize()} patience, {name} (humans wait up to {limit})", condition, scenario, lambda r: r["sold"], lambda v: f"{500 * v:.0f}")[0])
    out["utilization"] = lines

    lines = ["| Extended patience | Opening drop, FCFS | Opening drop, FairShot | Released inventory, FCFS | Released inventory, FairShot |", "|---|---|---|---|---|"]
    for label, key, text in (("Start to confirmed booking, median", "booking_p50_s", lambda v: f"{v:.1f} s"), ("Start to confirmed booking, p95", "booking_p95_s", lambda v: f"{v:.1f} s"),
                             ("Last booking after", "last_booking_s", lambda v: f"{v:.0f} s"), ("Requests per run", "requests", lambda v: f"{v / 1000:.0f}k"),
                             ("Requests per second", "requests_per_s", lambda v: f"{v:.0f}"), ("Hold request, p95 response time", "hold_p95_ms", lambda v: f"{v:.0f} ms"),
                             ("Payment request, p95 response time", "pay_p95_ms", lambda v: f"{v:.0f} ms")):
        lines.append(f"| {label} | " + " | ".join(spread(values("extended", s, p, lambda r, key=key: r[key]), text) for s in SCENARIOS for p in POLICIES) + " |")
    out["cost"] = lines
    return {name: "\n".join(lines) for name, lines in out.items()}


def with_tables(document, numbers):
    for name, table in tables(numbers).items():
        document, count = re.subn(rf"(<!-- table:{name} -->\n).*?(<!-- /table -->)", lambda m, table=table: f"{m[1]}\n{table}\n\n{m[2]}", document, flags=re.S)
        if count != 1:
            raise SystemExit(f"the document needs exactly one place for the table {name}")
    return document


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--output", type=Path)
    action.add_argument("--tables", type=Path)
    args = parser.parse_args()
    if args.tables:
        DOCUMENT.write_text(with_tables(DOCUMENT.read_text(), json.loads(args.tables.read_text())))
        return 0
    numbers = {c: {s: {p: [read_run(RESULTS / source / f"{p}-{s}/run-{i}") for i in RUNS] for p in POLICIES} for s in SCENARIOS} for c, source in SOURCES.items()}
    found = differences(numbers)
    if found:
        raise SystemExit("recomputed values differ from the published comparison:\n" + "\n".join(found))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(numbers, indent=1) + "\n")
    print("40 runs recomputed; every compared value equals the published one")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
