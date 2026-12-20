#!/usr/bin/env python3
"""Compares FCFS and FairShot runs of one condition.

Usage: compare.py benchmarks/results/<set>/<condition> [--kind run|pilot|smoke] [--output DIR]

For every scenario that has both policies, writes into <output>/comparison-<scenario>[-<kind>]/:
comparison.json (everything), comparison.csv (one row per policy, run and metric), comparison.md and
charts. An existing directory is never overwritten. Runs are paired by seed: run i of both policies used
the same plan.

Runs that are not comparable (different plans, seed data, images, settings or host) are refused.
Invalid runs stay in every table, but a set that contains one supports no conclusion
(validate.py), and neither do smoke or pilot runs. Every metric is shown, whichever policy it favors.
"""

import argparse
import csv
import json
import statistics
from collections import namedtuple
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import metrics as m  # noqa: E402
import validate as v  # noqa: E402

POLICIES = ["fcfs", "fairshot"]
NAMES = {"fcfs": "FCFS", "fairshot": "FairShot"}
SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"]
COLORS = dict(zip(POLICIES, SERIES))
INK, MUTED, GRID = "#191919", "#666666", "#e6e6e6"
ROLE_ORDER = ["human", "filler", "sniper", "hoarder"]

PLANNED_RUNS = 5
# Below this difference in the share of seats sold, both policies sold practically the same inventory.
SOLD_TOLERANCE = 0.05


def get(path):
    def read(result):
        value = result
        for key in path.split("."):
            value = (value or {}).get(key)
        return value
    return read


def ratio_counts(result):
    """Bookings / humans in the fastest and the slowest delay bucket, behind the ratio."""
    buckets = sorted((int(k.split(":")[1]), b) for k, b in result["by_bucket"].items() if k.startswith("human:"))
    if len(buckets) < 2:
        return None
    return f"{buckets[0][1]['booked']}/{buckets[0][1]['participants']} and {buckets[-1][1]['booked']}/{buckets[-1][1]['participants']}"


def lock_wait_per_hold(result):
    """Connection-seconds spent waiting for a lock per hold created: contention in relation to the work done."""
    mean, elapsed = get("db_lock_waiters.mean")(result), result["generator"]["elapsed_s"]
    return None if mean is None or not elapsed or not result["holds"] else 1000 * mean * elapsed / result["holds"]


def always(reason):
    return dict.fromkeys(("opening-drop", "released-inventory"), reason)


COHORTS = ("under FCFS the setup cohort takes the initial seats before contenders arrive; under FairShot everyone is in one draw")
OTHER_POOL = "the policies release different numbers of seats to different competitors"
# Not a benefit or a cost in itself.
CONTEXT = always("context only")

# better: up, down, one (closest to 1), soonest (lower; never reaching it is worst) or None.
# denominator: what the value was computed from, per run. not_comparable: by scenario, why the two
# policies' values do not answer the same question; no direction is then reported.
# sold: the value describes only the seats sold, the customers served or the work that took, so a direction also requires that both
# policies sold the same share of the seats.
Metric = namedtuple("Metric", "group key label definition unit better read denominator not_comparable sold", defaults=({}, False))

GROUPS = {
    "end_to_end": ("End-to-end allocation", "Who ended up with a seat, from any source. This is the outcome of the whole policy: "
                   "draw or race, admission, and reallocation together. It does not show how fair reallocation is."),
    "initial": ("Initial inventory only", "Seats nobody had held before. In the released-inventory scenario these include seats the setup cohort "
                "left over. They say nothing about reallocation."),
    "released": ("Released inventory only", "Seats that another hold had before. Read the bot share of claims against the bots' share of the people "
                 "competing at that moment, within one policy; the two policies release seats to different people."),
    "service": ("Speed and service", "Times cover only participants who reached that step."),
    "load": ("Throughput and serialization (C5)", "Sampled or counted over the whole run. A policy that creates few holds has little to wait for, "
             "so lock waits are judged only when both policies sold the same share of the seats."),
    "health": ("Payments and errors", "Counted over the whole run."),
}

