"""Per-run benchmark metrics (docs/benchmark-methodology.md §3), computed from one run directory.

Pure functions over the run's exported files, so they can be unit-tested without a database.
"""

import csv
import gzip
import json
from collections import Counter, defaultdict
from pathlib import Path

import numpy

ENDPOINTS = ["join", "queue_status", "seat_map", "hold", "offer_status", "accept_offer", "pay", "payment_status"]

# How a participant's journey ended, for participants without a booking. Every participant is in exactly
# one group (booked, or one of these), so the groups add up to the population.
JOURNEYS = ["booked", "held_without_paying", "gave_up", "lost_turn", "refused", "payment_failed", "incomplete"]


def read_csv(path):
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", newline="") as handle:
        return list(csv.DictReader(handle))


def load_run(run_dir):
    run_dir = Path(run_dir)

    def optional(name):
        """Files that runs recorded before Task 09B do not have."""
        return read_csv(run_dir / name) if (run_dir / name).exists() else []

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
        "journeys": optional("journeys.csv"),
        "queue_entries": optional("queue_entries.csv"),
        "proxy": json.loads((run_dir / "proxy.json").read_text()) if (run_dir / "proxy.json").exists() else None,
        "db_activity": read_db_activity(run_dir / "db-activity.csv"),
        "k6_summary": json.loads((run_dir / "k6-summary.json").read_text()) if (run_dir / "k6-summary.json").exists() else {},
        "draw": json.loads((run_dir / "draw.json").read_text()) if (run_dir / "draw.json").exists() else None,
        "t0_ms": json.loads((run_dir / "drop.json").read_text())["t0_ms"],
        "run": json.loads((run_dir / "run.json").read_text()),
    }


def read_db_activity(path):
    """Rows of "epoch ms, active connections, connections waiting for a lock, longest lock wait in ms"."""
    if not path.exists():
        return []
    rows = [line.split(",") for line in path.read_text().splitlines()]
    return [[float(v) for v in row] for row in rows if len(row) == 4]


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


def hold_ends(holds, seat_events):
    """When each hold that ended without a booking stopped owning its seat: its expiry, or earlier if
    the seat changed owner first. Returns (seat_id, end_ms, next_claim_ms or None) per such hold."""
    events_by_seat = defaultdict(list)
    for event in seat_events:
        events_by_seat[event["seat_id"]].append(event)
    position = {}
    for seat_id, events in events_by_seat.items():
        events.sort(key=lambda e: int(e["id"]))
        for index, event in enumerate(events):
            if event["new_status"] == "HELD" and event["hold_id"]:
                position[event["hold_id"]] = (seat_id, index)
    result = []
    for hold in holds:
        if hold["status"] == "CONVERTED" or hold["hold_id"] not in position:
            continue
        seat_id, index = position[hold["hold_id"]]
        later = events_by_seat[seat_id][index + 1:]
        end = float(hold["expires_ms"])
        if later:
            end = min(end, float(later[0]["recorded_ms"]))
        claim = next((float(e["recorded_ms"]) for e in later if e["new_status"] == "HELD"), None)
        result.append((seat_id, end, claim))
    return result


def released_claims(run, participants, ordinal_of):
    """Who got each released seat, and who was competing for it at that moment.

    A seat is released when a hold ends without a booking. The competitors are the participants whose
    session was running, according to their own client, and who had not obtained a hold before. The
    same definition applies to both policies, so a claim can be judged against the people who
    could have made it instead of against the whole population. Returns None without journeys.
    """
    if not run["journeys"]:
        return None
    t0 = run["t0_ms"]
    session = {int(j["ordinal"]): (t0 + float(j["started_ms"]), t0 + float(j["ended_ms"]) if j["ended_ms"] else float("inf"))
               for j in run["journeys"] if j["started_ms"]}
    first_hold = {}
    owner = {}
    for hold in run["holds"]:
        ordinal = ordinal_of.get(hold["user_id"])
        owner[hold["hold_id"]] = ordinal
        first_hold[ordinal] = min(first_hold.get(ordinal, float("inf")), float(hold["created_ms"]))
    created = {h["hold_id"]: float(h["created_ms"]) for h in run["holds"]}
    claimed, seen = [], set()
    for event in sorted(run["seat_events"], key=lambda e: int(e["id"])):
        if event["new_status"] != "HELD" or not event["hold_id"]:
            continue
        if event["seat_id"] not in seen:
            seen.add(event["seat_id"])
            continue
        winner, at = owner.get(event["hold_id"]), created.get(event["hold_id"])
        if winner is None or at is None:
            continue
        pool = {o for o, (start, end) in session.items() if start <= at <= end and first_hold.get(o, float("inf")) >= at}
        pool.add(winner)
        claimed.append((participants[winner]["role"], Counter(participants[o]["role"] for o in pool)))
    bots = sum(role == "sniper" for role, _ in claimed)
    return {
        "claims": len(claimed),
        "claims_by_role": dict(Counter(role for role, _ in claimed)),
        "bot_claims": bots,
        "bot_share_of_claims": rate(bots, len(claimed)),
        # Mean over claims of the snipers' share of the competitors: the bot share if every competitor
        # had had the same chance.
        "bot_share_of_competitors": sum(pool["sniper"] / sum(pool.values()) for _, pool in claimed) / len(claimed) if claimed else None,
        "competitors_mean": sum(sum(pool.values()) for _, pool in claimed) / len(claimed) if claimed else None,
    }


