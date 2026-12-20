import json
import unittest

import headline_numbers as h

NUMBERS = h.RESULTS / "research-summary-1/headline-numbers.json"


def person(ordinal, role, latency=20, start=0):
    return {"ordinal": ordinal, "role": role, "latencyMs": latency, "startOffsetMs": start}


class RecomputeTest(unittest.TestCase):

    def setUp(self):
        self.plan = {"seatCount": 4, "participants": [person(1, "human", 20, 1000), person(2, "human", 250), person(3, "filler", 100),
                                                      person(4, "sniper", 0), person(5, "hoarder", 20), person(6, "human", 100)]}
        self.accounts = [{"user_id": f"u{i}", "ordinal": str(i)} for i in range(1, 8)]  # account 7 takes no part
        self.requests = [{"endpoint": "hold", "duration_ms": str(ms)} for ms in (10, 20, 30)] + [{"endpoint": "pay", "duration_ms": "5"}]

    def run_with(self, *winners):
        bookings = [{"user_id": user, "created_ms": str(at)} for user, at in winners]
        return h.recompute(self.plan, self.accounts, bookings, self.requests, 10_000, 2)

    def test_counts_bookings_by_role_and_delay(self):
        run = self.run_with(("u1", 13_000), ("u4", 11_000))
        self.assertEqual((run["sold"], run["humans"], run["snipers"], run["sniper_share"]), (0.5, 0.25, 1, 0.5))
        self.assertEqual(run["humans_by_delay"], {"20": 1, "100": 0, "250": 0})

    def test_waiting_starts_at_the_participants_own_start(self):
        run = self.run_with(("u1", 13_000), ("u4", 11_000))
        self.assertEqual((run["booking_p50_s"], run["last_booking_s"]), (1.5, 3))
        self.assertEqual((run["requests"], run["requests_per_s"], run["hold_p95_ms"]), (4, 2, 29))

    def test_a_run_without_bookings(self):
        run = self.run_with()
        self.assertEqual((run["sold"], run["sniper_share"], run["booking_p50_s"], run["last_booking_s"]), (0, None, None, None))

    def test_two_bookings_of_one_participant_are_refused(self):
        with self.assertRaises(SystemExit):
            self.run_with(("u1", 13_000), ("u1", 14_000))


class ChangeTest(unittest.TestCase):

    def test_percentage_points_and_relative_change_are_different_things(self):
        self.assertEqual(h.change([0.2] * 5, [0.3] * 5), ("+10.0 pp", "+50.0%"))
        self.assertEqual(h.change([0.4] * 5, [0.1] * 5), ("-30.0 pp", "-75.0%"))
        self.assertEqual(h.change([0.0] * 5, [0.1] * 5), ("+10.0 pp", "n/a"))

    def test_changes_are_paired(self):
        # The medians are equal, but FairShot is lower in four of five pairs.
        self.assertEqual(h.change([0.2, 0.3, 0.4, 0.5, 0.1], [0.1, 0.2, 0.3, 0.4, 0.5])[0], "-10.0 pp")


class DocumentTest(unittest.TestCase):

    def setUp(self):
        self.numbers = json.loads(NUMBERS.read_text())

    def test_the_recorded_numbers_equal_the_published_comparison(self):
        self.assertEqual(h.differences(self.numbers), [])
        self.numbers["extended"]["opening-drop"]["fairshot"][2]["humans"] += 0.001
        self.assertEqual(len(h.differences(self.numbers)), 1)

    def test_the_tables_of_the_summary_are_the_generated_ones(self):
        document = h.DOCUMENT.read_text()
        self.assertEqual(document, h.with_tables(document, self.numbers))


if __name__ == "__main__":
    unittest.main()
