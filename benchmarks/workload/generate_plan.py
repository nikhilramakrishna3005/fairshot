#!/usr/bin/env python3
"""Generates a reproducible workload plan for one benchmark run.

Every behavior choice that does not depend on the server's answers is fixed here, from the run
seed: who takes part, in which role, when each participant starts, how long they stay, which
payment outcomes they will submit, and a per-participant seed for the k6 client's remaining
random choices (think times, seat picks). The same scenario, seed and accounts always produce a
byte-identical plan, so FCFS and FairShot runs can be driven by identical demand.

The plan is policy-agnostic: it describes demand, not how a policy serves it.
"""

import argparse
import csv
import hashlib
import json
import random
import sys

GENERATOR_VERSION = 1

# Behavior parameters per role, in milliseconds. Ranges are [min, max] and drawn uniformly by the
# k6 client from the participant's own seed, except start offsets, which are drawn here.
ROLE_BEHAVIOR = {
    # Scripted bot: no client-side think time, immediate retries, frequent polling.
    "sniper": {"thinkMs": [0, 0], "retryMs": [0, 0], "refreshMs": [500, 500], "payThinkMs": [0, 0]},
    # Person in a browser.
    "human": {"thinkMs": [500, 1500], "retryMs": [1000, 2000], "refreshMs": [3000, 6000], "payThinkMs": [2000, 5000]},
    # Holds a seat with no intent to pay; acts quickly to get one.
    "hoarder": {"thinkMs": [200, 600], "retryMs": [300, 800], "refreshMs": [1000, 2000], "payThinkMs": [0, 0]},
    # Released-inventory setup cohort: buys immediately so the initial inventory is gone.
    "filler": {"thinkMs": [100, 300], "retryMs": [100, 300], "refreshMs": [500, 1000], "payThinkMs": [500, 1000]},
}

SCENARIOS = {
    # Everyone wants one seat at the moment sales open (t = 0). Snipers fire at t = 0; people
    # react within 3 s; hoarders within 1.5 s. Sessions are long enough to see released seats.
    "opening-drop": {
        "description": "All participants compete for the initial inventory when sales open.",
        "sniper": {"startMs": [0, 0], "sessionMs": 90000},
        "human": {"startMs": [0, 3000], "sessionMs": 60000},
        "hoarder": {"startMs": [0, 1500], "sessionMs": 30000},
    },
    # A setup cohort (fillers plus hoarders) exactly exhausts the initial inventory at t = 0-3 s.
    # Hoarder holds then expire (hold TTL) and their seats are the released inventory. Contenders
    # (remaining humans and all snipers) arrive afterwards and compete only for released seats.
    "released-inventory": {
        "description": "Contenders compete only for seats released when hoarder holds expire.",
        "filler": {"startMs": [0, 3000], "sessionMs": 20000},
        "hoarder": {"startMs": [0, 1000], "sessionMs": 20000},
        "sniper": {"startMs": [5000, 5000], "sessionMs": 55000},
        "human": {"startMs": [5000, 35000], "sessionMs": 30000},
    },
}

# Experimental conditions (docs/comparison-experiment.md §2). "original" is the Task 04 workload and
# its plans stay byte-identical. "extended" adds the same constant to every participant's patience
# and changes nothing else. The constant was fixed before either policy was measured.
EXTENSION_MS = 540_000
CONDITIONS = ("original", "extended")

# Human payment intent: mostly approved; some declined once and retried; some provider timeouts.
HUMAN_PAYMENTS = [(0.90, ["SUCCESS"]), (0.05, ["DECLINE", "SUCCESS"]), (0.05, ["TIMEOUT"])]


def read_accounts(path):
    with open(path, newline="") as handle:
        rows = list(csv.DictReader(handle))
    for row in rows:
        row["ordinal"] = int(row["ordinal"])
        row["latency_ms"] = int(row["latency_ms"])
    return sorted(rows, key=lambda row: row["ordinal"])


def choose_payments(rng):
    draw = rng.random()
    cumulative = 0.0
    for probability, attempts in HUMAN_PAYMENTS:
        cumulative += probability
        if draw < cumulative:
            return attempts
    return HUMAN_PAYMENTS[-1][1]


