#!/usr/bin/env python3
"""Decides whether a benchmark run may support a comparison, and stops measuring when one may not.

  validate.py run <run-dir>                       writes validity.json; exit 1 if the run is invalid
  validate.py gate <condition-dir> --scenario S [--pilot <condition-dir>] --harness-tree T --host H
                                                  exit 1 unless full measurements may start or continue

An invalid run stays in the results and in the reports. It only blocks conclusions: compare.py draws none
from a set that contains one. The limits were fixed before any full-size run
(docs/comparison-experiment.md section 11) and are the same for both policies.

A policy that performs badly is not an invalid run. Unsold seats, slow responses, refusals, errors answered
by the application and timeouts while it works are results and are reported as such. Requests that never
reached the application are not: they say something about the test stack, not about the policy.
"""

import argparse
import hashlib
import json
from pathlib import Path

import metrics as m

INCOMPLETE = "INCOMPLETE"
STOPPED = "STOPPED.txt"
FULL_PARTICIPANTS, FULL_SEATS = 2000, 500

# The smallest human delay bucket is 20 ms, the gap between the fastest two is 80 ms, and bots poll
# every 500 ms. Larger errors in the load generator could change who is fast.
MAX_LATE_START_P95_MS = 100
MAX_TIMER_LAG_P95_MS = 100
MAX_GENERATOR_CPU_SHARE = 0.5
# t0 is k6's clock, the queue's opening time is the server's.
MAX_CLOCK_OFFSET_MS = 100
MIN_SAMPLER_COVERAGE = 0.9
SAMPLE_INTERVAL_S = 0.5

REQUIRED_FILES = ["run.json", "plan.json", "accounts.csv", "holds.csv", "bookings.csv", "payments.csv", "seat_events.csv",
                  "requests.csv.gz", "responses.csv", "outcomes.csv", "journeys.csv", "queue_entries.csv", "drop.json",
                  "k6-summary.json", "db-activity.csv", "invariants.txt"]


def purpose_of(run):
    return run.get("purpose", "smoke" if run.get("smoke") else "measurement")


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def raw_output(run_dir):
    """The manifest is required; the archive itself may have been moved to external storage."""
    manifest = run_dir / "k6-raw.sha256"
    if not manifest.exists():
        return False, "no checksum of the raw k6 output; it was not retained"
    expected = manifest.read_text().split()[0]
    archive = run_dir / "k6-raw.json.gz"
    if not archive.exists():
        return True, f"archived elsewhere, sha256 {expected}"
    return (sha256(archive) == expected), f"sha256 {expected}"