METRICS = [
    Metric("end_to_end", "human_success", "Human success", "humans with a booking / all humans in the plan", "%", "up",
           get("genuine_success_rate"), get("by_role.human.participants"),
           {"released-inventory": COHORTS + ", so humans outside the setup cohort start from unequal positions"}),
    Metric("end_to_end", "human_class_success", "Human success including the setup cohort", "humans and fillers with a booking / all humans and fillers",
           "%", "up", get("human_class_success_rate"), get("human_class_participants")),
    Metric("end_to_end", "sniper_success", "Sniper success", "snipers with a booking / all snipers in the plan; also low when few seats are sold",
           "%", None, get("by_role.sniper.success_rate"), get("by_role.sniper.participants"), CONTEXT),
    Metric("end_to_end", "fast_slow_ratio", "Fastest-to-slowest human success ratio",
           "success at the shortest delay / success at the longest; 1 is equal, undefined if the slowest got nothing", "ratio", "one",
           get("fastest_to_slowest_human_ratio"), ratio_counts, {"released-inventory": COHORTS}, True),
    Metric("end_to_end", "bot_share_all", "Bot share of all booked seats", "seats snipers booked / all booked seats", "%", "down",
           get("bot_share_all_bookings"), get("booked_seats"), {}, True),
    Metric("end_to_end", "utilization", "Inventory utilization", "seats booked when the run ended / all seats", "%", "up",
           get("inventory_utilization"), get("seats")),
    Metric("end_to_end", "ever_held", "Seats ever held", "seats held at least once / all seats", "%", "up", get("seats_ever_held_share"), get("seats")),
    Metric("initial", "bot_share_initial", "Bot share of initial inventory", "initial seats snipers booked / all initial seats booked", "%", "down",
           get("bot_share_initial"), get("bookings_initial"), {"released-inventory": COHORTS}, True),
    Metric("initial", "leftover", "Contender bookings of seats the setup cohort left", "initial seats booked by humans and snipers; released-inventory scenario only",
           "count", None, get("leftover_initial_bookings_by_contenders"), get("bookings_initial"), CONTEXT),
    Metric("released", "released_seats", "Released seats", "holds that ended without a booking", "count", None, get("released_seats"), get("holds"), CONTEXT),
    Metric("released", "released_reclaimed", "Released seats held again", "released seats that another hold took / released seats", "count", None,
           get("released_seats_claimed_again"), get("released_seats"), CONTEXT),
    Metric("released", "claims_bot", "Bot share of claims on released seats", "released seats taken by snipers / released seats taken", "%", None,
           get("released_only.bot_share_of_claims"), get("released_only.claims"), always(OTHER_POOL)),
    Metric("released", "claims_expected", "Bots' share of those competing for them",
           "mean over claims of snipers / participants present without a hold so far; the bot share if all had the same chance", "%", None,
           get("released_only.bot_share_of_competitors"), get("released_only.claims"), always(OTHER_POOL)),
    Metric("released", "competitors", "Participants competing per released seat", "mean over claims", "count", None,
           get("released_only.competitors_mean"), get("released_only.claims"), always(OTHER_POOL)),
    Metric("released", "bot_share_released", "Bot share of bookings from released seats", "released seats snipers booked / all released seats booked", "%", None,
           get("bot_share_released"), get("bookings_released"), always(OTHER_POOL)),
    Metric("released", "released_idle_p50", "Released seat idle time, median", "end of a hold to the next hold on that seat; seats never held again are excluded", "s", None,
           get("released_seat_idle_s.p50"), get("released_seat_idle_s.count"), always(OTHER_POOL)),
    Metric("released", "hoarded", "Hoarded seat-minutes", "time seats spent in holds that ended without a booking; also low when few seats are held", "min", None,
           get("hoarded_seat_minutes"), get("released_seats"), CONTEXT),
    Metric("service", "reservation_p50", "Time to reservation, median", "planned start to confirmed booking; participants with a booking only", "s", "down",
           get("seconds_to_reservation.p50"), get("seconds_to_reservation.count"), {}, True),
    Metric("service", "reservation_p95", "Time to reservation, p95", "as above", "s", "down",
           get("seconds_to_reservation.p95"), get("seconds_to_reservation.count"), {}, True),
    Metric("service", "half_booked", "Time until half of the seats were booked", "from t0; undefined means it never happened, which counts as worse", "s", "soonest",
           get("seconds_to_half_of_seats_booked"), get("booked_seats")),
    Metric("service", "last_booking", "Time of the last booking", "from t0", "s", None, get("seconds_to_last_booking"), get("booked_seats"), CONTEXT),
    Metric("service", "admission_p50", "Time to admission, median", "joining to admission; admitted entries only", "s", None,
           get("seconds_to_admission.p50"), get("seconds_to_admission.count"), always("FCFS has no queue")),
    Metric("service", "turn_p50", "Time to first turn, median", "joining to an admission or offer; entries with a turn only", "s", None,
           get("seconds_to_turn.p50"), get("seconds_to_turn.count"), always("FCFS has no queue")),
    Metric("service", "turn_p95", "Time to first turn, p95", "as above", "s", None,
           get("seconds_to_turn.p95"), get("seconds_to_turn.count"), always("FCFS has no queue")),
    Metric("service", "forfeited", "Turns lost to expiry", "entries whose admission or offer expired unused", "count", None,
           get("turns_forfeited"), get("queue_entries"), always("FCFS has no queue")),
    Metric("load", "holds_peak", "Peak holds per second", "busiest 10 seconds", "/s", "up", get("holds_per_s_peak_10s"), get("holds")),
    Metric("load", "bookings_peak", "Peak bookings per second", "busiest 10 seconds", "/s", "up", get("bookings_per_s_peak_10s"), get("booked_seats")),
    Metric("load", "requests_per_s", "Requests per second", "all requests / k6 run time", "/s", None, get("requests_per_s"), get("latency_ms.all.count"), CONTEXT),
    Metric("load", "lock_waiters", "Connections waiting for a lock, mean", "sampled every 0.5 s; shorter waits can be missed", "count", "down",
           get("db_lock_waiters.mean"), get("db_lock_waiters.samples"), {}, True),
    Metric("load", "lock_per_hold", "Lock wait per hold created", "sampled waiting connections x run time / holds; covers waits of every operation", "ms", "down",
           lock_wait_per_hold, get("holds"), {}, True),
    Metric("load", "lock_share", "Samples with a lock wait", "samples with a waiting connection / all samples", "%", "down",
           get("db_lock_waiters.share_of_samples_waiting"), get("db_lock_waiters.samples"), {}, True),
    Metric("load", "lock_longest", "Longest lock wait seen", "in the samples", "ms", "down", get("db_lock_waiters.longest_wait_ms"), get("db_lock_waiters.samples"), {}, True),
    Metric("health", "unresolved", "Unresolved payments after the final poll", "attempts still pending or unknown", "count", "down",
           get("unresolved_after_poll"), get("payment_attempts")),
    Metric("health", "no_response", "Requests without a response", "timeouts and connection errors", "count", "down",
           get("requests_without_response"), get("latency_ms.all.count")),
    Metric("health", "server_errors", "Server errors", "responses with status 500 or above", "count", "down", get("server_errors"), get("latency_ms.all.count")),
]


