#!/usr/bin/env python3
"""The draw seed of a run, and proof that the server's draw was the one that seed determines.

  draw.py seed --run-seed S            prints the 64-bit seed for fairshot.random.seed
  draw.py verify --run-seed S --entries queue_entries.csv --output draw.json

The draw is deterministic given its inputs: the opening-window entries in id (arrival) order, and the
seed. Which participant got which entry id is decided by request timing and is not reproducible. The
verification therefore recomputes the ranks from the recorded entry ids, in an independent
implementation of java.util.Random and Collections.shuffle, and compares them with the stored ranks.
"""

import argparse
import csv
import hashlib
import json

MASK = (1 << 48) - 1


def draw_seed(run_seed):
    """Derived from the run seed, so it is fixed before the run and never chosen by its result."""
    return int.from_bytes(hashlib.sha256(f"{run_seed}:draw".encode()).digest()[:8], "big", signed=True)


class JavaRandom:
    """java.util.Random, whose algorithm its documentation fixes."""

    def __init__(self, seed):
        self.state = (seed ^ 0x5DEECE66D) & MASK

    def _next31(self):
        self.state = (self.state * 0x5DEECE66D + 0xB) & MASK
        return self.state >> 17

    def next_int(self, bound):
        bits = self._next31()
        if bound & (bound - 1) == 0:
            return (bound * bits) >> 31
        while bits - bits % bound + (bound - 1) >= 1 << 31:
            bits = self._next31()
        return bits % bound


def rank_order(entry_ids, seed):
    """AdmissionDraw.rankOrder: sort the ids, then Collections.shuffle."""
    order = sorted(entry_ids)
    random = JavaRandom(seed)
    for size in range(len(order), 1, -1):
        other = random.next_int(size)
        order[size - 1], order[other] = order[other], order[size - 1]
    return order


def verify(entries, run_seed):
    opening = [e for e in entries if e["band"] == "OPENING"]
    late = [e for e in entries if e["band"] == "LATE"]
    stored = [int(e["entry_id"]) for e in sorted(opening, key=lambda e: int(e["rank"] or 0))]
    unranked = sum(1 for e in entries if not e["rank"])
    ids = sorted(stored)
    late_ids = [int(e["entry_id"]) for e in sorted(late, key=lambda e: int(e["rank"] or 0))]
    matches = not unranked and bool(opening) and stored == rank_order(stored, draw_seed(run_seed))
    return {
        "draw_seed": draw_seed(run_seed),
        "opening_entries": len(opening),
        "late_entries": len(late),
        "unranked_entries": unranked,
        "ranks_match_seed": matches,
        "late_entries_in_arrival_order": late_ids == sorted(late_ids),
        # Identical between two runs with the same seed and the same number of opening entries, even
        # though different participants occupy the arrival positions.
        "rank_by_arrival_position_sha256": hashlib.sha256(
            ",".join(str(stored.index(i) + 1) for i in ids).encode()).hexdigest(),
        "participants_in_rank_order_sha256": hashlib.sha256(
            ",".join(e["user_id"] for e in sorted(opening, key=lambda e: int(e["rank"] or 0))).encode()).hexdigest(),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("seed", "verify"):
        commands.add_parser(name).add_argument("--run-seed", required=True)
    commands.choices["verify"].add_argument("--entries", required=True)
    commands.choices["verify"].add_argument("--output", required=True)
    args = parser.parse_args(argv)
    if args.command == "seed":
        print(draw_seed(args.run_seed))
        return 0
    with open(args.entries, newline="") as handle:
        result = verify(list(csv.DictReader(handle)), args.run_seed)
    with open(args.output, "w") as handle:
        json.dump(result, handle, indent=1, sort_keys=True)
        handle.write("\n")
    return 0 if result["ranks_match_seed"] and result["late_entries_in_arrival_order"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
