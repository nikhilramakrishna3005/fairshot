"""Per-run benchmark metrics (docs/benchmark-methodology.md §3), computed from one run directory.

Pure functions over the run's exported files, so they can be unit-tested without a database.
"""

import csv
import gzip
import json
from collections import Counter, defaultdict
from pathlib import Path

import numpy

ENDPOINTS = ["seat_map", "hold", "pay", "payment_status"]


def read_csv(path):
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", newline="") as handle:
        return list(csv.DictReader(handle))


def load_run(run_dir):
    run_dir = Path(run_dir)
    plan = json.loads((run_dir / "plan.json").read_text())
    return {
        "plan": plan,
        "accounts": read_csv(run_dir / "accounts.csv"),
        "holds": read_csv(run_dir / "holds.csv"),
        "bookings": read_csv(run_dir / "bookings.csv"),
        "payments": read_csv(run_dir / "payments.csv"),
        "seat_events": read_csv(run_dir / "seat_events.csv"),
        "requests": read_csv(run_dir / "requests.csv.gz"),
        "responses": read_csv(run_dir / "responses.csv"),
        "outcomes": read_csv(run_dir / "outcomes.csv"),
        "t0_ms": json.loads((run_dir / "drop.json").read_text())["t0_ms"],
        "run": json.loads((run_dir / "run.json").read_text()),
    }


def rate(numerator, denominator):
    return numerator / denominator if denominator else None


def percentiles(values):
    if not values:
        return {"count": 0, "p50": None, "p95": None, "p99": None}
    array = numpy.asarray(values, dtype=float)
    return {"count": len(values), "p50": float(numpy.percentile(array, 50)),
            "p95": float(numpy.percentile(array, 95)), "p99": float(numpy.percentile(array, 99))}


def hoarded_seat_minutes(holds, seat_events):
    """Seat-minutes held by holds that ended without a booking.

    A hold's seat is counted from the hold's creation until the hold expired or the seat changed
    owner, whichever came first (an expired hold's row can stay HELD until someone takes it).
    """
    events_by_seat = defaultdict(list)
    for event in seat_events:
        events_by_seat[event["seat_id"]].append(event)
    held_at = defaultdict(list)
    for seat_id, events in events_by_seat.items():
        events.sort(key=lambda e: int(e["id"]))
        for index, event in enumerate(events):
            if event["new_status"] == "HELD" and event["hold_id"]:
                following = events[index + 1] if index + 1 < len(events) else None
                held_at[event["hold_id"]].append(float(following["recorded_ms"]) if following else None)

    total = 0.0
    by_user = Counter()
    for hold in holds:
        if hold["status"] == "CONVERTED":
            continue
        created = float(hold["created_ms"])
        expires = float(hold["expires_ms"])
        for left_at in held_at.get(hold["hold_id"], []):
            end = expires if left_at is None else min(expires, left_at)
            minutes = max(0.0, end - created) / 60000
            total += minutes
            by_user[hold["user_id"]] += minutes
    return total, by_user


