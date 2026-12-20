#!/usr/bin/env python3
"""Writes the plain-text summary of an overnight batch from the recorded files.

Usage: overnight_summary.py <results-dir> --outcome TEXT --started TEXT --stack TEXT [--archive SET=STATE]...

It repeats recorded verdicts and timings. It draws no conclusion about either policy.
"""

import argparse
import json
from datetime import datetime
from pathlib import Path

PLANNED = {"pilot-4": 4, "measurements-2": 20}


def describe(run_dir):
    """(started, text, valid) of one recorded run, finished or not."""
    name = f"{run_dir.parent.name} {run_dir.name}"
    run = json.loads((run_dir / "run.json").read_text()) if (run_dir / "run.json").exists() else {}
    started = run.get("started_at", "")
    if (run_dir / "INCOMPLETE").exists() or not (run_dir / "validity.json").exists():
        return started or "9999", f"{name:40} INCOMPLETE", False
    validity = json.loads((run_dir / "validity.json").read_text())
    checks = {c["check"]: c for c in validity["checks"]}
    timing = checks.get("generator_on_time", {}).get("found", "no timing recorded")
    text = f"{name:40} {'valid  ' if validity['valid'] else 'INVALID'}  {timing}"
    failed = [f"{c['check']}: {c['found']}" for c in validity["checks"] if not c["passed"]]
    return started, "\n".join([text, *[f"    failed {reason}" for reason in failed]]), validity["valid"]


def summarize(results, outcome, started, stack, archives):
    lines = ["FairShot overnight extended batch", "", f"Outcome:  {outcome}", f"Started:  {started}",
             f"Finished: {datetime.now().astimezone():%Y-%m-%d %H:%M:%S %Z}", f"Stack:    {stack}", ""]
    for name, planned in PLANNED.items():
        runs = sorted(describe(d) for d in (results / name / "extended").glob("*-*/*") if d.is_dir() and d.parent.name.startswith(("fcfs-", "fairshot-")))
        lines += [f"{name}: {len(runs)} of {planned} runs recorded, {sum(valid for *_, valid in runs)} valid"]
        lines += [f"  {text}" for _, text, _ in runs]
        for marker in sorted((results / name).glob("*/STOPPED.txt")):
            lines.append(f"  stopped: {marker.read_text().strip()}")
        lines += [f"  raw archive: {archives.get(name, 'none')}", ""]
    lines += ["This is a record of validity, not a result. Nothing was committed or pushed."]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("results", type=Path)
    parser.add_argument("--outcome", required=True)
    parser.add_argument("--started", required=True)
    parser.add_argument("--stack", required=True)
    parser.add_argument("--archive", action="append", default=[])
    args = parser.parse_args()
    print(summarize(args.results, args.outcome, args.started, args.stack, dict(a.split("=", 1) for a in args.archive)), end="")


if __name__ == "__main__":
    main()
