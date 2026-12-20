#!/usr/bin/env python3
"""Checks finished measurement runs again, without using the code that computed the reported metrics.

Usage: verify_measurements.py <condition-dir> [<condition-dir> ...] --output <file.json>

For every run: the raw k6 output matches its checksum and reduces to the stored files; the plan is
regenerated from its seed; the draw is recomputed; seats, holds, bookings and payments are followed
through the recorded history; and the headline results are recounted from the exported tables. Raw output
that was moved to external storage fails the check: restore it first (archive-raw.sh restore).
Exit 1 if any check fails.
"""

import argparse
import csv
import gzip
import hashlib
import json
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

BENCH = Path(__file__).resolve().parent.parent
REDUCED = ["requests.csv.gz", "responses.csv", "outcomes.csv", "journeys.csv", "drop.json"]


def rows(path):
    with open(path, newline="") as handle:
        return list(csv.DictReader(handle))


def content(path):
    data = Path(path).read_bytes()
    return gzip.decompress(data) if str(path).endswith(".gz") else data


def seat_history_problems(events, holds, bookings, entries, protected):
    """Follows every seat from event to event. Returns a list of problems; empty means none."""
    problems = []
    hold_by_id = {h["hold_id"]: h for h in holds}
    entry_user = {e["entry_id"]: e["user_id"] for e in entries}
    by_seat = defaultdict(list)
    for event in sorted(events, key=lambda e: int(e["id"])):
        by_seat[event["seat_id"]].append(event)
    for seat, history in by_seat.items():
        status, owner, offered_to, booked = "AVAILABLE", None, None, False
        for event in history:
            new = event["new_status"]
            if event["old_status"] != status:
                problems.append(f"seat {seat}: {event['old_status']} follows {status}")
            if booked:
                problems.append(f"seat {seat}: changed after it was booked")
            if new == "HELD":
                hold = hold_by_id.get(event["hold_id"])
                if hold is None:
                    problems.append(f"seat {seat}: held by an unknown hold")
                elif status == "HELD" and float(hold_by_id[owner]["expires_ms"]) > float(hold["created_ms"]):
                    problems.append(f"seat {seat}: taken from a hold that had not expired")
                elif status == "OFFERED" and entry_user.get(offered_to) != hold["user_id"]:
                    problems.append(f"seat {seat}: an offer was taken by someone else")
                if protected and status not in ("AVAILABLE", "OFFERED"):
                    problems.append(f"seat {seat}: {status} seat taken without an offer")
                owner = event["hold_id"]
            booked = booked or new == "BOOKED"
            offered_to = event["offer_entry_id"] or None
            status = new
    for what, key in (("seat", "seat_id"), ("hold", "hold_id"), ("customer", "user_id")):
        for value, count in Counter(b[key] for b in bookings).items():
            if count > 1:
                problems.append(f"{what} {value} has {count} bookings")
    for booking in bookings:
        hold = hold_by_id[booking["hold_id"]]
        if hold["status"] != "CONVERTED" or float(booking["created_ms"]) > float(hold["expires_ms"]):
            problems.append(f"booking {booking['booking_id']}: its hold was {hold['status']} or had expired")
        if by_seat[booking["seat_id"]][-1]["new_status"] != "BOOKED":
            problems.append(f"booking {booking['booking_id']}: its seat is not booked")
    return problems


def recount(plan, accounts, bookings):
    """The headline results, counted directly from the plan and the bookings table."""
    ordinal = {a["user_id"]: int(a["ordinal"]) for a in accounts}
    person = {p["ordinal"]: p for p in plan["participants"]}
    winners = [person[ordinal[b["user_id"]]] for b in bookings]
    everyone, won = Counter(p["role"] for p in plan["participants"]), Counter(p["role"] for p in winners)
    humans = everyone["human"] + everyone["filler"]
    return {
        "utilization": len(bookings) / plan["seatCount"],
        "human_success": won["human"] / everyone["human"],
        "human_class_success": (won["human"] + won["filler"]) / humans,
        "sniper_success": won["sniper"] / everyone["sniper"],
        "bot_share_all": won["sniper"] / len(bookings) if bookings else None,
    }


