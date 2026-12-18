#!/usr/bin/env python3
"""Reduces k6's raw JSON output (--out json) to the small files the report needs.

Writes into the run directory:
  requests.csv.gz  one row per HTTP request: time_ms, endpoint, role, status, duration_ms
  responses.csv    request counts per endpoint, role, HTTP status and error code
  outcomes.csv     client-reported session outcomes per role
  journeys.csv     one row per participant: when its client started, held a seat and ended (ms after
                   t0), its outcome (empty if it was cut off) and k6's worst wake-up delay
  drop.json        the drop start t0 (epoch ms) chosen by the k6 setup()
"""

import argparse
import csv
import gzip
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


def epoch_ms(timestamp):
    """k6 writes RFC 3339 with nanoseconds; Python parses at most microseconds."""
    date_part, _, rest = timestamp.partition(".")
    if rest:
        fraction = "".join(ch for ch in rest if ch.isdigit())
        suffix = rest[len(fraction):]
        timestamp = f"{date_part}.{fraction[:6].ljust(6, '0')}{suffix}"
    parsed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    return parsed.astimezone(timezone.utc).timestamp() * 1000


def reduce(raw_path, out_dir):
    out_dir = Path(out_dir)
    responses = Counter()
    outcomes = Counter()
    journeys = {}
    t0 = None
    requests = 0
    opener = gzip.open if str(raw_path).endswith(".gz") else open
    with opener(raw_path, "rt") as raw, gzip.open(out_dir / "requests.csv.gz", "wt", newline="") as gz:
        writer = csv.writer(gz)
        writer.writerow(["time_ms", "endpoint", "role", "status", "duration_ms"])
        for line in raw:
            record = json.loads(line)
            if record.get("type") != "Point":
                continue
            metric = record["metric"]
            data = record["data"]
            tags = data.get("tags") or {}
            if metric == "http_req_duration":
                writer.writerow([f"{epoch_ms(data['time']):.3f}", tags.get("endpoint", ""), tags.get("role", ""),
                                 tags.get("status", ""), f"{data['value']:.3f}"])
                requests += 1
            elif metric == "fs_responses":
                responses[(tags.get("endpoint", ""), tags.get("role", ""), tags.get("status", ""),
                           tags.get("code", ""))] += int(data["value"])
            elif metric == "fs_outcomes":
                outcomes[(tags.get("role", ""), tags.get("outcome", ""))] += int(data["value"])
                if "ordinal" in tags:
                    journeys.setdefault(int(tags["ordinal"]), {})["outcome"] = tags["outcome"]
            elif metric == "fs_journey_ms":
                journeys.setdefault(int(tags["ordinal"]), {})[f"{tags['step']}_ms"] = data["value"]
            elif metric == "fs_timer_lag_ms":
                journeys.setdefault(int(tags["ordinal"]), {})["timer_lag_ms"] = data["value"]
            elif metric == "fs_drop_t0_ms":
                t0 = data["value"]

    with open(out_dir / "responses.csv", "w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["endpoint", "role", "status", "code", "count"])
        for key in sorted(responses):
            writer.writerow([*key, responses[key]])
    with open(out_dir / "outcomes.csv", "w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["role", "outcome", "count"])
        for key in sorted(outcomes):
            writer.writerow([*key, outcomes[key]])
    with open(out_dir / "journeys.csv", "w", newline="") as handle:
        writer = csv.DictWriter(handle, ["ordinal", "started_ms", "held_ms", "ended_ms", "outcome", "timer_lag_ms"])
        writer.writeheader()
        for ordinal in sorted(journeys):
            writer.writerow({"ordinal": ordinal, **journeys[ordinal]})
    if t0 is None:
        raise SystemExit("k6 output has no fs_drop_t0_ms point; did setup() run?")
    with open(out_dir / "drop.json", "w") as handle:
        json.dump({"t0_ms": t0}, handle)
        handle.write("\n")
    return requests


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("raw")
    parser.add_argument("out_dir")
    args = parser.parse_args()
    count = reduce(args.raw, args.out_dir)
    print(f"reduced {count} requests")


if __name__ == "__main__":
    main()