def attribution_errors(run):
    """Bookings whose initial or released label disagrees with the seat history, recomputed here
    independently of the export query that assigned the label."""
    first_owner = {}
    for event in sorted(run["seat_events"], key=lambda e: int(e["id"])):
        if event["new_status"] == "HELD" and event["hold_id"]:
            first_owner.setdefault(event["seat_id"], event["hold_id"])
    return sum((b["from_released"] == "t") != (first_owner.get(b["seat_id"]) != b["hold_id"]) for b in run["bookings"])


def journey_group(outcome, booked):
    """The database decides who booked; the client's outcome explains everyone else."""
    if booked:
        return "booked"
    if not outcome or outcome in ("booked", "payment_unresolved"):
        return "incomplete"
    if outcome == "held_without_paying":
        return outcome
    if outcome == "no_hold":
        return "gave_up"
    if outcome == "turn_forfeited":
        return "lost_turn"
    if outcome == "declined" or outcome.startswith(("pay_error_", "payment_")):
        return "payment_failed"
    return "refused"


def peak_per_second(times_ms, window_ms=10_000):
    """Highest average rate over any window of that length."""
    times = sorted(times_ms)
    best = start = 0
    for end, time in enumerate(times):
        while time - times[start] >= window_ms:
            start += 1
        best = max(best, end - start + 1)
    return best / (window_ms / 1000)


