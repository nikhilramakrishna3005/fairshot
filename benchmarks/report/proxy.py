#!/usr/bin/env python3
"""Summarizes what the benchmark proxy logged during a run, read from stdin, as JSON.

Usage: docker compose logs --no-log-prefix frontend | proxy.py --opened-before N --opened-after N

Separates two things that both look like a server error to a client:
- connection failures: the proxy could not use a connection to the backend. The backend never answered, so
  the run says nothing about the policy (validate.py makes it invalid).
- backend timeouts: the backend took the request and was too slow. That is a result.
Errors the backend answers itself are not in the proxy's error log; they are in responses.csv.
"""

import argparse
import json
import re
import sys
from collections import Counter

# nginx: "2026/12/18 23:00:00 [error] 31#31: *5 connect() failed (99: Address not available) while ..."
LOGGED = re.compile(r"\[(error|crit|alert|emerg)\] \d+#\d+: (?:\*\d+ )?(.*)")
REQUEST = re.compile(r'"(?:GET|POST|PUT|DELETE|PATCH) /api/\S* HTTP/')


def reason(message):
    """The message without request details, so that equal failures are counted together."""
    return re.sub(r" to [0-9a-f.:\[\]]+", "", message.split(", client:")[0])


def summarize(lines, opened_before, opened_after):
    failures, timeouts, requests, example = Counter(), 0, 0, None
    for line in lines:
        logged = LOGGED.search(line)
        if logged:
            message = logged.group(2)
            if "upstream timed out" in message and "while connecting" not in message:
                timeouts += 1
            else:
                # Anything unknown counts as a failure: a run is trusted only if its proxy log is clean.
                failures[reason(message)] += 1
                example = example or line.strip()
        elif REQUEST.search(line):
            requests += 1
    return {"requests": requests, "connections_opened": opened_after - opened_before,
            "connection_failures": sum(failures.values()), "failure_reasons": dict(failures),
            "backend_timeouts": timeouts, "example": example}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--opened-before", type=int, required=True)
    parser.add_argument("--opened-after", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(summarize(sys.stdin, args.opened_before, args.opened_after), indent=1))


if __name__ == "__main__":
    main()