def formatted(value, unit):
    if value is None:
        return "n/a"
    if unit == "%":
        return f"{value * 100:.1f}%"
    if unit == "count":
        return f"{value:.0f}" if float(value).is_integer() else f"{value:.1f}"
    return f"{value:.2f}" if unit in ("ratio", "/s") else f"{value:.1f}"


def summary(values):
    """Statistics over the runs in which the metric is defined; undefined values stay in "values"."""
    present = [value for value in values if value is not None]
    if not present:
        return {"mean": None, "median": None, "sample_sd": None, "min": None, "max": None, "defined": 0, "runs": len(values), "values": values}
    return {"mean": statistics.mean(present), "median": statistics.median(present),
            "sample_sd": statistics.stdev(present) if len(present) > 1 else None,  # undefined for a single value
            "min": min(present), "max": max(present), "defined": len(present), "runs": len(values), "values": values}


def favors(better, fcfs, fairshot):
    """Which policy a pair of runs favors. A ratio is better the closer it is to 1."""
    if better == "soonest" and (fcfs is not None or fairshot is not None):
        better, fcfs, fairshot = "down", *(float("inf") if v is None else v for v in (fcfs, fairshot))
    if better is None or fcfs is None or fairshot is None:
        return None
    if better == "one":
        fcfs, fairshot = max(fcfs, 1 / fcfs) if fcfs else float("inf"), max(fairshot, 1 / fairshot) if fairshot else float("inf")
    if fcfs == fairshot:
        return "equal"
    return "fairshot" if (fairshot > fcfs) == (better == "up") else "fcfs"


def compare_metric(metric, scenario, results, conclusions):
    values = {p: [metric.read(r) for r in results[p]] for p in POLICIES}
    pairs = list(zip(values["fcfs"], values["fairshot"], strict=True))
    compared = {
        "group": metric.group, "label": metric.label, "definition": metric.definition, "unit": metric.unit, "better": metric.better,
        **{p: summary(values[p]) | {"denominators": [metric.denominator(r) for r in results[p]]} for p in POLICIES},
        "paired_difference": summary([None if a is None or b is None else b - a for a, b in pairs]),
    }
    reason = metric.not_comparable.get(scenario)
    sold = [abs(a["inventory_utilization"] - b["inventory_utilization"]) for a, b in zip(results["fcfs"], results["fairshot"], strict=True)]
    if not reason and metric.sold and max(sold) >= SOLD_TOLERANCE:
        reason = "the policies sold different shares of the seats, and this depends on how many they sold"
    if not reason and not conclusions["allowed"]:
        reason = "no conclusions from this set"
    if reason:
        return compared | {"direction": None, "no_direction_because": reason}
    verdicts = {favors(metric.better, a, b) for a, b in pairs}
    return compared | {"direction": verdicts.pop() if len(verdicts) == 1 and None not in verdicts else "varies", "no_direction_because": None}


def conclusions_allowed(pairs, incomplete):
    """Directions are reported only for a full, valid set of measurements."""
    reasons = []
    purposes = {v.purpose_of(runs[p]["run"]) for _, runs in pairs for p in POLICIES}
    if purposes != {"measurement"}:
        reasons.append(f"these are {' and '.join(sorted(purposes))} runs, not measurements")
    elif len(pairs) < PLANNED_RUNS:
        reasons.append(f"{len(pairs)} of {PLANNED_RUNS} planned pairs are complete")
    reasons += incomplete
    for name, runs in pairs:
        for p in POLICIES:
            reasons += [f"{name} {NAMES[p]} is invalid ({failure})" for failure in v.failures(runs[p]["validity"])]
    return {"allowed": not reasons, "reasons": reasons}


def check_comparable(pairs):
    """Raises unless every pair had identical demand and an identical environment."""
    reference = pairs[0][1]["fcfs"]["run"]
    problems = []
    for name, runs in pairs:
        if runs["fcfs"]["plan_bytes"] != runs["fairshot"]["plan_bytes"]:
            problems.append(f"{name}: the two policies used different workload plans")
        for policy in POLICIES:
            run = runs[policy]["run"]
            if run["policy"] != policy:
                problems.append(f"{name}: the {policy} directory holds a {run['policy']} run")
            for field in ("commit", "seed_config", "settings", "k6_version", "generator_version", "host", "condition", "smoke", "purpose", "harness_tree"):
                if run.get(field) != reference.get(field):
                    problems.append(f"{name} {policy}: {field} differs: {run.get(field)!r} instead of {reference.get(field)!r}")
            for field, read in {
                "images": lambda r: {k: v["id"] for k, v in r["environment"]["images"].items()},
                "Docker": lambda r: r["environment"]["docker"],
                "PostgreSQL settings": lambda r: r["environment"]["postgres"],
            }.items():
                if read(run) != read(reference):
                    problems.append(f"{name} {policy}: {field} differ")
    if problems:
        raise SystemExit("not comparable:\n  " + "\n  ".join(problems))


