import unittest

import metrics


def participant(ordinal, role, latency):
    return {"ordinal": ordinal, "role": role, "latencyMs": latency, "startOffsetMs": 0, "sessionMs": 30000}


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
        "journeys": [], "queue_entries": [], "db_activity": [], "k6_summary": {}, "draw": None, "proxy": None,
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

    def test_inventory_and_reallocation(self):
        self.assertEqual(self.result["inventory_utilization"], 1.0)
        self.assertEqual(self.result["released_seats"], 2)
        # Seat 1: free at 15 s, held again at 20 s. Seat 3: never claimed again.
        self.assertEqual(self.result["released_seats_claimed_again"], 1)
        self.assertAlmostEqual(self.result["released_seat_idle_s"]["p50"], 5.0)

    def test_fastest_to_slowest_ratio_is_undefined_when_the_slowest_group_got_nothing(self):
        self.assertIsNone(self.result["fastest_to_slowest_human_ratio"])
        run = run_fixture()
        run["plan"]["participants"] += [participant(6, "human", 250), participant(7, "human", 20)]
        run["accounts"] += [{"ordinal": "6", "user_id": "106"}, {"ordinal": "7", "user_id": "107"}]
        run["bookings"].append({"booking_id": "b3", "user_id": "106", "hold_id": "h", "seat_id": "9",
                                "created_ms": str(run["t0_ms"] + 9000), "from_released": "f"})
        self.assertEqual(metrics.compute(run)["fastest_to_slowest_human_ratio"], 1.0)

    def test_every_participant_is_in_exactly_one_journey_group(self):
        run = run_fixture()
        run["journeys"] = [{"ordinal": str(o), "started_ms": "2", "held_ms": "", "ended_ms": "9", "outcome": outcome, "timer_lag_ms": "3"}
                           for o, outcome in [(1, "booked"), (2, "no_hold"), (3, ""), (4, "held_without_paying"), (5, "booked")]]
        result = metrics.compute(run)
        groups = result["journeys_by_role"]
        self.assertEqual((groups["human"]["booked"], groups["human"]["gave_up"]), (1, 1))
        self.assertEqual((groups["sniper"]["booked"], groups["sniper"]["incomplete"]), (1, 1))
        self.assertEqual(groups["hoarder"]["held_without_paying"], 1)
        self.assertEqual(sum(sum(g.values()) for g in groups.values()), 5)
        self.assertEqual(result["journey_disagreements"], 0)
        self.assertEqual(result["generator"]["worst_timer_lag_ms"]["max"], 3)

    def test_journey_outcomes_separate_lost_turns_refusals_and_payment_failures(self):
        cases = {"turn_forfeited": "lost_turn", "hold_error_ADMISSION_INVALID": "refused", "declined": "payment_failed",
                 "payment_voided": "payment_failed", "payment_unresolved": "incomplete", "no_hold": "gave_up",
                 "booked": "incomplete", "": "incomplete"}
        for outcome, group in cases.items():
            self.assertEqual(metrics.journey_group(outcome, False), group, outcome)
        self.assertEqual(metrics.journey_group("no_hold", True), "booked")

    def test_waiting_times_come_from_queue_entries_and_count_only_entries_that_got_a_turn(self):
        run = run_fixture()
        entry = {"status": "CONSUMED", "joined_ms": "1000", "admitted_ms": "", "offered_ms": ""}
        run["queue_entries"] = [{**entry, "user_id": "101", "admitted_ms": "4000"},
                                {**entry, "user_id": "105", "admitted_ms": "9000", "offered_ms": "3000"},
                                {**entry, "user_id": "102", "status": "WAITING"},
                                {**entry, "user_id": "104", "status": "FORFEITED", "offered_ms": "5000"}]
        result = metrics.compute(run)
        self.assertEqual((result["seconds_to_turn"]["count"], result["seconds_to_turn"]["p50"]), (3, 3.0))
        self.assertEqual((result["seconds_to_admission"]["count"], result["seconds_to_admission"]["p50"]), (2, 5.5))
        self.assertEqual(result["turns_forfeited"], 1)

    def test_peak_rate_uses_the_busiest_window(self):
        self.assertEqual(metrics.peak_per_second([0, 100, 200, 10_050, 40_000]), 0.3)
        self.assertEqual(metrics.peak_per_second([]), 0)

    def test_contenders_who_booked_seats_the_setup_cohort_left_over_are_reported(self):
        self.assertIsNone(self.result["leftover_initial_bookings_by_contenders"])
        run = run_fixture()
        run["plan"]["scenario"] = "released-inventory"
        result = metrics.compute(run)
        self.assertEqual(result["leftover_initial_bookings_by_contenders"], 1)
        self.assertEqual(result["bookings_released"], 1)

    def test_released_claims_are_judged_against_those_competing_at_that_moment(self):
        run = run_fixture()
        run["journeys"] = [{"ordinal": str(o), "started_ms": "0", "ended_ms": ended, "held_ms": "", "outcome": "no_hold", "timer_lag_ms": "0"}
                           for o, ended in [(1, "30000"), (2, "30000"), (3, "10000"), (4, "30000"), (5, "30000")]]
        # At 20 s: 1, 2 and 4 already had a hold and 3 had left, so only sniper 5 was competing.
        only = metrics.compute(run)["released_only"]
        self.assertEqual((only["claims"], only["bot_share_of_claims"], only["bot_share_of_competitors"]), (1, 1.0, 1.0))
        run["journeys"][2]["ended_ms"] = "30000"
        run["plan"]["participants"][2]["role"] = "human"
        self.assertEqual(metrics.compute(run)["released_only"]["bot_share_of_competitors"], 0.5)

    def test_no_released_claims_is_undefined_not_zero(self):
        run = run_fixture()
        run["journeys"] = [{"ordinal": "1", "started_ms": "0", "ended_ms": "9", "held_ms": "", "outcome": "booked", "timer_lag_ms": "0"}]
        run["seat_events"] = [e for e in run["seat_events"] if e["hold_id"] != "h-snipe"]
        only = metrics.compute(run)["released_only"]
        self.assertEqual(only["claims"], 0)
        self.assertIsNone(only["bot_share_of_claims"])

    def test_a_wrong_initial_or_released_label_is_detected(self):
        run = run_fixture()
        self.assertEqual(metrics.compute(run)["attribution_errors"], 0)
        run["bookings"][1]["from_released"] = "f"
        self.assertEqual(metrics.compute(run)["attribution_errors"], 1)


if __name__ == "__main__":
    unittest.main()
