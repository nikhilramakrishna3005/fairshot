#!/usr/bin/env python3
"""Compares FCFS and FairShot runs of one condition.

Usage: compare.py benchmarks/results/<set>/<condition> [--smoke]

For every scenario that has both policies, writes into comparison-<scenario>/ (or
comparison-<scenario>-smoke/): comparison.json (everything), comparison.csv (one row per policy, run and
metric), comparison.md and charts. Runs are paired by seed: run i of both policies used the same plan.

Runs that are not comparable (different plans, seed data, images, settings or host) are refused. Every
run is included, failed ones too, and every metric is shown whichever policy it favors.
"""

import argparse
import csv
import json
import statistics
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

import metrics as m  # noqa: E402

POLICIES = ["fcfs", "fairshot"]
NAMES = {"fcfs": "FCFS", "fairshot": "FairShot"}
SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"]
COLORS = dict(zip(POLICIES, SERIES))
INK, MUTED, GRID = "#191919", "#666666", "#e6e6e6"
ROLE_ORDER = ["human", "filler", "sniper", "hoarder"]

# Warnings, not exclusions. Chosen from the workload (the smallest delay bucket is 20 ms and bots poll
# every 500 ms), before any comparison was run.
MAX_LATE_START_P95_MS = 100
MAX_CLOCK_OFFSET_MS = 100


def get(path):
    def read(result):
        value = result
        for key in path.split("."):
            value = (value or {}).get(key)
        return value
    return read