def quality(policy, name, loaded, result):
    """Validity failures block conclusions. Notes are results worth knowing while reading the tables."""
    notes = []
    gateway = sum(int(r["count"]) for r in loaded["responses"] if r["status"] == "502")
    if loaded["proxy"] and loaded["proxy"]["backend_timeouts"]:
        notes.append(f"{loaded['proxy']['backend_timeouts']} requests timed out in the backend")
    if result["requests_without_response"]:
        notes.append(f"{result['requests_without_response']} requests got no response")
    if result["server_errors"]:
        notes.append(f"{result['server_errors']} server errors" + (f", of which {gateway} from the proxy" if gateway else ""))
    if result["journey_disagreements"]:
        notes.append(f"client and database disagree about {result['journey_disagreements']} participants")
    incomplete = sum(g["incomplete"] for g in result["journeys_by_role"].values())
    if incomplete:
        notes.append(f"{incomplete} participants without a final outcome")
    return {"policy": policy, "run": name, "seed": loaded["run"]["seed"], "valid": loaded["validity"]["valid"],
            "failures": v.failures(loaded["validity"]), "checks": loaded["validity"]["checks"], "notes": notes}


def load_pairs(condition_dir, scenario, kind):
    """Complete pairs, and a line for every run that has no complete partner or is itself incomplete."""
    dirs = {p: condition_dir / f"{p}-{scenario}" for p in POLICIES}
    names = {d.name for p in POLICIES for d in dirs[p].glob("run-*" if kind == "run" else kind)}
    pairs, incomplete = [], []
    for name in sorted(names, key=lambda n: (len(n), n)):
        runs = {}
        for policy in POLICIES:
            run_dir = dirs[policy] / name
            if not run_dir.exists():
                incomplete.append(f"{name} {NAMES[policy]} was not run")
                continue
            validity = v.validate(run_dir)
            if not validity["complete"]:
                incomplete.append(f"{name} {NAMES[policy]} is incomplete ({v.failures(validity)[0]})")
                continue
            runs[policy] = m.load_run(run_dir) | {"plan_bytes": (run_dir / "plan.json").read_bytes(), "validity": validity}
        if len(runs) == len(POLICIES):
            pairs.append((name, runs))
        else:
            incomplete += [f"{name} {NAMES[p]} has no partner and is left out of the tables" for p in runs]
    return pairs, incomplete


def build(pairs, incomplete=()):
    check_comparable(pairs)
    conclusions = conclusions_allowed(pairs, list(incomplete))
    results = {p: [m.compute(runs[p]) for _, runs in pairs] for p in POLICIES}
    for result in (r for p in POLICIES for r in results[p]):
        result["seats"] = pairs[0][1]["fcfs"]["plan"]["seatCount"]
        result["holds"] = sum(result["holds_by_status"].values())
        result["payment_attempts"] = sum(result["payments_by_status"].values())
    first = pairs[0][1]["fcfs"]
    scenario = first["plan"]["scenario"]
    buckets = sorted({k for p in POLICIES for r in results[p] for k in r["by_bucket"]},
                     key=lambda k: (ROLE_ORDER.index(k.split(":")[0]), int(k.split(":")[1])))
    endpoints = [e for e in m.ENDPOINTS if any(r["latency_ms"][e]["count"] for p in POLICIES for r in results[p])]
    roles = [r for r in ROLE_ORDER if r in results["fcfs"][0]["by_role"]]

    def both(read):
        return {p: summary([read(r) for r in results[p]]) for p in POLICIES}

    def counts(field):
        keys = sorted({k for p in POLICIES for r in results[p] for k in r[field]})
        return {k: both(lambda r, k=k: r[field].get(k, 0)) for k in keys}

    return {
        "scenario": scenario, "condition": first["run"]["condition"], "purpose": v.purpose_of(first["run"]),
        "conclusions": conclusions,
        "description": first["plan"]["description"], "commit": first["run"]["commit"], "settings": first["run"]["settings"],
        "host": first["run"]["host"], "environment": first["run"]["environment"], "seed_config": first["run"]["seed_config"],
        "k6_version": first["run"]["k6_version"], "seats": first["plan"]["seatCount"],
        "runs": [name for name, _ in pairs], "seeds": [runs["fcfs"]["run"]["seed"] for _, runs in pairs],
        "draw": [r["draw"] for r in results["fairshot"]],
        "quality": [quality(p, name, runs[p], results[p][i]) for i, (name, runs) in enumerate(pairs) for p in POLICIES],
        "metrics": {metric.key: compare_metric(metric, scenario, results, conclusions) for metric in METRICS},
        "success_by_bucket": {k: {"participants": results["fcfs"][0]["by_bucket"][k]["participants"],
                                  **both(lambda r, k=k: r["by_bucket"][k]["success_rate"])} for k in buckets},
        "journeys": {role: {"participants": results["fcfs"][0]["by_role"][role]["participants"],
                            **{g: both(lambda r, role=role, g=g: r["journeys_by_role"][role][g]) for g in m.JOURNEYS}} for role in roles},
        "bookings_by_role": {role: {source: both(lambda r, role=role, field=f"bookings_{source}_by_role": r[field].get(role, 0))
                                    for source in ("initial", "released")} for role in roles},
        "latency_ms": {e: {stat: both(lambda r, e=e, stat=stat: r["latency_ms"][e][stat]) for stat in ("count", "p50", "p95", "p99")}
                       for e in endpoints},
        "errors": counts("error_mix"), "payments": counts("payments_by_status"), "ledger": counts("ledger_by_status"),
        "holds": counts("holds_by_status"), "final_seats": counts("final_seat_status"),
        "generator": {p: [r["generator"] for r in results[p]] for p in POLICIES},
        "booking_times_s": {p: [[t for t, _ in r["booking_times_s"]] for r in results[p]] for p in POLICIES},
    }


