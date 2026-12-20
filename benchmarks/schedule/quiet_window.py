#!/usr/bin/env python3
"""Waits, before a run starts, until the run can finish without meeting the Mac's Contacts synchronization.

Usage: quiet_window.py wait --run-minutes 13      prints one JSON line: what was seen and when the run may start

Two full-size runs were invalidated by a pause of the whole host during this job. It runs about once an
hour, but not at fixed minutes (docs/comparison-experiment.md section 11), so the rule follows the last
synchronization in the system log instead of the clock:

- a run starts only if it ends MARGIN before the earliest time at which the next one is expected;
- otherwise it waits until the next one has been seen and MARGIN has passed.

The rule does not know the policy, and it only delays starts: a run in progress is never interrupted.
It reads the log and changes nothing on the host. On other systems it does nothing.
"""

import argparse
import json
import platform
import subprocess
import sys
import time
from datetime import datetime, timedelta

# Shortest and longest time between two synchronizations from 2026-12-18 11:29 to 2026-12-19 20:33.
EARLIEST = timedelta(minutes=51)
LATEST = timedelta(minutes=72)
MARGIN = timedelta(minutes=2)
POLL_SECONDS = 20
PROCESS = "AddressBookSourceSync"


def bursts(times, gap=timedelta(seconds=60)):
    """Groups log times into synchronizations: (first, last) entry of each."""
    found = []
    for moment in sorted(times):
        if found and moment - found[-1][1] <= gap:
            found[-1][1] = moment
        else:
            found.append([moment, moment])
    return [tuple(burst) for burst in found]


def decide(now, last, run):
    """(may start, reason) for a run of length "run" when "last" is the last synchronization or None."""
    if last is None or now > last[0] + LATEST + MARGIN:
        # Nothing to time against. Waiting longer would not make the next one more predictable.
        return True, "no synchronization seen for longer than the longest known interval"
    if now < last[1] + MARGIN:
        return False, "a synchronization has just run"
    if now + run <= last[0] + EARLIEST - MARGIN:
        return True, "the run ends before the next synchronization is expected"
    return False, "the next synchronization is expected before the run would end"


def read_log(minutes):
    result = subprocess.run(["/usr/bin/log", "show", "--last", f"{minutes}m", "--style", "compact", "--predicate", f'process == "{PROCESS}"'],
                            capture_output=True, text=True, timeout=300)
    if result.returncode:
        raise RuntimeError(f"cannot read the system log: {result.stderr.strip()[:200]}")
    times = []
    for line in result.stdout.splitlines():
        try:
            times.append(datetime.strptime(line[:19], "%Y-%m-%d %H:%M:%S"))
        except ValueError:
            continue  # the header and continuation lines
    return times


def wait(run, read=read_log, now=datetime.now, sleep=time.sleep):
    asked, waited_for = now(), None
    while True:
        seen = bursts(read(int((LATEST + MARGIN).total_seconds() // 60) + 1))
        last = seen[-1] if seen else None
        ready, reason = decide(now(), last, run)
        if ready:
            return {"asked": asked.isoformat(timespec="seconds"), "start": now().isoformat(timespec="seconds"),
                    "last_sync": last[0].isoformat() if last else None, "waited_for": waited_for, "reason": reason}
        if waited_for != reason:
            waited_for = reason
            print(f"[quiet] waiting since {now():%H:%M:%S}: {reason}", file=sys.stderr, flush=True)
        sleep(POLL_SECONDS)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=["wait"])
    parser.add_argument("--run-minutes", type=float, required=True)
    args = parser.parse_args()
    if platform.system() != "Darwin":
        print(json.dumps({"reason": "not a Mac"}))
        return
    print(json.dumps(wait(timedelta(minutes=args.run_minutes))))


if __name__ == "__main__":
    main()
