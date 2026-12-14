import unittest

import metrics


def participant(ordinal, role, latency):
    return {"ordinal": ordinal, "role": role, "latencyMs": latency}


def run_fixture():
    t0 = 1_000_000.0
    participants = [participant(1, "human", 20), participant(2, "human", 250), participant(3, "sniper", 0),
                    participant(4, "hoarder", 100), participant(5, "sniper", 0)]
    return {
        "plan": {"scenario": "opening-drop", "seed": "s1", "seatCount": 2, "participants": participants},
        "accounts": [{"ordinal": str(i), "user_id": str(100 + i)} for i in range(1, 6)],
        # Seat 1: hoarder (101+3=104) holds, expires; sniper 105 takes it over at t0+20 s and books.
        # Seat 2: human 101 books from the initial inventory.
        "holds": [
            {"hold_id": "h-hoard", "user_id": "104", "status": "EXPIRED", "created_ms": str(t0), "expires_ms": str(t0 + 15000)},
            {"hold_id": "h-human", "user_id": "101", "status": "CONVERTED", "created_ms": str(t0 + 1000), "expires_ms": str(t0 + 16000)},
            {"hold_id": "h-snipe", "user_id": "105", "status": "CONVERTED", "created_ms": str(t0 + 20000), "expires_ms": str(t0 + 35000)},
            {"hold_id": "h-rel", "user_id": "102", "status": "RELEASED", "created_ms": str(t0 + 2000), "expires_ms": str(t0 + 17000)},
        ],
        "seat_events": [
            {"id": "1", "seat_id": "1", "new_status": "HELD", "hold_id": "h-hoard", "recorded_ms": str(t0)},
            {"id": "2", "seat_id": "2", "new_status": "HELD", "hold_id": "h-human", "recorded_ms": str(t0 + 1000)},
            {"id": "3", "seat_id": "2", "new_status": "BOOKED", "hold_id": "", "recorded_ms": str(t0 + 5000)},
            {"id": "4", "seat_id": "1", "new_status": "HELD", "hold_id": "h-snipe", "recorded_ms": str(t0 + 20000)},
            {"id": "5", "seat_id": "1", "new_status": "BOOKED", "hold_id": "", "recorded_ms": str(t0 + 22000)},
            {"id": "6", "seat_id": "3", "new_status": "HELD", "hold_id": "h-rel", "recorded_ms": str(t0 + 2000)},
            {"id": "7", "seat_id": "3", "new_status": "AVAILABLE", "hold_id": "", "recorded_ms": str(t0 + 8000)},
        ],
        "bookings": [
            {"booking_id": "b1", "user_id": "101", "hold_id": "h-human", "seat_id": "2", "created_ms": str(t0 + 5000), "from_released": "f"},
            {"booking_id": "b2", "user_id": "105", "hold_id": "h-snipe", "seat_id": "1", "created_ms": str(t0 + 22000), "from_released": "t"},
        ],
        "payments": [{"status": "SUCCEEDED", "ledger_status": "CAPTURED"}, {"status": "SUCCEEDED", "ledger_status": "CAPTURED"}],
        "requests": [{"endpoint": "hold", "duration_ms": str(v)} for v in range(1, 101)],
        "responses": [{"endpoint": "hold", "status": "409", "code": "SEATS_UNAVAILABLE", "count": "3"},
                      {"endpoint": "hold", "status": "201", "code": "", "count": "2"}],
        "outcomes": [{"role": "human", "outcome": "booked", "count": "1"}],
        "t0_ms": t0,
        "run": {"unresolved_before_poll": 0, "unresolved_after_poll": 0, "invariant_exit_code": 0},
    }


class MetricsTest(unittest.TestCase):

    def setUp(self):
        self.result = metrics.compute(run_fixture())

    def test_success_rates_by_role_and_delay_bucket(self):
        self.assertEqual(self.result["by_role"]["human"], {"participants": 2, "booked": 1, "success_rate": 0.5})
        self.assertEqual(self.result["by_bucket"]["human:20"]["success_rate"], 1.0)
        self.assertEqual(self.result["by_bucket"]["human:250"]["success_rate"], 0.0)
        self.assertEqual(self.result["by_role"]["sniper"]["success_rate"], 0.5)
        self.assertEqual(self.result["genuine_success_rate"], 0.5)

    def test_bot_share_separates_initial_and_released_inventory(self):
        self.assertEqual(self.result["bookings_initial"], 1)
        self.assertEqual(self.result["bookings_released"], 1)
        self.assertEqual(self.result["bot_share_initial"], 0.0)
        self.assertEqual(self.result["bot_share_released"], 1.0)

    def test_bot_share_denominators_are_explicit(self):
        self.assertEqual(self.result["bot_share_all_bookings"], 0.5)

    def test_contender_share_excludes_the_setup_cohort_from_the_denominator(self):
        run = run_fixture()
        run["plan"]["participants"][1]["role"] = "filler"
        run["bookings"].append({"booking_id": "b3", "user_id": "102", "hold_id": "h-rel", "seat_id": "3",
                                "created_ms": str(run["t0_ms"] + 25000), "from_released": "t"})
        result = metrics.compute(run)
        self.assertAlmostEqual(result["bot_share_released"], 0.5)
        self.assertEqual(result["bot_share_released_contenders"], 1.0)

    def test_hoarded_seat_minutes_end_at_expiry_or_owner_change_whichever_is_first(self):
        # Expired hold: 0 to 15 s (taken over later, at 20 s). Released hold: 2 s to 8 s.
        self.assertAlmostEqual(self.result["hoarded_seat_minutes"], (15 + 6) / 60)
        self.assertAlmostEqual(self.result["hoarded_seat_minutes_by_role"]["hoarder"], 15 / 60)

    def test_latency_percentiles_and_error_mix(self):
        self.assertAlmostEqual(self.result["latency_ms"]["hold"]["p95"], 95.05)
        self.assertEqual(self.result["latency_ms"]["pay"]["count"], 0)
        self.assertEqual(self.result["error_mix"], {"hold 409 SEATS_UNAVAILABLE": 3})

    def test_every_seat_held_time_is_measured_from_t0(self):
        self.assertEqual(self.result["seats_first_held_all_by_s"], 2.0)


if __name__ == "__main__":
    unittest.main()
