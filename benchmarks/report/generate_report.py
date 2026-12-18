#!/usr/bin/env python3
"""Builds the report for one policy and scenario from its run directories.

Usage: generate_report.py <results>/<policy>-<scenario>

Reads every run-N directory (and smoke/, reported separately), writes metrics.json into each,
and writes report.md plus PNG charts into the scenario directory. Every run is included: medians
and min-max ranges are computed over all repetitions, and each run's value is listed.
"""

import argparse
import json
import statistics
import subprocess
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import metrics as m  # noqa: E402

ROLE_ORDER = ["human", "sniper", "hoarder", "filler"]
ROLE_COLORS = {"human": "#1f77b4", "sniper": "#d62728", "hoarder": "#7f7f7f", "filler": "#2ca02c", "other": "#9467bd"}

POLICY_TEXT = {
    "fcfs": ("FCFS baseline", "Cinéva's current booking flow; no queue, no offers"),
    "fairshot": ("FairShot", "protected queue, randomized draw, admission-gated holds, exclusive offers"),
}


def summarize(values):
    present = [v for v in values if v is not None]
    if not present:
        return None
    return {"median": statistics.median(present), "min": min(present), "max": max(present), "values": values}


def pct(value):
    return "n/a" if value is None else f"{value * 100:.1f}%"


def num(value, digits=1):
    return "n/a" if value is None else f"{value:.{digits}f}"


def fmt_summary(summary, formatter):
    if summary is None:
        return "n/a | n/a | n/a | n/a"
    values = ", ".join(formatter(v) for v in summary["values"])
    return f"{formatter(summary['median'])} | {formatter(summary['min'])} | {formatter(summary['max'])} | {values}"


def ordered_roles(runs):
    present = {role for run in runs for role in run["by_role"]}
    return [r for r in ROLE_ORDER if r in present] + sorted(present - set(ROLE_ORDER))


def bucket_keys(runs):
    keys = {key for run in runs for key in run["by_bucket"]}
    return sorted(keys, key=lambda k: (ROLE_ORDER.index(k.split(":")[0]) if k.split(":")[0] in ROLE_ORDER else 99,
                                       int(k.split(":")[1])))


def chart_success_by_bucket(runs, path):
    keys = bucket_keys(runs)
    medians, lows, highs, colors = [], [], [], []
    for key in keys:
        s = summarize([r["by_bucket"].get(key, {}).get("success_rate") for r in runs])
        medians.append(s["median"] * 100 if s else 0)
        lows.append((s["median"] - s["min"]) * 100 if s else 0)
        highs.append((s["max"] - s["median"]) * 100 if s else 0)
        colors.append(ROLE_COLORS.get(key.split(":")[0], "#333333"))
    fig, ax = plt.subplots(figsize=(9, 4.5))
    labels = [f"{k.split(':')[0]}\n{k.split(':')[1]} ms" for k in keys]
    ax.bar(labels, medians, yerr=[lows, highs], color=colors, capsize=4)
    ax.set_ylabel("Booking success rate (%)")
    ax.set_ylim(0, 105)
    ax.set_title("Success rate by role and client-side delay bucket (median, min-max over runs)")
    fig.tight_layout()
    fig.savefig(path, dpi=120)
    plt.close(fig)


def chart_inventory(runs, roles, path):
    fig, ax = plt.subplots(figsize=(8, 4.5))
    width = 0.38
    positions = range(len(roles))
    for offset, (field, label, hatch) in enumerate([("bookings_initial_by_role", "initial inventory", ""),
                                                     ("bookings_released_by_role", "released inventory", "//")]):
        medians = [summarize([r[field].get(role, 0) for r in runs])["median"] for role in roles]
        ax.bar([p + (offset - 0.5) * width for p in positions], medians, width, label=label, hatch=hatch,
               color=[ROLE_COLORS.get(role, "#333333") for role in roles], edgecolor="black")
    ax.set_xticks(list(positions), roles)
    ax.set_ylabel("Seats booked (median over runs)")
    ax.set_title("Seats booked from initial and released inventory, by role")
    ax.legend()
    fig.tight_layout()
    fig.savefig(path, dpi=120)
    plt.close(fig)


def chart_latency(runs, path):
    endpoints = [e for e in m.ENDPOINTS if any(r["latency_ms"][e]["count"] for r in runs)]
    medians, lows, highs = [], [], []
    for endpoint in endpoints:
        s = summarize([r["latency_ms"][endpoint]["p95"] for r in runs])
        medians.append(s["median"])
        lows.append(s["median"] - s["min"])
        highs.append(s["max"] - s["median"])
    fig, ax = plt.subplots(figsize=(7, 4))
    ax.bar(endpoints, medians, yerr=[lows, highs], capsize=4, color="#4c72b0")
    ax.set_ylabel("p95 server response time (ms)")
    ax.set_title("p95 latency by endpoint (median, min-max over runs)")
    fig.tight_layout()
    fig.savefig(path, dpi=120)
    plt.close(fig)