# key, label, numerator / denominator or definition, unit, which direction is better (None: context only;
# one: closest to 1; soonest: lower, and never reaching it is worst), value.
METRICS = [
    ("human_success", "Human success", "humans with a booking / all humans in the plan", "%", "up", get("genuine_success_rate")),
    ("human_class_success", "Human success including the setup cohort", "humans and fillers with a booking / all humans and fillers", "%", "up", get("human_class_success_rate")),
    ("sniper_success", "Sniper success", "snipers with a booking / all snipers in the plan; also low when few seats are sold at all", "%", None, get("by_role.sniper.success_rate")),
    ("fast_slow_ratio", "Fastest-to-slowest human success ratio", "success at the shortest delay bucket / success at the longest (1 is equal; undefined if the slowest got nothing)", "ratio", "one", get("fastest_to_slowest_human_ratio")),
    ("bot_share_initial", "Bot share of initial inventory", "seats snipers booked that nobody had held before / all seats booked that nobody had held before", "%", "down", get("bot_share_initial")),
    ("bot_share_released", "Bot share of released inventory", "seats snipers booked that someone else had held before / all such seats booked", "%", "down", get("bot_share_released")),
    ("bot_share_released_contenders", "Bot share of released inventory, contenders only", "as above, without seats booked by fillers; not like for like (design §3, difference 6)", "%", None, get("bot_share_released_contenders")),
    ("bot_share_all", "Bot share of all booked seats", "seats snipers booked / all booked seats", "%", "down", get("bot_share_all_bookings")),
    ("utilization", "Inventory utilization", "seats booked when the run ended / all seats", "%", "up", get("inventory_utilization")),
    ("ever_held", "Seats ever held", "seats held at least once / all seats", "%", "up", get("seats_ever_held_share")),
    ("hoarded", "Hoarded seat-minutes", "time seats spent in holds that ended without a booking; also low when few seats are held at all", "min", None, get("hoarded_seat_minutes")),
    ("released_seats", "Released seats", "holds that ended without a booking", "count", None, get("released_seats")),
    ("released_idle_p50", "Released seat idle time, median", "from the end of a hold to the next hold on that seat; seats never held again are excluded", "s", "down", get("released_seat_idle_s.p50")),
    ("released_reclaimed", "Released seats held again", "count, out of released seats", "count", None, get("released_seats_claimed_again")),
    ("leftover", "Contender bookings of seats the setup cohort left", "initial inventory booked by humans and snipers (released-inventory scenario); counted as initial, never as released", "count", None, get("leftover_initial_bookings_by_contenders")),
    ("reservation_p50", "Time to reservation, median", "planned start to confirmed booking; participants with a booking only", "s", "down", get("seconds_to_reservation.p50")),
    ("reservation_p95", "Time to reservation, p95", "as above", "s", "down", get("seconds_to_reservation.p95")),
    ("admission_p50", "Time to admission, median", "joining to admission; admitted entries only", "s", None, get("seconds_to_admission.p50")),
    ("turn_p50", "Time to first turn, median", "joining to an admission or offer, whichever came first; entries with a turn only", "s", None, get("seconds_to_turn.p50")),
    ("turn_p95", "Time to first turn, p95", "as above", "s", None, get("seconds_to_turn.p95")),
    ("turns", "Entries that got a turn", "count", "count", None, get("seconds_to_turn.count")),
    ("forfeited", "Turns lost to expiry", "entries whose admission or offer expired unused", "count", "down", get("turns_forfeited")),
    ("half_booked", "Time until half of the seats were booked", "from t0; n/a means it never happened, which counts as worse", "s", "soonest", get("seconds_to_half_of_seats_booked")),
    ("last_booking", "Time of the last booking", "from t0", "s", None, get("seconds_to_last_booking")),
    ("holds_peak", "Peak holds per second", "busiest 10 seconds", "/s", "up", get("holds_per_s_peak_10s")),
    ("bookings_peak", "Peak bookings per second", "busiest 10 seconds", "/s", "up", get("bookings_per_s_peak_10s")),
    ("requests_per_s", "Requests per second", "all requests / k6 run time", "/s", None, get("requests_per_s")),
    ("lock_waiters", "Connections waiting for a lock, mean", "sampled every 0.5 s", "count", "down", get("db_lock_waiters.mean")),
    ("lock_share", "Samples with a lock wait", "samples with at least one waiting connection / all samples", "%", "down", get("db_lock_waiters.share_of_samples_waiting")),
    ("lock_longest", "Longest lock wait seen", "in the samples", "ms", "down", get("db_lock_waiters.longest_wait_ms")),
    ("unresolved", "Unresolved payments after the final poll", "payment attempts still pending or unknown", "count", "down", get("unresolved_after_poll")),
    ("no_response", "Requests without a response", "timeouts and connection errors", "count", "down", get("requests_without_response")),
    ("server_errors", "Server errors", "responses with status 500 or above", "count", "down", get("server_errors")),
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
    present = [v for v in values if v is not None]
    if not present:
        return {"median": None, "min": None, "max": None, "values": values}
    return {"median": statistics.median(present), "min": min(present), "max": max(present), "values": values}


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


def compare_metric(better, fcfs, fairshot):
    pairs = list(zip(fcfs, fairshot, strict=True))
    verdicts = [favors(better, a, b) for a, b in pairs]
    known = [v for v in verdicts if v]
    return {
        "fcfs": summary(fcfs), "fairshot": summary(fairshot),
        "paired_difference": summary([None if a is None or b is None else b - a for a, b in pairs]),
        "favors_per_run": verdicts,
        "favors": (known[0] if len(set(known)) == 1 and len(known) == len(pairs) else "mixed") if known else None,
    }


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
            for field in ("commit", "seed_config", "settings", "k6_version", "generator_version", "host", "condition", "smoke"):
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
    """Correctness failures make a run failed; warnings limit how far it can be interpreted."""
    failures, warnings = [], []
    run, generator = loaded["run"], result["generator"]
    if run["invariant_exit_code"]:
        failures.append("invariant violation" if run["invariant_exit_code"] == 1 else "the invariant check could not run")
    if policy == "fairshot" and (run["draw_exit_code"] or not loaded["draw"]):
        failures.append("the draw does not match its seed")
    if run["k6_exit_code"]:
        failures.append(f"k6 exited with {run['k6_exit_code']}")
    if generator["participants_finished"] != result["participants"]:
        failures.append(f"only {generator['participants_finished']} of {result['participants']} participants finished")
    if generator["dropped_iterations"]:
        warnings.append(f"{generator['dropped_iterations']} dropped iterations")
    late = generator["late_start_ms"]["p95"]
    if late is not None and late > MAX_LATE_START_P95_MS:
        warnings.append(f"load generator saturated: 5% of participants started more than {late:.0f} ms late")
    clock = run["environment"]["database_clock"]
    if abs(clock["offset_ms"]) > MAX_CLOCK_OFFSET_MS:
        warnings.append(f"database clock differs from the load generator's by {clock['offset_ms']} ms")
    if result["requests_without_response"]:
        warnings.append(f"{result['requests_without_response']} requests got no response")
    if result["server_errors"]:
        warnings.append(f"{result['server_errors']} server errors")
    if result["journey_disagreements"]:
        warnings.append(f"client and database disagree about {result['journey_disagreements']} participants")
    incomplete = sum(g["incomplete"] for g in result["journeys_by_role"].values())
    if incomplete:
        warnings.append(f"{incomplete} participants without a final outcome")
    return {"policy": policy, "run": name, "seed": run["seed"], "failures": failures, "warnings": warnings}


def load_pairs(condition_dir, scenario, smoke):
    dirs = {p: condition_dir / f"{p}-{scenario}" for p in POLICIES}
    names = {p: {d.name for d in dirs[p].glob("smoke" if smoke else "run-*")} for p in POLICIES}
    if names["fcfs"] != names["fairshot"]:
        raise SystemExit(f"{scenario}: the policies have different runs: {sorted(names['fcfs'])} and {sorted(names['fairshot'])}")
    pairs = []
    for name in sorted(names["fcfs"], key=lambda n: (len(n), n)):
        runs = {}
        for policy in POLICIES:
            run_dir = dirs[policy] / name
            loaded = m.load_run(run_dir)
            loaded["plan_bytes"] = (run_dir / "plan.json").read_bytes()
            runs[policy] = loaded
        pairs.append((name, runs))
    return pairs


def build(pairs):
    check_comparable(pairs)
    results = {p: [m.compute(runs[p]) for _, runs in pairs] for p in POLICIES}
    first = pairs[0][1]["fcfs"]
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
        "scenario": first["plan"]["scenario"], "condition": first["run"]["condition"], "smoke": first["run"]["smoke"],
        "description": first["plan"]["description"], "commit": first["run"]["commit"], "settings": first["run"]["settings"],
        "host": first["run"]["host"], "environment": first["run"]["environment"], "seed_config": first["run"]["seed_config"],
        "k6_version": first["run"]["k6_version"], "seats": first["plan"]["seatCount"],
        "runs": [name for name, _ in pairs], "seeds": [runs["fcfs"]["run"]["seed"] for _, runs in pairs],
        "draw": [r["draw"] for r in results["fairshot"]],
        "quality": [quality(p, name, runs[p], results[p][i]) for i, (name, runs) in enumerate(pairs) for p in POLICIES],
        "metrics": {key: {"label": label, "definition": definition, "unit": unit, "better": better,
                          **compare_metric(better, [read(r) for r in results["fcfs"]], [read(r) for r in results["fairshot"]])}
                    for key, label, definition, unit, better, read in METRICS},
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
    """One row per policy, run and metric; empty when undefined."""
    with open(path, "w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["condition", "scenario", "policy", "run", "seed", "metric", "unit", "value"])

        def rows(name, unit, by_policy):
            for policy in POLICIES:
                for run, seed, value in zip(data["runs"], data["seeds"], by_policy[policy]["values"], strict=True):
                    writer.writerow([data["condition"], data["scenario"], policy, run, seed, name, unit, "" if value is None else value])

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


def caution(data):
    """Bot shares and waiting times describe only the seats a policy sold."""
    sold = data["metrics"]["utilization"]
    if abs(sold["fcfs"]["median"] - sold["fairshot"]["median"]) < 0.05:
        return []
    return [f"> **Read with care:** FCFS sold {formatted(sold['fcfs']['median'], '%')} of the seats and FairShot "
            f"{formatted(sold['fairshot']['median'], '%')}. Bot shares,", "> ratios and times describe only the seats a policy sold, so they can look good for a policy that sold few.", ""]


def write_report(data, path):
    single = len(data["runs"]) == 1
    environment = data["environment"]
    lines = [f"# FCFS and FairShot: {data['scenario']}, {data['condition']} condition", ""]
    if data["smoke"]:
        lines += ["> **Smoke run. This checks the harness and is not a measurement.** One run with a reduced population;",
                  "> no conclusion about either policy can be drawn from it.", ""]
    lines += [
        "Generated by `benchmarks/report/compare.py`. Design, definitions and limitations:",
        "`docs/comparison-experiment.md`. Every run is included and every metric is shown, whichever policy it favors.",
        "", f"- **Scenario:** {data['description']}",
        f"- **Runs:** {len(data['runs'])} per policy, paired by seed: {', '.join(data['seeds'])}",
        f"- **Seats:** {data['seats']}. **Participants:** "
        + ", ".join(f"{g['participants']} {role}" for role, g in data["journeys"].items()),
        f"- **Commit:** `{data['commit']}`; k6 {data['k6_version']}; {environment['java']}; PostgreSQL {environment['postgres']['server_version']}",
        f"- **Settings:** {data['settings']}", f"- **Host:** {data['host']}", "",
        "Values are medians over the runs" + ("." if single else ", with the minimum and maximum in brackets."), "",
        "## Run quality", "", "| Run | Policy | Seed | Correctness | Warnings |", "|---|---|---|---|---|"]
    for q in data["quality"]:
        lines.append(f"| {q['run']} | {NAMES[q['policy']]} | {q['seed']} | "
                     f"{'**FAILED:** ' + '; '.join(q['failures']) if q['failures'] else 'pass'} | {'; '.join(q['warnings']) or 'none'} |")

    worse = [v["label"] for v in data["metrics"].values() if v["favors"] == "fcfs"]
    better = [v["label"] for v in data["metrics"].values() if v["favors"] == "fairshot"]
    mixed = [v["label"] for v in data["metrics"].values() if v["favors"] == "mixed"]
    lines += ["", "## Where each policy did better", "",
              "A metric is listed for a policy only if it did better in every run.", "",
              f"- **FCFS better:** {'; '.join(worse) or 'none'}", f"- **FairShot better:** {'; '.join(better) or 'none'}",
              f"- **Mixed across runs, or undefined in some:** {'; '.join(mixed) or 'none'}",
              "", *caution(data), "## Metrics", "", "| Metric | FCFS | FairShot | Difference | Better | Definition |", "|---|---|---|---|---|---|"]
    for v in data["metrics"].values():
        difference = v["paired_difference"]
        sign = "+" if (difference["median"] or 0) > 0 else ""
        text = "n/a" if difference["median"] is None else sign + (
            f"{difference['median'] * 100:.1f} pp" if v["unit"] == "%" else formatted(difference["median"], v["unit"]))
        lines.append(f"| {v['label']}{'' if v['unit'] in ('%', 'count', 'ratio') else ' (' + v['unit'] + ')'} | {cell(v['fcfs'], v['unit'])} | "
                     f"{cell(v['fairshot'], v['unit'])} | {text} | {NAMES.get(v['favors'], v['favors'] or '–')} | {v['definition']} |")

    lines += ["", "## Success by role and client-side delay", "",
              "Bookings / participants in the bucket. Delays are added by the client; they are not network latency.", "",
              "| Role | Delay (ms) | Participants | FCFS | FairShot |", "|---|---|---|---|---|"]
    for key, v in data["success_by_bucket"].items():
        role, delay = key.split(":")
        lines.append(f"| {role} | {delay} | {v['participants']} | {cell(v['fcfs'], '%')} | {cell(v['fairshot'], '%')} |")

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
        for source, v in sources.items():
            lines.append(f"| {role} | {source} | {cell(v['fcfs'], 'count')} | {cell(v['fairshot'], 'count')} |")

    lines += ["", "## API latency (ms, measured by k6)", "",
              "| Operation | FCFS requests | FCFS p50 | FCFS p95 | FairShot requests | FairShot p50 | FairShot p95 |", "|---|---|---|---|---|---|---|"]
    for endpoint, v in data["latency_ms"].items():
        lines.append(f"| {endpoint} | " + " | ".join(
            " | ".join([cell(v["count"][p], "count"), cell(v["p50"][p], "ms"), cell(v["p95"][p], "ms")]) for p in POLICIES) + " |")

    lines += ["", "## Conflicts, errors, payments and final seats", "", "| Group | Outcome | FCFS | FairShot |", "|---|---|---|---|"]
    for field, label in [("errors", "error response"), ("holds", "holds"), ("payments", "payment attempts"),
                         ("ledger", "provider ledger"), ("final_seats", "seats at the end")]:
        for key, v in data[field].items():
            lines.append(f"| {label} | {key} | {cell(v['fcfs'], 'count')} | {cell(v['fairshot'], 'count')} |")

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
            ax.annotate(label_format(top) if runs else "n/a", (x, max([top, *runs])), textcoords="offset points", xytext=(0, 4),
                        ha="center", fontsize=8, color=INK)
    ax.set_xticks(range(len(labels)), labels)
    ax.margins(y=0.15)


def save(fig, data, path):
    note = f"{data['scenario']}, {data['condition']} condition, {len(data['runs'])} run(s) per policy"
    if data["smoke"]:
        note += ". SMOKE RUN: checks the harness, not a measurement"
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

    fig, ax = plt.subplots(figsize=(7.5, 4.2), layout="constrained")
    grouped(ax, ["Initial seats", "Released seats", "All booked seats"],
            [data["metrics"][k] for k in ("bot_share_initial", "bot_share_released", "bot_share_all")], 100, percent)
    snipers, people = data["journeys"]["sniper"]["participants"], sum(g["participants"] for g in data["journeys"].values())
    ax.axhline(100 * snipers / people, color=INK, linewidth=1, linestyle="--",
               label=f"Snipers' share of participants: {100 * snipers / people:.0f}%")
    ax.set_ylim(0, 108)
    ax.set_ylabel("Booked by snipers (%)", color=MUTED)
    style(ax, "Share of booked seats that went to sniper bots")
    ax.legend(frameon=False, loc="upper right")
    fig.get_layout_engine().set(rect=(0, 0.04, 1, 0.96))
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

    panels = ["human_success", "utilization", "reservation_p50", "half_booked", "bookings_peak", "hoarded", "released_idle_p50", "lock_waiters"]
    arrows = {"up": "higher is better", "down": "lower is better", "soonest": "lower is better; n/a: never",
              None: "context; low if few seats are sold"}
    fig, axes = plt.subplots(2, 4, figsize=(12, 5.6), layout="constrained")
    for ax, key in zip(axes.flat, panels, strict=True):
        v = data["metrics"][key]
        scale = 100 if v["unit"] == "%" else 1
        unit = "" if v["unit"] == "count" else v["unit"]
        grouped(ax, [""], [v], scale, lambda x, unit=unit: f"{x:.0f}%" if unit == "%" else f"{x:.1f} {unit}".strip())
        style(ax, "")
        ax.set_ylim(0, max(1, ax.get_ylim()[1]))
        ax.set_title(f"{v['label']}\n({arrows[v['better']]})", loc="left", fontsize=8.5, color=INK, wrap=True)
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
    parser.add_argument("--smoke", action="store_true", help="compare the smoke runs; the output says it is not a measurement")
    args = parser.parse_args()
    scenarios = [s for s in ("opening-drop", "released-inventory")
                 if any((args.condition_dir / f"{p}-{s}").glob("smoke" if args.smoke else "run-*") for p in POLICIES)]
    written = 0
    for scenario in scenarios:
        pairs = load_pairs(args.condition_dir, scenario, args.smoke)
        if not pairs:
            continue
        data = build(pairs)
        out = args.condition_dir / f"comparison-{scenario}{'-smoke' if args.smoke else ''}"
        out.mkdir(exist_ok=True)
        (out / "comparison.json").write_text(json.dumps(data, indent=1, sort_keys=True) + "\n")
        write_csv(data, out / "comparison.csv")
        draw_charts(data, out)
        write_report(data, out / "comparison.md")
        print(f"wrote {out / 'comparison.md'} from {len(pairs)} run(s) per policy")
        written += 1
    if not written:
        raise SystemExit(f"no runs of both policies in {args.condition_dir}")


if __name__ == "__main__":
    main()