def compute(run):
    plan = run["plan"]
    participants = {p["ordinal"]: p for p in plan["participants"]}
    user_to_ordinal = {a["user_id"]: int(a["ordinal"]) for a in run["accounts"]}
    t0 = run["t0_ms"]

    def participant(user_id):
        return participants.get(user_to_ordinal.get(user_id))

    booked_users = set()
    initial_by_role, released_by_role = Counter(), Counter()
    booking_times = []
    for booking in run["bookings"]:
        p = participant(booking["user_id"])
        role = p["role"] if p else "other"
        booked_users.add(booking["user_id"])
        if booking["from_released"] == "t":
            released_by_role[role] += 1
        else:
            initial_by_role[role] += 1
        booking_times.append((float(booking["created_ms"]) - t0, role))
    booked_ordinals = {user_to_ordinal[u] for u in booked_users if u in user_to_ordinal}

    by_role = defaultdict(lambda: {"participants": 0, "booked": 0})
    by_bucket = defaultdict(lambda: {"participants": 0, "booked": 0})
    for ordinal, p in participants.items():
        booked = ordinal in booked_ordinals
        by_role[p["role"]]["participants"] += 1
        by_role[p["role"]]["booked"] += booked
        key = f"{p['role']}:{p['latencyMs']}"
        by_bucket[key]["participants"] += 1
        by_bucket[key]["booked"] += booked
    for group in list(by_role.values()) + list(by_bucket.values()):
        group["success_rate"] = rate(group["booked"], group["participants"])

    initial_total = sum(initial_by_role.values())
    released_total = sum(released_by_role.values())
    hoarded_total, hoarded_by_user = hoarded_seat_minutes(run["holds"], run["seat_events"])
    hoarded_by_role = Counter()
    for user_id, minutes in hoarded_by_user.items():
        p = participant(user_id)
        hoarded_by_role[p["role"] if p else "other"] += minutes

    durations = defaultdict(list)
    for request in run["requests"]:
        durations[request["endpoint"]].append(float(request["duration_ms"]))
    latency = {endpoint: percentiles(durations.get(endpoint, [])) for endpoint in ENDPOINTS}
    latency["all"] = percentiles([d for values in durations.values() for d in values])

    error_mix = Counter()
    for row in run["responses"]:
        if int(row["status"]) >= 400 or row["status"] == "0":
            error_mix[f"{row['endpoint']} {row['status']} {row['code'] or '-'}"] += int(row["count"])

    first_held = {}
    for event in run["seat_events"]:
        if event["new_status"] == "HELD" and event["seat_id"] not in first_held:
            first_held[event["seat_id"]] = float(event["recorded_ms"])
    sold_out_s = (max(first_held.values()) - t0) / 1000 if len(first_held) >= plan["seatCount"] else None

    return {
        "scenario": plan["scenario"],
        "seed": plan["seed"],
        "participants": len(participants),
        "by_role": dict(by_role),
        "by_bucket": dict(by_bucket),
        "genuine_success_rate": by_role["human"]["success_rate"] if "human" in by_role else None,
        "bookings_initial_by_role": dict(initial_by_role),
        "bookings_released_by_role": dict(released_by_role),
        "bookings_initial": initial_total,
        "bookings_released": released_total,
        # Denominator: seats booked from the initial inventory only (not all 500 bookings).
        "bot_share_initial": rate(initial_by_role["sniper"], initial_total),
        # Denominator: every seat booked from released inventory, including the setup cohort.
        "bot_share_released": rate(released_by_role["sniper"], released_total),
        # Denominator: released seats booked by contenders, excluding the setup cohort (fillers).
        "bot_share_released_contenders": rate(released_by_role["sniper"],
                                              released_total - released_by_role["filler"]),
        # Denominator: every booked seat.
        "bot_share_all_bookings": rate(initial_by_role["sniper"] + released_by_role["sniper"],
                                       initial_total + released_total),
        "hoarded_seat_minutes": hoarded_total,
        "hoarded_seat_minutes_by_role": dict(hoarded_by_role),
        "false_positive_penalties": None,
        "latency_ms": latency,
        "error_mix": dict(error_mix),
        "client_outcomes": {f"{r['role']}:{r['outcome']}": int(r["count"]) for r in run["outcomes"]},
        "seats_first_held_all_by_s": sold_out_s,
        "booking_times_s": sorted((t / 1000, role) for t, role in booking_times),
        "holds_by_status": dict(Counter(h["status"] for h in run["holds"])),
        "payments_by_status": dict(Counter(p["status"] for p in run["payments"])),
        "ledger_by_status": dict(Counter(p["ledger_status"] or "NONE" for p in run["payments"])),
        "bookings": len({b["booking_id"] for b in run["bookings"]}),
        "booked_seats": len(run["bookings"]),
        "unresolved_before_poll": run["run"]["unresolved_before_poll"],
        "unresolved_after_poll": run["run"]["unresolved_after_poll"],
        "invariant_exit_code": run["run"]["invariant_exit_code"],
    }
