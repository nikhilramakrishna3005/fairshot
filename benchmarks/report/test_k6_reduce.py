import csv
import json
import tempfile
import unittest
from pathlib import Path

from k6_reduce import reduce


def point(metric, value, **tags):
    return json.dumps({"type": "Point", "metric": metric, "data": {"time": "2026-12-18T10:00:00.123456789Z", "value": value, "tags": tags}})


class ReduceTest(unittest.TestCase):

    def test_journeys_have_one_row_per_participant_and_no_outcome_when_cut_off(self):
        lines = [point("fs_drop_t0_ms", 1000),
                 point("fs_journey_ms", 5, ordinal="2", step="started"), point("fs_journey_ms", 70, ordinal="2", step="held"),
                 point("fs_journey_ms", 90, ordinal="2", step="ended"), point("fs_timer_lag_ms", 4, ordinal="2"),
                 point("fs_outcomes", 1, ordinal="2", role="human", outcome="booked"),
                 point("fs_journey_ms", 6, ordinal="10", step="started"),
                 point("http_req_duration", 12.5, endpoint="join", role="human", status="201")]
        with tempfile.TemporaryDirectory() as temp:
            raw = Path(temp) / "raw.json"
            raw.write_text("\n".join(lines) + "\n")
            self.assertEqual(reduce(raw, temp), 1)
            with open(Path(temp) / "journeys.csv", newline="") as handle:
                rows = list(csv.DictReader(handle))
            with open(Path(temp) / "outcomes.csv", newline="") as handle:
                outcomes = list(csv.DictReader(handle))
        self.assertEqual(rows, [
            {"ordinal": "2", "started_ms": "5", "held_ms": "70", "ended_ms": "90", "outcome": "booked", "timer_lag_ms": "4"},
            {"ordinal": "10", "started_ms": "6", "held_ms": "", "ended_ms": "", "outcome": "", "timer_lag_ms": ""}])
        self.assertEqual(outcomes, [{"role": "human", "outcome": "booked", "count": "1"}])


if __name__ == "__main__":
    unittest.main()
