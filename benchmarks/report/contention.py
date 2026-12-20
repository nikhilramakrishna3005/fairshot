"""What serializing one showtime costs (conflict C5), computed from one finished run.

The sampler looks twice a second, so waiting time is an estimate: waiting connections x 0.5 s. Three
parts are kept apart because they have different causes: the first ten seconds, when everybody arrives; long
waits, which grow from sample to sample; and everything else.
"""

import csv
import gzip
import json
from pathlib import Path

import numpy

SAMPLE_S = 0.5
ARRIVAL_S = 10
# After the arrivals an ordinary wait lasts at most tens of milliseconds. PostgreSQL looks for a deadlock after 1 s.
LONG_WAIT_MS = 200
DEADLOCK_TIMEOUT_MS = 1000
OPERATIONS = ["join", "hold", "accept_offer", "pay", "queue_status", "seat_map"]


def table(path):
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", newline="") as handle:
        return list(csv.DictReader(handle))


def long_waits(samples):
    """Groups consecutive samples with a long wait after the arrivals: one group per incident.
    samples: (seconds since t0, waiting connections, longest wait in ms)."""
    incidents = []
    for at, waiting, longest in samples:
        if at < ARRIVAL_S or not waiting or longest < LONG_WAIT_MS:
            continue
        if incidents and at - incidents[-1]["last_s"] <= 1.5 * SAMPLE_S:
            incidents[-1].update(last_s=at, waiting=max(waiting, incidents[-1]["waiting"]), longest_ms=longest)
        else:
            incidents.append({"first_s": at, "last_s": at, "waiting": waiting, "longest_ms": longest})
    return incidents


def stalled_passes(seat_events):
    """Moments (epoch ms) at which the allocator released a seat and needed at least 0.9 s to offer it.
    Both happen in one transaction, normally within a few milliseconds."""
    previous, moments = {}, []
    for event in sorted(seat_events, key=lambda e: int(e["id"])):
        before = previous.get(event["seat_id"])
        if before and before["new_status"] == "RELEASED" and event["new_status"] == "OFFERED":
            start = float(before["recorded_ms"])
            if float(event["recorded_ms"]) - start >= 0.9 * DEADLOCK_TIMEOUT_MS and not any(abs(start - m) < DEADLOCK_TIMEOUT_MS for m in moments):
                moments.append(start)
        previous[event["seat_id"]] = event
    return moments


def slots(entries):
    """How busy the admission slots were. Busy slots = admissions per second x seconds per admission.
    None when most admissions were never used: absent customers then block the slots until they expire."""
    used = [(float(e["admitted_ms"]), float(e["consumed_ms"])) for e in entries if e["admitted_ms"] and e["consumed_ms"]]
    if len(used) < 2 or 2 * len(used) < sum(bool(e["admitted_ms"]) for e in entries):
        return None
    first, last = min(a for a, _ in used), max(a for a, _ in used)
    occupied = sum(c - a for a, c in used) / len(used) / 1000
    rate = len(used) / ((last - first) / 1000)
    return {"admissions_per_s": rate, "seconds_per_admission": occupied, "busy_slots": rate * occupied}


def peak_per_second(times_ms):
    times = numpy.sort(numpy.asarray(times_ms, dtype=float))
    return int((numpy.searchsorted(times, times + 1000) - numpy.arange(len(times))).max()) if len(times) else 0


def analyze(run_dir):
    run_dir = Path(run_dir)
    t0 = json.loads((run_dir / "drop.json").read_text())["t0_ms"]
    raw = [[float(v) for v in line.split(",")] for line in (run_dir / "db-activity.csv").read_text().splitlines() if line.count(",") == 3]
    samples = [((at - t0) / 1000, waiting, longest) for at, _, waiting, longest in raw if at >= t0]
    waits = {"arrivals": 0.0, "long_waits": 0.0, "other": 0.0}
    for at, waiting, longest in samples:
        part = "arrivals" if at < ARRIVAL_S else "long_waits" if longest >= LONG_WAIT_MS else "other"
        waits[part] += waiting * SAMPLE_S

    latency = {}
    by_phase = {}
    incidents = long_waits(samples)
    slowed = 0
    for request in table(run_dir / "requests.csv.gz"):
        at, took = (float(request["time_ms"]) - t0) / 1000, float(request["duration_ms"])
        if request["endpoint"] in OPERATIONS:
            by_phase.setdefault((request["endpoint"], "arrivals" if at < ARRIVAL_S else "later"), []).append(took)
            slowed += took >= LONG_WAIT_MS and any(i["first_s"] - 1 <= at <= i["last_s"] + 1 for i in incidents)
    for (operation, phase), values in by_phase.items():
        p50, p95 = numpy.percentile(values, [50, 95])
        latency.setdefault(operation, {})[phase] = {"count": len(values), "p50": float(p50), "p95": float(p95), "max": max(values)}

    holds, entries, events = table(run_dir / "holds.csv"), table(run_dir / "queue_entries.csv"), table(run_dir / "seat_events.csv")
    return {
        "lock_wait_s": waits,
        "latency_ms": latency,
        "peak_holds_per_s": peak_per_second([h["created_ms"] for h in holds]),
        "peak_joins_per_s": peak_per_second([e["joined_ms"] for e in entries]),
        "slots": slots(entries),
        "offers": sum(e["new_status"] == "OFFERED" for e in events),
        "long_waits": incidents,
        "samples": [[at, longest] for at, waiting, longest in samples if waiting],
        "stalled_passes": len(stalled_passes(events)),
        "refused_busy": sum(int(r["count"]) for r in table(run_dir / "responses.csv") if r["code"] == "SEATS_BUSY"),
        "requests_slowed": slowed,
    }