def verify_run(run_dir, scratch):
    """Returns (checks, recounted results). A check is True, or a text that says what is wrong."""
    run = json.loads((run_dir / "run.json").read_text())
    plan = json.loads((run_dir / "plan.json").read_text())
    checks = {}

    def command(*args):
        return subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True).returncode == 0

    raw = run_dir / "k6-raw.json.gz"
    checks["raw_checksum"] = raw.exists() and hashlib.sha256(raw.read_bytes()).hexdigest() == (run_dir / "k6-raw.sha256").read_text().split()[0] \
        or "the raw output is missing or changed"
    reduced = raw.exists() and command(BENCH / "report/k6_reduce.py", raw, scratch)
    different = [name for name in REDUCED if not reduced or content(scratch / name) != content(run_dir / name)]
    checks["raw_reduces_to_stored_files"] = not different or f"different: {', '.join(different)}"

    plans = {}
    for condition in {"original", run["condition"]}:
        plans[condition] = scratch / f"{condition}.json"
        command(BENCH / "workload/generate_plan.py", "--scenario", run["scenario"], "--seed", run["seed"], "--accounts", run_dir / "accounts.csv",
                "--seat-count", plan["seatCount"], "--condition", condition, "--output", plans[condition])
    checks["plan_regenerated"] = plans[run["condition"]].read_bytes() == (run_dir / "plan.json").read_bytes() or "the plan differs from its seed's"
    original = json.loads(plans["original"].read_text())["participants"]
    extra = 540_000 if run["condition"] == "extended" else 0
    checks["only_patience_differs_from_original"] = [p | {"sessionMs": p["sessionMs"] + extra} for p in original] == plan["participants"] \
        or "another field differs from the original plan"

    entries = rows(run_dir / "queue_entries.csv")
    if run["policy"] == "fairshot":
        checks["draw_recomputed"] = command(BENCH / "workload/draw.py", "verify", "--run-seed", run["seed"], "--entries",
                                            run_dir / "queue_entries.csv", "--output", scratch / "draw.json") or "ranks do not follow from the seed"
    else:
        checks["no_queue"] = not entries or "an FCFS run has queue entries"

    holds, bookings, payments = (rows(run_dir / f"{name}.csv") for name in ("holds", "bookings", "payments"))
    problems = seat_history_problems(rows(run_dir / "seat_events.csv"), holds, bookings, entries, run["policy"] == "fairshot")
    checks["seat_history"] = not problems or "; ".join(problems[:5])
    paid = Counter(p["hold_id"] for p in payments if p["status"] == "SUCCEEDED" and p["ledger_status"] == "CAPTURED")
    captured = sum(p["ledger_status"] == "CAPTURED" for p in payments)
    checks["one_capture_per_booking"] = paid == Counter(b["hold_id"] for b in bookings) and captured == len(bookings) or "captures and bookings differ"
    text = (run_dir / "invariants.txt").read_text()
    checks["invariant_checker"] = run["invariant_exit_code"] == 0 and "RESULT: PASS" in text or "the invariant checker did not pass"
    return checks, recount(plan, rows(run_dir / "accounts.csv"), bookings)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("condition_dirs", nargs="+", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    results, failed = [], 0
    for condition_dir in args.condition_dirs:
        for run_dir in sorted(condition_dir.glob("f*-*/run-*")):
            with tempfile.TemporaryDirectory() as scratch:
                checks, counted = verify_run(run_dir, Path(scratch))
            problems = {name: found for name, found in checks.items() if found is not True}
            failed += bool(problems)
            run = json.loads((run_dir / "run.json").read_text())
            results.append({"source": str(run_dir.resolve().relative_to(BENCH / "results")), "condition": run["condition"], "scenario": run["scenario"],
                            "policy": run["policy"], "seed": run["seed"], "started_at": run["started_at"], "commit": run["commit"],
                            "raw_sha256": (run_dir / "k6-raw.sha256").read_text().split()[0],
                            "checks_passed": sorted(set(checks) - set(problems)), "problems": problems, "recounted": counted})
            print(f"{results[-1]['source']}: {'FAILED ' + str(problems) if problems else 'ok'}")
    args.output.write_text(json.dumps(results, indent=1) + "\n")
    print(f"{len(results) - failed} of {len(results)} runs verified")
    return 1 if failed or not results else 0


if __name__ == "__main__":
    raise SystemExit(main())