def write_csv(data, path):
    """One row per policy, run and metric. An undefined value is empty, never zero."""
    with open(path, "w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["condition", "scenario", "policy", "run", "seed", "metric", "unit", "value", "denominator", "valid_run"])
        valid = {(q["policy"], q["run"]): q["valid"] for q in data["quality"]}

        def rows(name, unit, by_policy):
            for policy in POLICIES:
                denominators = by_policy[policy].get("denominators") or [None] * len(data["runs"])
                for run, seed, value, denominator in zip(data["runs"], data["seeds"], by_policy[policy]["values"], denominators, strict=True):
                    writer.writerow([data["condition"], data["scenario"], policy, run, seed, name, unit, "" if value is None else value,
                                     "" if denominator is None else denominator, valid[policy, run]])

        for key, metric in data["metrics"].items():
            rows(key, metric["unit"], metric)
        for bucket, values in data["success_by_bucket"].items():
            rows(f"success:{bucket}", "%", values)
        for role, groups in data["journeys"].items():
            for group in m.JOURNEYS:
                rows(f"journey:{role}:{group}", "count", groups[group])
        for endpoint, stats in data["latency_ms"].items():
            for stat, values in stats.items():
                rows(f"latency:{endpoint}:{stat}", "count" if stat == "count" else "ms", values)
        for field in ("errors", "payments", "ledger", "holds", "final_seats"):
            for key, values in data[field].items():
                rows(f"{field}:{key}", "count", values)


def cell(values, unit):
    if values["median"] is None:
        return "n/a"
    text = formatted(values["median"], unit)
    if len(values["values"]) > 1:
        text += f" ({formatted(values['min'], unit)} to {formatted(values['max'], unit)})"
    return text


BANNERS = {
    "smoke": ["> **Smoke run. This checks the harness and is not a measurement.** One run with a reduced population;",
              "> no conclusion about either policy can be drawn from it.", ""],
    "pilot": ["> **Pilot run. This decides whether the experiment may start and is not a measurement.**", ""],
}


def conclusion_lines(data):
    if not data["conclusions"]["allowed"]:
        return ["## No conclusions", "", "This set does not support a comparison between the policies:", "",
                *[f"- {reason}" for reason in data["conclusions"]["reasons"]], ""]
    named = {d: [x["label"] for x in data["metrics"].values() if x["direction"] == d] for d in ("fcfs", "fairshot", "equal", "varies")}
    return ["## Direction of the differences", "",
            f"Metrics that differed in the same direction in all {len(data['runs'])} pairs. This describes these runs; it is not a test of statistical significance.",
            "", f"- **In favor of FCFS:** {'; '.join(named['fcfs']) or 'none'}", f"- **In favor of FairShot:** {'; '.join(named['fairshot']) or 'none'}",
            f"- **Equal in every pair:** {'; '.join(named['equal']) or 'none'}", f"- **Not the same in every pair:** {'; '.join(named['varies']) or 'none'}", ""]


def points(value, unit):
    """A difference; percentages differ by percentage points."""
    if value is None:
        return "n/a"
    sign = "+" if value > 0 else ""
    return f"{sign}{value * 100:.1f} pp" if unit == "%" else sign + formatted(value, unit)


def metric_tables(data):
    lines = []
    for group, (title, explanation) in GROUPS.items():
        metrics = [x for x in data["metrics"].values() if x["group"] == group]
        lines += [f"## {title}", "", explanation, "",
                  "| Metric | Policy | Mean | Median | Sample SD | Min | Max | Every run | Denominators | Runs defined |", "|---|---|---|---|---|---|---|---|---|---|"]
        for x in metrics:
            unit = x["unit"]
            label = x["label"] + ("" if unit in ("%", "count", "ratio") else f" ({unit})")
            for policy in POLICIES:
                stats = x[policy]
                lines.append(f"| {label} | {NAMES[policy]} | " + " | ".join(formatted(stats[k], unit) for k in ("mean", "median", "sample_sd", "min", "max"))
                             + f" | {', '.join(formatted(value, unit) for value in stats['values'])} | "
                             f"{', '.join('n/a' if d is None else str(d) for d in stats['denominators'])} | {stats['defined']} of {stats['runs']} |")
            stats = x["paired_difference"]
            sd = "n/a" if stats["sample_sd"] is None else points(stats["sample_sd"], unit).lstrip("+")
            lines.append(f"| {label} | FairShot minus FCFS | {points(stats['mean'], unit)} | {points(stats['median'], unit)} | {sd} | "
                         f"{points(stats['min'], unit)} | {points(stats['max'], unit)} | {', '.join(points(value, unit) for value in stats['values'])} | "
                         f"pairs | {stats['defined']} of {stats['runs']} |")
        lines += ["", *[f"- **{x['label']}:** {x['definition']}." for x in metrics], ""]
        blocked = {}
        for x in metrics:
            if x["no_direction_because"] and x["no_direction_because"] != "no conclusions from this set":
                blocked.setdefault(x["no_direction_because"], []).append(x["label"])
        if blocked:
            lines += ["No direction is reported for:", "", *[f"- {'; '.join(labels)}: {reason}." for reason, labels in blocked.items()], ""]
    return lines


def write_report(data, path):
    single = len(data["runs"]) == 1
    environment = data["environment"]
    lines = [f"# FCFS and FairShot: {data['scenario']}, {data['condition']} condition", "", *BANNERS.get(data["purpose"], [])]
    lines += [
        "Generated by `benchmarks/report/compare.py`. Design, definitions and limitations:",
        "`docs/comparison-experiment.md`. Every run is listed and every metric is shown, whichever policy it favors.",
        "", f"- **Scenario:** {data['description']}",
        f"- **Runs:** {len(data['runs'])} per policy, paired by seed: {', '.join(data['seeds'])}",
        f"- **Seats:** {data['seats']}. **Participants:** "
        + ", ".join(f"{g['participants']} {role}" for role, g in data["journeys"].items()),
        f"- **Commit:** `{data['commit']}`; k6 {data['k6_version']}; {environment['java']}; PostgreSQL {environment['postgres']['server_version']}",
        f"- **Settings:** {data['settings']}", f"- **Host:** {data['host']}", "",
        *conclusion_lines(data), "## Validity of each run", "", "| Run | Policy | Seed | Valid | Failed checks | Notes |", "|---|---|---|---|---|---|"]
    for q in data["quality"]:
        lines.append(f"| {q['run']} | {NAMES[q['policy']]} | {q['seed']} | {'yes' if q['valid'] else '**NO**'} | "
                     f"{'; '.join(q['failures']) or 'none'} | {'; '.join(q['notes']) or 'none'} |")
    lines += ["", *metric_tables(data), "The tables below show medians" + ("." if single else ", with the minimum and maximum in brackets.")]

    lines += ["", "## Success by role and client-side delay", "",
              "Bookings / participants in the bucket. Delays are added by the client; they are not network latency.", "",
              "| Role | Delay (ms) | Participants | FCFS | FairShot |", "|---|---|---|---|---|"]
    for key, stats in data["success_by_bucket"].items():
        role, delay = key.split(":")
        lines.append(f"| {role} | {delay} | {stats['participants']} | {cell(stats['fcfs'], '%')} | {cell(stats['fairshot'], '%')} |")

    lines += ["", "## How every journey ended", "", "Each participant is counted once, so a row adds up to the role's population.", "",
              "- **Gave up:** patience ended without a hold. **Lost turn:** the admission or offer expired before it was used.",
              "- **Held without paying:** a hoarder's intended end. **Refused:** an unexpected refusal by the server.",
              "- **Payment failed:** declined, voided or refused. **Incomplete:** cut off, or the payment stayed unresolved.", "",
              "| Role | Policy | " + " | ".join(g.replace("_", " ").capitalize() for g in m.JOURNEYS) + " |", "|---|---|" + "---|" * len(m.JOURNEYS)]
    for role, groups in data["journeys"].items():
        for policy in POLICIES:
            lines.append(f"| {role} | {NAMES[policy]} | " + " | ".join(cell(groups[g][policy], "count") for g in m.JOURNEYS) + " |")

    lines += ["", "## Seats booked by role and source", "", "| Role | Source | FCFS | FairShot |", "|---|---|---|---|"]
    for role, sources in data["bookings_by_role"].items():
        for source, stats in sources.items():
            lines.append(f"| {role} | {source} | {cell(stats['fcfs'], 'count')} | {cell(stats['fairshot'], 'count')} |")

    lines += ["", "## API latency (ms, measured by k6)", "",
              "| Operation | FCFS requests | FCFS p50 | FCFS p95 | FairShot requests | FairShot p50 | FairShot p95 |", "|---|---|---|---|---|---|---|"]
    for endpoint, stats in data["latency_ms"].items():
        lines.append(f"| {endpoint} | " + " | ".join(
            " | ".join([cell(stats["count"][p], "count"), cell(stats["p50"][p], "ms"), cell(stats["p95"][p], "ms")]) for p in POLICIES) + " |")

    lines += ["", "## Conflicts, errors, payments and final seats", "", "| Group | Outcome | FCFS | FairShot |", "|---|---|---|---|"]
    for field, label in [("errors", "error response"), ("holds", "holds"), ("payments", "payment attempts"),
                         ("ledger", "provider ledger"), ("final_seats", "seats at the end")]:
        for key, stats in data[field].items():
            lines.append(f"| {label} | {key} | {cell(stats['fcfs'], 'count')} | {cell(stats['fairshot'], 'count')} |")

    lines += ["", "## Load generator", "",
              "| Run | Policy | Participants finished | Dropped iterations | CPU cores used | Start delay p95 (ms) | Worst timer delay (ms) | Run time (s) |",
              "|---|---|---|---|---|---|---|---|"]
    for index, name in enumerate(data["runs"]):
        for policy in POLICIES:
            g = data["generator"][policy][index]
            lines.append(f"| {name} | {NAMES[policy]} | {g['participants_finished']} | {g['dropped_iterations']} | "
                         f"{formatted(g['cpu_cores_used'], '/s')} | {formatted(g['late_start_ms']['p95'], 'ms')} | "
                         f"{formatted(g['worst_timer_lag_ms']['max'], 'ms')} | {formatted(g['elapsed_s'], 's')} |")

    lines += ["", "## Charts", ""]
    for name, title in CHARTS:
        lines += [f"![{title}]({name}.png)", ""]
    path.write_text("\n".join(lines))


# --- Charts. Static images, so values are in the tables above; bars show medians and dots single runs. ---

CHARTS = [("success_by_delay", "Human success by delay"), ("bot_share", "Bot share"), ("journeys", "How journeys ended"),
          ("tradeoffs", "Costs and benefits"), ("latency", "p95 latency by operation"), ("bookings_over_time", "Bookings over time")]


def style(ax, title, horizontal=False):
    ax.set_title(title, loc="left", fontsize=11, color=INK)
    ax.spines[["top", "right"]].set_visible(False)
    ax.spines[["left", "bottom"]].set_color(GRID)
    ax.tick_params(colors=MUTED, length=0)
    ax.grid(axis="x" if horizontal else "y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def grouped(ax, labels, values, scale, label_format):
    """One bar per policy and label, with every single run as a dot."""
    width = 0.36
    for offset, policy in enumerate(POLICIES):
        xs = [i + (offset - 0.5) * (width + 0.03) for i in range(len(labels))]
        medians = [(v[policy]["median"] or 0) * scale for v in values]
        ax.bar(xs, medians, width, color=COLORS[policy], label=NAMES[policy])
        for x, v, top in zip(xs, values, medians, strict=True):
            runs = [r * scale for r in v[policy]["values"] if r is not None]
            if len(runs) > 1:
                ax.scatter([x] * len(runs), runs, s=14, color=INK, alpha=0.55, zorder=3, linewidths=0)
            ax.annotate(label_format(top) if runs else "n/a", (x, max([top, *runs])), textcoords="offset points", xytext=(0, 6),
                        ha="center", fontsize=8, color=INK, zorder=4, bbox={"facecolor": "white", "edgecolor": "none", "pad": 1})
    ax.set_xticks(range(len(labels)), labels)
    ax.margins(y=0.15)


def save(fig, data, path):
    note = f"{data['scenario']}, {data['condition']} condition, {len(data['runs'])} run(s) per policy"
    if data["purpose"] != "measurement":
        note += f". {data['purpose'].upper()} RUN: not a measurement"
    elif not data["conclusions"]["allowed"]:
        note += ". INVALID OR INCOMPLETE SET: supports no conclusion"
    fig.text(0.01, 0.005, note, fontsize=8, color=MUTED)
    fig.savefig(path, dpi=130, facecolor="white")
    plt.close(fig)


def percent(value):
    return f"{value:.0f}%"


def draw_charts(data, out):
    fig, ax = plt.subplots(figsize=(7.5, 4.2), layout="constrained")
    humans = {k: v for k, v in data["success_by_bucket"].items() if k.startswith("human:")}
    grouped(ax, [f"{k.split(':')[1]} ms delay" for k in humans], list(humans.values()), 100, percent)
    ax.set_ylim(0, 108)
    ax.set_ylabel("Humans with a booking (%)", color=MUTED)
    style(ax, "Human booking success by client-side delay")
    ax.legend(frameon=False, loc="upper right")
    fig.get_layout_engine().set(rect=(0, 0.04, 1, 0.96))
    save(fig, data, out / "success_by_delay.png")

    fig, (ax, released) = plt.subplots(1, 2, figsize=(11, 4.4), layout="constrained", sharey=True)
    grouped(ax, ["Initial seats", "All booked seats"], [data["metrics"][k] for k in ("bot_share_initial", "bot_share_all")], 100, percent)
    snipers, people = data["journeys"]["sniper"]["participants"], sum(g["participants"] for g in data["journeys"].values())
    ax.axhline(100 * snipers / people, color=INK, linewidth=1, linestyle="--",
               label=f"Snipers' share of participants: {100 * snipers / people:.0f}%")
    ax.set_ylim(0, 118)
    ax.set_yticks(range(0, 101, 20))
    ax.set_ylabel("Snipers' share (%)", color=MUTED)
    style(ax, "Booked seats")
    ax.legend(frameon=False, loc="upper right", fontsize=8)
    grouped(released, ["Released seats\nsnipers took", "Snipers' share of\nthose competing"],
            [data["metrics"][k] for k in ("claims_bot", "claims_expected")], 100, percent)
    style(released, "Released seats only: compare within a policy")
    fig.get_layout_engine().set(rect=(0, 0.05, 1, 0.95))
    save(fig, data, out / "bot_share.png")

    fig, ax = plt.subplots(figsize=(8.5, 0.55 * 2 * len(data["journeys"]) + 1.8), layout="constrained")
    labels, y = [], 0
    for role, groups in data["journeys"].items():
        for policy in POLICIES:
            left = 0
            means = {g: statistics.mean(groups[g][policy]["values"]) / groups["participants"] * 100 for g in m.JOURNEYS}
            for group, color in zip(m.JOURNEYS, SERIES, strict=True):
                ax.barh(y, means[group], left=left, color=color, height=0.7, edgecolor="white", linewidth=1.5,
                        label=group.replace("_", " ").capitalize() if y == 0 else None)
                if means[group] >= 6:
                    ax.text(left + means[group] / 2, y, f"{means[group]:.0f}", ha="center", va="center", fontsize=8, color=INK)
                left += means[group]
            labels.append((y, f"{role}, {NAMES[policy]}"))
            y += 1
        y += 0.5
    ax.set_yticks([p for p, _ in labels], [t for _, t in labels])
    ax.invert_yaxis()
    ax.set_xlim(0, 100)
    ax.set_xlabel("Share of the role's participants (%, mean over runs)", color=MUTED)
    style(ax, "How each participant's journey ended", horizontal=True)
    ax.legend(frameon=False, ncols=4, loc="upper center", bbox_to_anchor=(0.45, -0.18 if len(labels) > 6 else -0.22), fontsize=8)
    fig.get_layout_engine().set(rect=(0, 0.05, 1, 0.95))
    save(fig, data, out / "journeys.png")

    panels = ["human_class_success", "utilization", "reservation_p50", "half_booked", "bookings_peak", "hoarded", "released_idle_p50", "lock_waiters"]
    arrows = {"up": "higher is better", "down": "lower is better", "soonest": "lower is better; n/a: never",
              None: "context, not better or worse"}
    fig, axes = plt.subplots(2, 4, figsize=(12, 5.6), layout="constrained")
    for ax, key in zip(axes.flat, panels, strict=True):
        metric = data["metrics"][key]
        scale = 100 if metric["unit"] == "%" else 1
        unit = "" if metric["unit"] == "count" else metric["unit"]
        grouped(ax, [""], [metric], scale, lambda x, unit=unit: f"{x:.0f}%" if unit == "%" else f"{x:.1f} {unit}".strip())
        style(ax, "")
        ax.set_ylim(0, max(1, ax.get_ylim()[1]))
        ax.set_title(f"{metric['label']}\n({arrows[metric['better']]})", loc="left", fontsize=8.5, color=INK, wrap=True)
        if scale == 100:
            ax.set_ylim(0, 108)
    handles, names = axes.flat[0].get_legend_handles_labels()
    fig.legend(handles, names, frameon=False, ncols=2, loc="outside upper left")
    fig.get_layout_engine().set(rect=(0, 0.04, 1, 0.96))
    save(fig, data, out / "tradeoffs.png")

    operations = [e for e in data["latency_ms"]]
    fig, ax = plt.subplots(figsize=(9.5, 4.2), layout="constrained")
    grouped(ax, [e.replace("_", "\n") for e in operations], [data["latency_ms"][e]["p95"] for e in operations], 1, lambda x: f"{x:.0f}")
    ax.set_ylabel("p95 response time (ms)", color=MUTED)
    style(ax, "p95 latency by operation (n/a: the policy does not use it)")
    ax.legend(frameon=False, loc="upper right")
    fig.get_layout_engine().set(rect=(0, 0.04, 1, 0.96))
    save(fig, data, out / "latency.png")

    fig, ax = plt.subplots(figsize=(8.5, 4.2), layout="constrained")
    end = max([g["elapsed_s"] or 0 for p in POLICIES for g in data["generator"][p]])
    for policy in POLICIES:
        for index, times in enumerate(data["booking_times_s"][policy]):
            ax.step([0, *times, end], [0, *range(1, len(times) + 1), len(times)], where="post", color=COLORS[policy], linewidth=2 if len(data["runs"]) == 1 else 1.2,
                    label=NAMES[policy] if index == 0 else None)
    ax.axhline(data["seats"], color=MUTED, linewidth=1, linestyle="--")
    ax.annotate(f"{data['seats']} seats", (0, data["seats"]), textcoords="offset points", xytext=(2, 4), fontsize=8, color=MUTED)
    ax.set_xlabel("Seconds since sales opened", color=MUTED)
    ax.set_ylabel("Seats booked", color=MUTED)
    ax.set_ylim(0, data["seats"] * 1.12)
    style(ax, "Bookings over time (one line per run)")
    ax.legend(frameon=False, loc="center right")
    fig.get_layout_engine().set(rect=(0, 0.04, 1, 0.96))
    save(fig, data, out / "bookings_over_time.png")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("condition_dir", type=Path)
    parser.add_argument("--kind", choices=["run", "pilot", "smoke"], default="run", help="run: the measurements")
    parser.add_argument("--output", type=Path, help="where to write; default: the condition directory")
    args = parser.parse_args()
    written = 0
    for scenario in ("opening-drop", "released-inventory"):
        pairs, incomplete = load_pairs(args.condition_dir, scenario, args.kind)
        for line in incomplete:
            print(f"{scenario}: {line}")
        if not pairs:
            continue
        out = (args.output or args.condition_dir) / f"comparison-{scenario}{'' if args.kind == 'run' else '-' + args.kind}"
        if out.exists():
            raise SystemExit(f"{out} exists; reports are never overwritten, choose another --output")
        data = build(pairs, incomplete)
        out.mkdir(parents=True)
        (out / "comparison.json").write_text(json.dumps(data, indent=1, sort_keys=True) + "\n")
        write_csv(data, out / "comparison.csv")
        draw_charts(data, out)
        write_report(data, out / "comparison.md")
        print(f"wrote {out / 'comparison.md'} from {len(pairs)} run(s) per policy"
              + ("" if data["conclusions"]["allowed"] else "; it supports no conclusions"))
        written += 1
    if not written:
        raise SystemExit(f"no complete pairs of both policies in {args.condition_dir}")


if __name__ == "__main__":
    main()
