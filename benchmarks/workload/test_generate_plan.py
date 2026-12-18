import json
import unittest
from collections import Counter

from generate_plan import EXTENSION_MS, ROLE_BEHAVIOR, SCENARIOS, build_plan


def accounts(humans=16, snipers=2, hoarders=2):
    rows = []
    classes = ["HUMAN"] * humans + ["SNIPER_BOT"] * snipers + ["HOARDER"] * hoarders
    for ordinal, workload_class in enumerate(classes, 1):
        latency = 0 if workload_class == "SNIPER_BOT" else [20, 100, 250][ordinal % 3]
        rows.append({"ordinal": ordinal, "username": f"bench.u{ordinal:04d}", "workload_class": workload_class,
                     "latency_ms": latency})
    return rows


class GeneratePlanTest(unittest.TestCase):

    def test_same_seed_gives_an_identical_plan_and_another_seed_does_not(self):
        first = json.dumps(build_plan("opening-drop", "s1", accounts(), 10), sort_keys=True)
        again = json.dumps(build_plan("opening-drop", "s1", accounts(), 10), sort_keys=True)
        other = json.dumps(build_plan("opening-drop", "s2", accounts(), 10), sort_keys=True)
        self.assertEqual(first, again)
        self.assertNotEqual(first, other)

    def test_every_account_takes_part_once_and_wants_one_seat(self):
        plan = build_plan("opening-drop", "s1", accounts(), 10)
        self.assertEqual(sorted(p["ordinal"] for p in plan["participants"]), list(range(1, 21)))
        self.assertEqual(plan["seatsPerHold"], 1)

    def test_opening_drop_roles_follow_workload_classes_and_start_windows(self):
        plan = build_plan("opening-drop", "s1", accounts(), 10)
        roles = Counter(p["role"] for p in plan["participants"])
        self.assertEqual(roles, {"human": 16, "sniper": 2, "hoarder": 2})
        for p in plan["participants"]:
            low, high = SCENARIOS["opening-drop"][p["role"]]["startMs"]
            self.assertTrue(low <= p["startOffsetMs"] <= high)
            if p["role"] == "hoarder":
                self.assertEqual(p["payments"], [])
            if p["role"] == "sniper":
                self.assertEqual((p["startOffsetMs"], p["payments"], p["latencyMs"]), (0, ["SUCCESS"], 0))

    def test_released_inventory_fillers_and_hoarders_exactly_exhaust_the_seats(self):
        plan = build_plan("released-inventory", "s1", accounts(), 10)
        roles = Counter(p["role"] for p in plan["participants"])
        self.assertEqual(roles["filler"] + roles["hoarder"], 10)
        self.assertEqual(roles, {"filler": 8, "hoarder": 2, "human": 8, "sniper": 2})
        contenders = [p for p in plan["participants"] if p["role"] in ("human", "sniper")]
        self.assertTrue(all(p["startOffsetMs"] >= 5000 for p in contenders))

    def test_released_inventory_refuses_a_population_that_cannot_fill_the_seats(self):
        with self.assertRaises(ValueError):
            build_plan("released-inventory", "s1", accounts(humans=3), 10)

    def test_human_payments_are_one_of_the_planned_sequences(self):
        plan = build_plan("opening-drop", "s1", accounts(humans=300), 10)
        sequences = Counter(tuple(p["payments"]) for p in plan["participants"] if p["role"] == "human")
        self.assertLessEqual(set(sequences), {("SUCCESS",), ("DECLINE", "SUCCESS"), ("TIMEOUT",)})
        self.assertGreater(sequences[("SUCCESS",)], 200)

    def test_smoke_sample_keeps_every_class(self):
        plan = build_plan("opening-drop", "s1", accounts(humans=160, snipers=20, hoarders=20), 10, max_accounts=20)
        self.assertEqual(Counter(p["workloadClass"] for p in plan["participants"]),
                         {"HUMAN": 16, "SNIPER_BOT": 2, "HOARDER": 2})

    def test_extended_condition_changes_only_every_patience_limit_by_the_same_constant(self):
        for scenario in SCENARIOS:
            with self.subTest(scenario):
                original = build_plan(scenario, "s1", accounts(), 10)
                extended = build_plan(scenario, "s1", accounts(), 10, condition="extended")
                self.assertNotIn("condition", original)
                self.assertEqual((extended.pop("condition"), extended.pop("extensionMs")), ("extended", EXTENSION_MS))
                for before, after in zip(original["participants"], extended["participants"], strict=True):
                    self.assertEqual(after["sessionMs"] - before["sessionMs"], EXTENSION_MS)
                    after["sessionMs"] = before["sessionMs"]
                self.assertEqual(original, extended)

    def test_extension_covers_the_documented_worst_case_service_time(self):
        # docs/comparison-experiment.md §2.2, from approved settings and plan parameters only.
        window, allocator, cap, seats, hold_ttl, requests = 60_000, 1_000, 10, 500, 15_000, 3
        human = ROLE_BEHAVIOR["human"]
        turn = allocator + human["refreshMs"][1] + human["thinkMs"][1] + requests * 250
        initial = window + allocator + seats // cap * turn
        self.assertEqual((turn, initial), (9_250, 523_500))
        shortest_patience = min(role["startMs"][0] + role["sessionMs"] for s in SCENARIOS.values()
                                for role in s.values() if isinstance(role, dict)) + EXTENSION_MS
        self.assertGreaterEqual(shortest_patience, initial + hold_ttl + turn)

    def test_unknown_condition_is_refused(self):
        with self.assertRaises(ValueError):
            build_plan("opening-drop", "s1", accounts(), 10, condition="favourable")


if __name__ == "__main__":
    unittest.main()