def chart_cumulative(runs, roles, path):
    fig, ax = plt.subplots(figsize=(9, 4.5))
    for role in roles:
        for index, run in enumerate(runs):
            times = [t for t, r in run["booking_times_s"] if r == role]
            if not times:
                continue
            ax.step(times, range(1, len(times) + 1), where="post", color=ROLE_COLORS.get(role, "#333333"),
                    alpha=0.6, linewidth=1, label=role if index == 0 else None)
    ax.set_xlabel("Seconds since sales opened (t0)")
    ax.set_ylabel("Cumulative seats booked")
    ax.set_title("Bookings over time by role (one line per run)")
    ax.legend()
    fig.tight_layout()
    fig.savefig(path, dpi=120)
    plt.close(fig)


def write_report(scenario_dir, runs, smoke, meta):
    roles = ordered_roles(runs)
    scenario = runs[0]["scenario"]
    lines = [
        f"# {POLICY_TEXT[meta['policy']][0]}: {scenario}" + (f" ({meta['condition']} condition)" if "condition" in meta else ""),
        "",
        "Generated by `benchmarks/report/generate_report.py` from the run directories next to this file"
        f" (report generator at commit `{meta['report_commit']}`).",
        "All repetitions are included; nothing is excluded. Rates are per participant; each participant",
        "wants exactly one seat.",
        "",
        f"- **Scenario:** {meta['description']}",
        f"- **Policy:** {meta['policy']} ({POLICY_TEXT[meta['policy']][1]})",
        f"- **Runs:** {len(runs)}; seeds: {', '.join(r['seed'] for r in runs)}",
        f"- **Harness commit:** `{meta['commit']}`; k6 {meta['k6_version']}; plan generator v{meta['generator_version']}",
        f"- **Settings:** {meta['settings']}",
        f"- **Seed data:** {meta['seed_config']}",
        f"- **Host:** {meta['host']}",
        "",
        "## Correctness (every run)",
        "",
        "| Run | Seed | Invariant check | Bookings | Booked seats | Unresolved payments before / after the post-run poll |",
        "|---|---|---|---|---|---|",
    ]
    for index, run in enumerate(runs, 1):
        verdict = {0: "PASS", 1: "FAIL (violations)"}.get(run["invariant_exit_code"], "could not run")
        lines.append(f"| {index} | {run['seed']} | {verdict} | {run['bookings']} | {run['booked_seats']} | "
                     f"{run['unresolved_before_poll']} / {run['unresolved_after_poll']} |")
    if smoke:
        verdict = {0: "PASS", 1: "FAIL"}.get(smoke["invariant_exit_code"], "could not run")
        lines += ["", f"Smoke run (reduced population, seed {smoke['seed']}, {smoke['participants']} participants): "
                      f"invariant check {verdict}, {smoke['booked_seats']} seats booked. Not included in the aggregates."]

    lines += ["", "## Fairness metrics", "", "| Metric | Median | Min | Max | Per run |", "|---|---|---|---|---|"]
    lines.append(f"| Genuine-user (human) success rate | {fmt_summary(summarize([r['genuine_success_rate'] for r in runs]), pct)} |")
    for role in roles:
        lines.append(f"| Success rate: {role} | "
                     f"{fmt_summary(summarize([r['by_role'].get(role, {}).get('success_rate') for r in runs]), pct)} |")
    lines.append(f"| Bot share of all booked seats | {fmt_summary(summarize([r['bot_share_all_bookings'] for r in runs]), pct)} |")
    lines.append(f"| Bot share of initial inventory (of seats booked from initial inventory) | "
                 f"{fmt_summary(summarize([r['bot_share_initial'] for r in runs]), pct)} |")
    lines.append(f"| Bot share of released inventory (of all seats booked from released inventory) | "
                 f"{fmt_summary(summarize([r['bot_share_released'] for r in runs]), pct)} |")
    lines.append(f"| Bot share of released inventory among contenders (setup cohort excluded) | "
                 f"{fmt_summary(summarize([r['bot_share_released_contenders'] for r in runs]), pct)} |")
    lines.append(f"| Seats booked from initial inventory | {fmt_summary(summarize([r['bookings_initial'] for r in runs]), lambda v: num(v, 0))} |")
    lines.append(f"| Seats booked from released inventory | {fmt_summary(summarize([r['bookings_released'] for r in runs]), lambda v: num(v, 0))} |")
    lines.append(f"| Hoarded seat-minutes | {fmt_summary(summarize([r['hoarded_seat_minutes'] for r in runs]), num)} |")
    lines.append(f"| Seconds until every seat had been held at least once | "
                 f"{fmt_summary(summarize([r['seats_first_held_all_by_s'] for r in runs]), num)} |")
    lines.append("| False-positive penalties | n/a (no anti-hoarding policy exists) | | | |")

    lines += ["", "### Success rate by role and client-side delay bucket", "",
              "Delay buckets are client-side delays added before every request, not network latency.", "",
              "| Role | Delay (ms) | Participants | Median | Min | Max | Per run |", "|---|---|---|---|---|---|---|"]
    for key in bucket_keys(runs):
        role, bucket = key.split(":")
        count = runs[0]["by_bucket"].get(key, {}).get("participants", 0)
        lines.append(f"| {role} | {bucket} | {count} | "
                     f"{fmt_summary(summarize([r['by_bucket'].get(key, {}).get('success_rate') for r in runs]), pct)} |")

    lines += ["", "### Seats booked by role and inventory source (median over runs)", "",
              "| Role | Initial inventory | Released inventory |", "|---|---|---|"]
    for role in roles:
        initial = summarize([r["bookings_initial_by_role"].get(role, 0) for r in runs])["median"]
        released = summarize([r["bookings_released_by_role"].get(role, 0) for r in runs])["median"]
        lines.append(f"| {role} | {num(initial, 1)} | {num(released, 1)} |")

    lines += ["", "## Latency (server response time measured by k6, ms)", "",
              "| Endpoint | Requests (median) | p50 (median) | p95 median | p95 min | p95 max | p99 (median) |",
              "|---|---|---|---|---|---|---|"]
    for endpoint in m.ENDPOINTS + ["all"]:
        def stat(name, endpoint=endpoint):
            return summarize([r["latency_ms"][endpoint][name] for r in runs])
        count = stat("count")
        if not count or not count["median"]:
            continue
        p95 = stat("p95")
        lines.append(f"| {endpoint} | {num(count['median'], 0)} | {num(stat('p50')['median'])} | "
                     f"{num(p95['median'])} | {num(p95['min'])} | {num(p95['max'])} | {num(stat('p99')['median'])} |")

    lines += ["", "## Booking and payment outcomes (median over runs)", "", "| Outcome | Median | Min | Max |",
              "|---|---|---|---|"]
    for field, label in [("holds_by_status", "holds"), ("payments_by_status", "payment attempts"),
                         ("ledger_by_status", "provider ledger"), ("error_mix", "error responses"),
                         ("client_outcomes", "client session outcome")]:
        keys = sorted({k for r in runs for k in r[field]})
        for key in keys:
            s = summarize([r[field].get(key, 0) for r in runs])
            lines.append(f"| {label}: {key} | {num(s['median'], 0)} | {num(s['min'], 0)} | {num(s['max'], 0)} |")

    lines += ["", "## Charts", "", "![Success by bucket](success_by_bucket.png)", "",
              "![Inventory by role](inventory_by_role.png)", "", "![p95 latency](p95_latency.png)", "",
              "![Cumulative bookings](cumulative_bookings.png)", ""]
    (scenario_dir / "report.md").write_text("\n".join(lines))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("scenario_dir")
    args = parser.parse_args()
    scenario_dir = Path(args.scenario_dir)

    run_dirs = sorted(scenario_dir.glob("run-*"), key=lambda p: int(p.name.split("-")[1]))
    if not run_dirs:
        raise SystemExit(f"no run-N directories in {scenario_dir}")
    runs = []
    for run_dir in run_dirs:
        result = m.compute(m.load_run(run_dir))
        (run_dir / "metrics.json").write_text(json.dumps(result, indent=1, sort_keys=True) + "\n")
        runs.append(result)
    smoke = None
    if (scenario_dir / "smoke" / "run.json").exists():
        smoke = m.compute(m.load_run(scenario_dir / "smoke"))
        (scenario_dir / "smoke" / "metrics.json").write_text(json.dumps(smoke, indent=1, sort_keys=True) + "\n")

    meta = json.loads((run_dirs[0] / "run.json").read_text())
    meta["description"] = json.loads((run_dirs[0] / "plan.json").read_text())["description"]
    meta["report_commit"] = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                                           cwd=Path(__file__).resolve().parent).stdout.strip() or "unknown"
    roles = ordered_roles(runs)
    chart_success_by_bucket(runs, scenario_dir / "success_by_bucket.png")
    chart_inventory(runs, roles, scenario_dir / "inventory_by_role.png")
    chart_latency(runs, scenario_dir / "p95_latency.png")
    chart_cumulative(runs, roles, scenario_dir / "cumulative_bookings.png")
    write_report(scenario_dir, runs, smoke, meta)
    print(f"wrote {scenario_dir / 'report.md'} from {len(runs)} runs")


if __name__ == "__main__":
    main()