def build_plan(scenario, seed, accounts, seat_count, max_accounts=None, condition="original"):
    if scenario not in SCENARIOS:
        raise ValueError(f"unknown scenario {scenario}")
    if condition not in CONDITIONS:
        raise ValueError(f"unknown condition {condition}")
    config = SCENARIOS[scenario]
    rng = random.Random(f"{seed}:{scenario}:plan")

    if max_accounts is not None:
        # Smoke runs: a deterministic, class-stratified sample keeps every role present.
        accounts = sorted(accounts, key=lambda a: hashlib.sha256(f"{seed}:sample:{a['ordinal']}".encode()).hexdigest())
        by_class = {}
        for account in accounts:
            by_class.setdefault(account["workload_class"], []).append(account)
        share = max_accounts / len(accounts)
        accounts = sorted((a for group in by_class.values() for a in group[:max(1, round(len(group) * share))]),
                          key=lambda a: a["ordinal"])

    roles = {}
    for account in accounts:
        roles[account["ordinal"]] = {"SNIPER_BOT": "sniper", "HOARDER": "hoarder", "HUMAN": "human"}[account["workload_class"]]

    if scenario == "released-inventory":
        hoarders = sum(1 for role in roles.values() if role == "hoarder")
        humans = sorted(ordinal for ordinal, role in roles.items() if role == "human")
        filler_count = seat_count - hoarders
        if max_accounts is not None:
            # A smoke sample is too small to exhaust the inventory; it only exercises the harness.
            filler_count = max(0, min(filler_count, len(humans) // 2))
        elif filler_count < 0 or filler_count > len(humans):
            raise ValueError(f"cannot fill {seat_count} seats with {hoarders} hoarders and {len(humans)} humans")
        for ordinal in rng.sample(humans, filler_count):
            roles[ordinal] = "filler"

    participants = []
    for account in accounts:
        role = roles[account["ordinal"]]
        timing = config[role]
        start_min, start_max = timing["startMs"]
        if role == "human":
            payments = choose_payments(rng)
        elif role in ("sniper", "filler"):
            payments = ["SUCCESS"]
        else:
            payments = []
        participants.append({
            "ordinal": account["ordinal"],
            "username": account["username"],
            "workloadClass": account["workload_class"],
            "role": role,
            "latencyMs": account["latency_ms"],
            "startOffsetMs": rng.randint(start_min, start_max),
            "sessionMs": timing["sessionMs"],
            "payments": payments,
            "rngSeed": rng.randrange(1, 2**32),
            **ROLE_BEHAVIOR[role],
        })

    plan = {
        "generatorVersion": GENERATOR_VERSION,
        "scenario": scenario,
        "description": config["description"],
        "seed": seed,
        "seatCount": seat_count,
        "seatsPerHold": 1,
        "humanPayments": [{"probability": p, "attempts": a} for p, a in HUMAN_PAYMENTS],
        "participants": participants,
    }
    if condition == "extended":
        for participant in participants:
            participant["sessionMs"] += EXTENSION_MS
        plan["condition"] = condition
        plan["extensionMs"] = EXTENSION_MS
    return plan


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--scenario", required=True, choices=sorted(SCENARIOS))
    parser.add_argument("--seed", required=True)
    parser.add_argument("--accounts", required=True, help="CSV with ordinal, username, workload_class, latency_ms")
    parser.add_argument("--seat-count", required=True, type=int)
    parser.add_argument("--max-accounts", type=int, help="smoke runs: stratified sample of about this many accounts")
    parser.add_argument("--condition", choices=CONDITIONS, default="original")
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)

    plan = build_plan(args.scenario, args.seed, read_accounts(args.accounts), args.seat_count, args.max_accounts,
                      args.condition)
    with open(args.output, "w") as handle:
        json.dump(plan, handle, indent=1, sort_keys=True)
        handle.write("\n")
    roles = {}
    for participant in plan["participants"]:
        roles[participant["role"]] = roles.get(participant["role"], 0) + 1
    print(f"plan {args.scenario} seed={args.seed}: {len(plan['participants'])} participants {roles}", file=sys.stderr)


if __name__ == "__main__":
    main()