def comparison_metrics(run, participants, participant, booked_ordinals, ordinal_of):
    """Metrics added for the policy comparison (docs/comparison-experiment.md section 5)."""
    t0 = run["t0_ms"]
    seats = run["plan"]["seatCount"]
    journeys = {int(j["ordinal"]): j for j in run["journeys"]}

    groups = {role: dict.fromkeys(JOURNEYS, 0) for role in {p["role"] for p in participants.values()}}
    disagreements = 0
    for ordinal, p in participants.items():
        outcome = journeys.get(ordinal, {}).get("outcome", "")
        groups[p["role"]][journey_group(outcome, ordinal in booked_ordinals)] += 1
        disagreements += (outcome == "booked") != (ordinal in booked_ordinals)

    def human_class_rate(latency=None):
        group = [o for o, p in participants.items() if p.get("workloadClass", "HUMAN" if p["role"] in ("human", "filler") else "") == "HUMAN"
                 and latency in (None, p["latencyMs"])]
        return rate(sum(o in booked_ordinals for o in group), len(group))

    human_latencies = sorted({p["latencyMs"] for p in participants.values() if p["role"] == "human"})

    def speed_ratio(success):
        if len(human_latencies) < 2:
            return None
        fastest, slowest = success(human_latencies[0]), success(human_latencies[-1])
        return rate(fastest, slowest) if fastest is not None and slowest else None

    def human_rate(latency):
        group = [o for o, p in participants.items() if p["role"] == "human" and p["latencyMs"] == latency]
        return rate(sum(o in booked_ordinals for o in group), len(group))

    reservation = defaultdict(list)
    for booking in run["bookings"]:
        p = participant(booking["user_id"])
        if p:
            reservation[p["role"]].append((float(booking["created_ms"]) - t0 - p["startOffsetMs"]) / 1000)

    entries = run["queue_entries"]
    turn_wait, admission_wait = defaultdict(list), defaultdict(list)
    entry_status = defaultdict(Counter)
    for entry in entries:
        p = participant(entry["user_id"])
        role = p["role"] if p else "other"
        entry_status[role][entry["status"]] += 1
        joined = float(entry["joined_ms"])
        turns = [float(entry[k]) for k in ("admitted_ms", "offered_ms") if entry[k]]
        if entry["admitted_ms"]:
            admission_wait[role].append((float(entry["admitted_ms"]) - joined) / 1000)
        if turns:
            turn_wait[role].append((min(turns) - joined) / 1000)

    final = {}
    for event in sorted(run["seat_events"], key=lambda e: int(e["id"])):
        final[event["seat_id"]] = event["new_status"]
    final_status = Counter(final.values())
    final_status["AVAILABLE"] += seats - len(final)
    final_status["never held"] = seats - len({e["seat_id"] for e in run["seat_events"] if e["new_status"] == "HELD"})

    ends = hold_ends(run["holds"], run["seat_events"])
    booked_times = sorted(float(b["created_ms"]) for b in run["bookings"])
    hold_times = [float(h["created_ms"]) for h in run["holds"]]
    activity = run["db_activity"]
    lags = [float(j["timer_lag_ms"]) for j in run["journeys"] if j["timer_lag_ms"]]
    late_starts = [float(j["started_ms"]) - participants[o]["startOffsetMs"] for o, j in journeys.items() if j["started_ms"]]
    info = run["run"]
    k6 = run["k6_summary"].get("metrics", {})
    contender_roles = ("human", "sniper")

    def everyone(by_role):
        return percentiles([v for values in by_role.values() for v in values])

    return {
        "journeys_by_role": groups,
        # Client and database disagree about a booking (for example a response lost after commit).
        "journey_disagreements": disagreements if journeys else None,
        "released_only": released_claims(run, participants, ordinal_of),
        "attribution_errors": attribution_errors(run),
        "human_class_participants": sum(1 for p in participants.values()
                                        if p.get("workloadClass", "HUMAN" if p["role"] in ("human", "filler") else "") == "HUMAN"),
        "human_class_success_rate": human_class_rate(),
        "fastest_to_slowest_human_ratio": speed_ratio(human_rate),
        "fastest_to_slowest_human_class_ratio": speed_ratio(human_class_rate),
        "inventory_utilization": rate(len(run["bookings"]), seats),
        "seats_ever_held_share": rate(seats - final_status["never held"], seats),
        "final_seat_status": dict(final_status),
        "leftover_initial_bookings_by_contenders": sum(
            1 for b in run["bookings"] if b["from_released"] != "t" and (participant(b["user_id"]) or {}).get("role") in contender_roles)
        if run["plan"]["scenario"] == "released-inventory" else None,
        "seconds_to_half_of_seats_booked": (booked_times[(seats + 1) // 2 - 1] - t0) / 1000 if len(booked_times) >= (seats + 1) // 2 else None,
        "seconds_to_last_booking": (booked_times[-1] - t0) / 1000 if booked_times else None,
        "released_seats": len(ends),
        "released_seats_claimed_again": sum(claim is not None for _, _, claim in ends),
        "released_seat_idle_s": percentiles([max(0.0, claim - end) / 1000 for _, end, claim in ends if claim is not None]),
        "seconds_to_reservation": everyone(reservation),
        "seconds_to_reservation_by_role": {role: percentiles(v) for role, v in reservation.items()},
        "seconds_to_turn": everyone(turn_wait),
        "seconds_to_turn_by_role": {role: percentiles(v) for role, v in turn_wait.items()},
        "seconds_to_admission": everyone(admission_wait),
        "queue_entries": len(entries),
        "queue_entries_by_role_and_status": {role: dict(c) for role, c in entry_status.items()},
        "turns_forfeited": sum(c["FORFEITED"] for c in entry_status.values()),
        "draw": run["draw"],
        "holds_per_s_peak_10s": peak_per_second(hold_times),
        "bookings_per_s_peak_10s": peak_per_second(booked_times),
        "requests_per_s": rate(len(run["requests"]), info.get("k6_elapsed_s")),
        "db_lock_waiters": {"samples": len(activity), "mean": sum(r[2] for r in activity) / len(activity),
                            "max": max(r[2] for r in activity), "share_of_samples_waiting": sum(r[2] > 0 for r in activity) / len(activity),
                            "longest_wait_ms": max(r[3] for r in activity),
                            "active_connections_mean": sum(r[1] for r in activity) / len(activity),
                            "active_connections_max": max(r[1] for r in activity)} if activity else None,
        "generator": {
            "participants_finished": sum(1 for j in run["journeys"] if j["outcome"]),
            "iterations": k6.get("iterations", {}).get("count", 0),
            "dropped_iterations": k6.get("dropped_iterations", {}).get("count", 0),
            "k6_exit_code": info.get("k6_exit_code"),
            "cpu_cores_used": rate(info.get("k6_cpu_s", 0), info.get("k6_elapsed_s")),
            "late_start_ms": percentiles(late_starts),
            "worst_timer_lag_ms": percentiles(lags) | {"max": max(lags) if lags else None},
            "elapsed_s": info.get("k6_elapsed_s"),
            "planned_s": max(p["startOffsetMs"] + p["sessionMs"] for p in participants.values()) / 1000,
        },
        "requests_without_response": sum(int(r["count"]) for r in run["responses"] if r["status"] == "0"),
        "server_errors": sum(int(r["count"]) for r in run["responses"] if int(r["status"]) >= 500),
        "draw_exit_code": info.get("draw_exit_code"),
    }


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
        **comparison_metrics(run, participants, participant, booked_ordinals, user_to_ordinal),
    }
