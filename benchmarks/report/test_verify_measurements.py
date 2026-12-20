import unittest

import consolidate
import verify_measurements as v

HOLDS = [{"hold_id": "h1", "user_id": "u1", "status": "CONVERTED", "created_ms": "0", "expires_ms": "100"},
         {"hold_id": "h2", "user_id": "u2", "status": "ACTIVE", "created_ms": "50", "expires_ms": "150"}]
BOOKING = {"booking_id": "b1", "user_id": "u1", "hold_id": "h1", "seat_id": "1", "created_ms": "20"}


def event(id, old, new, hold="", entry=""):
    return {"id": str(id), "seat_id": "1", "old_status": old, "new_status": new, "hold_id": hold, "offer_entry_id": entry}


SOLD = [event(1, "AVAILABLE", "HELD", "h1"), event(2, "HELD", "BOOKED")]


class SeatHistoryTest(unittest.TestCase):

    def problems(self, events, bookings=(), holds=HOLDS, entries=(), protected=True):
        return " ".join(v.seat_history_problems(events, holds, bookings, entries, protected))

    def test_a_normal_sale_has_no_problems(self):
        self.assertEqual("", self.problems(SOLD, [BOOKING]))

    def test_a_seat_sold_twice_is_found(self):
        self.assertIn("seat 1 has 2 bookings", self.problems(SOLD, [BOOKING, BOOKING | {"booking_id": "b2", "hold_id": "h2"}]))

    def test_a_change_after_the_sale_is_found(self):
        self.assertIn("changed after it was booked", self.problems(SOLD + [event(3, "BOOKED", "AVAILABLE")]))

    def test_a_seat_taken_from_a_live_hold_is_found(self):
        self.assertIn("had not expired", self.problems([SOLD[0], event(2, "HELD", "HELD", "h2")], protected=False))

    def test_a_released_seat_taken_without_an_offer_is_found(self):
        self.assertIn("without an offer", self.problems([SOLD[0], event(2, "HELD", "RELEASED"), event(3, "RELEASED", "HELD", "h2")]))

    def test_an_offer_taken_by_someone_else_is_found(self):
        events = [SOLD[0], event(2, "HELD", "RELEASED"), event(3, "RELEASED", "OFFERED", entry="e3"), event(4, "OFFERED", "HELD", "h2")]
        self.assertIn("taken by someone else", self.problems(events, entries=[{"entry_id": "e3", "user_id": "u3"}]))
        self.assertEqual("", self.problems(events, entries=[{"entry_id": "e3", "user_id": "u2"}]))

    def test_a_booking_from_an_expired_hold_is_found(self):
        self.assertIn("had expired", self.problems(SOLD, [BOOKING | {"created_ms": "101"}]))


class RecountTest(unittest.TestCase):

    def test_results_are_counted_from_the_bookings(self):
        plan = {"seatCount": 2, "participants": [{"ordinal": i, "role": r} for i, r in enumerate(["human", "human", "filler", "sniper"])]}
        accounts = [{"user_id": f"u{i}", "ordinal": str(i)} for i in range(4)]
        counted = v.recount(plan, accounts, [{"user_id": "u0"}, {"user_id": "u3"}])
        self.assertEqual({"utilization": 1.0, "human_success": 0.5, "human_class_success": 1 / 3, "sniper_success": 1.0, "bot_share_all": 0.5}, counted)

    def test_consolidation_refuses_unverified_runs_and_different_values(self):
        keys = consolidate.CHECKED
        data = {"seeds": ["s1"], "metrics": {k: {p: {"values": [0.5]} for p in ("fcfs", "fairshot")} for k in keys}}
        verified = [{"condition": "original", "scenario": "x", "policy": p, "seed": "s1", "problems": {}, "recounted": dict.fromkeys(keys, 0.5)}
                    for p in ("fcfs", "fairshot")]
        consolidate.check_recount(data, verified, "original", "x")
        for broken in (verified[:1], [verified[0], verified[1] | {"problems": {"seat_history": "x"}}],
                       [verified[0], verified[1] | {"recounted": dict.fromkeys(keys, 0.4)}]):
            with self.assertRaises(SystemExit):
                consolidate.check_recount(data, broken, "original", "x")


if __name__ == "__main__":
    unittest.main()