def checks(loaded, result):
    """(id, passed, what was found, limit) for everything that can be decided from the loaded run."""
    run, generator = loaded["run"], result["generator"]
    participants = loaded["plan"]["participants"]
    planned = len(participants)
    found = []

    def check(name, passed, value, limit):
        found.append({"check": name, "passed": bool(passed), "found": value, "required": limit})

    if purpose_of(run) != "smoke":
        check("population", planned == FULL_PARTICIPANTS and loaded["plan"]["seatCount"] == FULL_SEATS,
              f"{planned} participants, {loaded['plan']['seatCount']} seats", f"{FULL_PARTICIPANTS} participants, {FULL_SEATS} seats")
    check("invariants", run["invariant_exit_code"] == 0, f"exit {run['invariant_exit_code']}", "exit 0")

    if run["policy"] == "fairshot":
        draw = loaded["draw"] or {}
        check("draw_reproduced", run.get("draw_exit_code") == 0 and draw.get("ranks_match_seed") and draw.get("late_entries_in_arrival_order"),
              f"ranks match seed: {draw.get('ranks_match_seed')}", "ranks recomputed from the seed equal the stored ranks")
        joined = sum(int(r["count"]) for r in loaded["responses"] if r["endpoint"] == "join" and r["status"] == "201")
        check("draw_covers_every_entry", draw.get("opening_entries", 0) + draw.get("late_entries", 0) == len(loaded["queue_entries"]) >= joined > 0,
              f"{len(loaded['queue_entries'])} entries, {joined} accepted joins", "every accepted join is in the draw or behind it")

    finished, iterations = generator["participants_finished"], generator["iterations"]
    check("workload_completed", run["k6_exit_code"] == 0 and finished == planned == iterations and not generator["dropped_iterations"],
          f"k6 exit {run['k6_exit_code']}, {finished} of {planned} finished, {iterations} iterations, {generator['dropped_iterations']} dropped",
          "k6 exit 0, everyone finished, none dropped")

    # The application never answers 502: the proxy does, when it has no working connection to the backend.
    proxy = loaded["proxy"]
    gateway = sum(int(r["count"]) for r in loaded["responses"] if r["status"] == "502")
    unanswered = sum(int(r["count"]) for r in loaded["responses"] if r["status"] == "0")
    logged = "no proxy log was recorded" if proxy is None else f"{proxy['connection_failures']} connection failures in the proxy log"
    check("proxy_reached_backend", proxy is not None and proxy["connection_failures"] == gateway == unanswered == 0,
          f"{logged}, {gateway} responses with status 502, {unanswered} requests without a response",
          "a recorded proxy log and none of the three")

    late, lag = generator["late_start_ms"]["p95"], generator["worst_timer_lag_ms"]["p95"]
    check("generator_on_time", late is not None and late <= MAX_LATE_START_P95_MS and lag is not None and lag <= MAX_TIMER_LAG_P95_MS,
          f"late start p95 {late} ms, worst timer delay per participant p95 {lag} ms", f"both at most {MAX_LATE_START_P95_MS} ms")
    cores = int(run["host"].split()[0]) if run["host"].split()[0].isdigit() else None
    used = generator["cpu_cores_used"]
    check("generator_cpu", cores and used is not None and used <= MAX_GENERATOR_CPU_SHARE * cores,
          f"{used if used is None else round(used, 2)} of {cores} cores", f"at most {MAX_GENERATOR_CPU_SHARE:.0%} of the host's cores")

    clocks = [run.get("environment", {}).get("database_clock"), run.get("database_clock_after")]
    offsets = [c["offset_ms"] if c else None for c in clocks]
    check("clock_synchronized", all(o is not None and abs(o) <= MAX_CLOCK_OFFSET_MS for o in offsets),
          f"offset before {offsets[0]} ms, after {offsets[1]} ms", f"both measured and within {MAX_CLOCK_OFFSET_MS} ms")

    ended = [float(j["ended_ms"]) / 1000 for j in loaded["journeys"] if j["ended_ms"]]
    elapsed = generator["elapsed_s"] or 0
    samples = (result["db_lock_waiters"] or {}).get("samples", 0)
    check("observation_covers_sessions", ended and elapsed >= max(ended) and samples * SAMPLE_INTERVAL_S >= MIN_SAMPLER_COVERAGE * elapsed,
          f"load {elapsed:.0f} s, last session ended at {max(ended, default=0):.0f} s, database sampled for {samples * SAMPLE_INTERVAL_S:.0f} s",
          f"load outlasts every session and sampling covers {MIN_SAMPLER_COVERAGE:.0%} of it")
    if run.get("condition") == "extended":
        # The premise of the condition: nobody stopped waiting while seats were still being handed out.
        leaves = min(p["startOffsetMs"] + p["sessionMs"] for p in participants) / 1000
        held = [(float(h["created_ms"]) - loaded["t0_ms"]) / 1000 for h in loaded["holds"]]
        check("service_within_patience", held and max(held) <= leaves,
              f"last hold at {max(held, default=0):.0f} s", f"before the first participant may leave, at {leaves:.0f} s")

    check("attribution_consistent", result["attribution_errors"] == 0 and result["bookings_initial"] + result["bookings_released"] == result["booked_seats"],
          f"{result['attribution_errors']} disagreements in {result['booked_seats']} booked seats", "labels equal those recomputed from the seat history")
    succeeded, captured = result["payments_by_status"].get("SUCCEEDED", 0), result["ledger_by_status"].get("CAPTURED", 0)
    check("payments_reconciled", run["unresolved_after_poll"] == 0 and succeeded == captured == result["bookings"],
          f"{result['bookings']} bookings, {succeeded} succeeded, {captured} captured, {run['unresolved_after_poll']} unresolved",
          "bookings, succeeded attempts and captures are equal; none unresolved")
    return found


def validate(run_dir, loaded=None, result=None):
    run_dir = Path(run_dir)
    missing = [name for name in REQUIRED_FILES if not (run_dir / name).exists()]
    if (run_dir / INCOMPLETE).exists() or missing:
        return {"valid": False, "complete": False, "checks": [
            {"check": "run_complete", "passed": False, "found": f"missing: {', '.join(missing)}" if missing else "the runner stopped before the end",
             "required": "every recorded file"}]}
    loaded = loaded or m.load_run(run_dir)
    found = checks(loaded, result or m.compute(loaded))
    retained, detail = raw_output(run_dir)
    found.append({"check": "raw_output_retained", "passed": retained, "found": detail, "required": "checksum recorded and matching"})
    return {"valid": all(c["passed"] for c in found), "complete": True, "purpose": purpose_of(loaded["run"]), "checks": found}


def failures(validity):
    return [f"{c['check']}: {c['found']}" for c in validity["checks"] if not c["passed"]]


def gate(condition_dir, scenario, pilot_dir, harness_tree, host):
    """Reasons why no full-size run may start now. Runs are validated again, not trusted from files."""
    reasons = []
    marker = condition_dir / STOPPED
    if marker.exists():
        reasons.append(f"measurements were stopped: {marker.read_text().strip()}")
    for policy in ("fcfs", "fairshot"):
        for run_dir in sorted((condition_dir / f"{policy}-{scenario}").glob("run-*")):
            reasons += [f"{policy} {run_dir.name}: {reason}" for reason in failures(validate(run_dir))]
        if pilot_dir is None:
            continue
        run_dir = pilot_dir / f"{policy}-{scenario}" / "pilot"
        if not run_dir.exists():
            reasons.append(f"no {policy} pilot in {pilot_dir}")
            continue
        validity = validate(run_dir)
        reasons += [f"{policy} pilot: {reason}" for reason in failures(validity)]
        if validity["complete"]:
            run = json.loads((run_dir / "run.json").read_text())
            if purpose_of(run) != "pilot" or run["condition"] != condition_dir.name or run["scenario"] != scenario:
                reasons.append(f"{policy} pilot: it is not a {condition_dir.name} {scenario} pilot")
            if run.get("harness_tree") != harness_tree:
                reasons.append(f"{policy} pilot: the harness or application changed since the pilot")
            if run["host"] != host:
                reasons.append(f"{policy} pilot: it ran on another host")
    return reasons


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run").add_argument("run_dir", type=Path)
    command = commands.add_parser("gate")
    command.add_argument("condition_dir", type=Path)
    command.add_argument("--scenario", required=True)
    command.add_argument("--pilot", type=Path)
    command.add_argument("--harness-tree", required=True)
    command.add_argument("--host", required=True)
    args = parser.parse_args()
    if args.command == "run":
        validity = validate(args.run_dir)
        (args.run_dir / "validity.json").write_text(json.dumps(validity, indent=1) + "\n")
        for reason in failures(validity):
            print(f"INVALID {reason}")
        return 0 if validity["valid"] else 1
    reasons = gate(args.condition_dir, args.scenario, args.pilot, args.harness_tree, args.host)
    for reason in reasons:
        print(f"BLOCKED {reason}")
    return 1 if reasons else 0


if __name__ == "__main__":
    raise SystemExit(main())
