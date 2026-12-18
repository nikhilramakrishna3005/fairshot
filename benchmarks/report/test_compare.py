import copy
import csv
import json
import tempfile
import unittest
from pathlib import Path

import compare
from test_metrics import run_fixture

CLOCK = {"offset_ms": 1.0, "uncertainty_ms": 0.5}


def recorded_run(policy, seed="s1"):
    run = run_fixture()
    run["plan"]["description"] = "fixture"
    run["journeys"] = [{"ordinal": str(o), "started_ms": "1", "held_ms": "", "ended_ms": "9", "outcome": outcome, "timer_lag_ms": "3"}
                       for o, outcome in [(1, "booked"), (2, "no_hold"), (3, "no_hold"), (4, "held_without_paying"), (5, "booked")]]
    run["k6_summary"] = {"metrics": {"iterations": {"count": 5}}}
    run["draw"] = {"ranks_match_seed": True} if policy == "fairshot" else None
    run["plan_bytes"] = json.dumps(run["plan"]).encode()
    run["run"] |= {
        "policy": policy, "seed": seed, "commit": "c", "seed_config": "{}", "settings": "s", "k6_version": "v", "generator_version": 1,
        "host": "h", "condition": "original", "smoke": False, "k6_exit_code": 0, "draw_exit_code": 0, "k6_elapsed_s": 40.0, "k6_cpu_s": 4.0,
        "environment": {"images": {"backend": {"id": "sha256:1"}}, "docker": {"vm_cpus": 8}, "postgres": {"server_version": "16"},
                        "java": "21", "database_clock": CLOCK},
    }
    return run


def pairs(count=2):
    return [(f"run-{i}", {p: recorded_run(p, f"s{i}") for p in compare.POLICIES}) for i in range(1, count + 1)]


class CompareTest(unittest.TestCase):

    def test_runs_with_different_demand_or_environment_are_refused(self):
        def change(path, value):
            def apply(run):
                target = run
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = value
            return apply
        for path, value, message in [
            (("plan_bytes",), b"other", "different workload plans"),
            (("run", "seed_config"), "{1}", "seed_config differs"),
            (("run", "condition"), "extended", "condition differs"),
            (("run", "settings"), "tuned", "settings differs"),
            (("run", "environment", "images", "backend", "id"), "sha256:2", "images differ"),
            (("run", "policy"), "fcfs", "holds a fcfs run"),
        ]:
            with self.subTest(path):
                changed = pairs()
                change(path, value)(changed[1][1]["fairshot"])
                with self.assertRaisesRegex(SystemExit, message):
                    compare.build(changed)

    def test_failed_runs_stay_in_the_aggregates_and_are_labeled(self):
        data = pairs()
        data[1][1]["fairshot"]["run"]["invariant_exit_code"] = 1
        data[0][1]["fairshot"]["journeys"][1]["outcome"] = ""
        result = compare.build(data)
        failures = {(q["run"], q["policy"]): q["failures"] for q in result["quality"]}
        self.assertEqual(failures[("run-2", "fairshot")], ["invariant violation"])
        self.assertEqual(failures[("run-1", "fairshot")], ["only 4 of 5 participants finished"])
        self.assertEqual(failures[("run-1", "fcfs")], [])
        self.assertEqual(len(result["metrics"]["human_success"]["fairshot"]["values"]), 2)

    def test_generator_saturation_and_clock_offset_are_warnings(self):
        data = pairs(1)
        run = data[0][1]["fcfs"]
        for journey in run["journeys"]:
            journey["started_ms"] = "450"
        run["run"]["environment"] = copy.deepcopy(run["run"]["environment"]) | {"database_clock": {"offset_ms": -400, "uncertainty_ms": 1}}
        warnings = compare.build(data)["quality"][0]["warnings"]
        self.assertIn("load generator saturated", warnings[0])
        self.assertIn("database clock differs", warnings[1])

    def test_direction_of_each_metric(self):
        self.assertEqual(compare.favors("up", 0.2, 0.3), "fairshot")
        self.assertEqual(compare.favors("down", 0.2, 0.3), "fcfs")
        self.assertEqual(compare.favors("one", 2.0, 0.9), "fairshot")
        self.assertEqual(compare.favors("one", 1.1, 0.5), "fcfs")
        self.assertEqual(compare.favors("up", 0.2, 0.2), "equal")
        self.assertIsNone(compare.favors("up", None, 0.2))
        self.assertIsNone(compare.favors(None, 0.1, 0.2))

    def test_never_selling_half_of_the_seats_counts_against_a_policy(self):
        self.assertEqual(compare.favors("soonest", 4.1, None), "fcfs")
        self.assertEqual(compare.favors("soonest", None, 90.0), "fairshot")
        self.assertIsNone(compare.favors("soonest", None, None))

    def test_the_report_warns_when_the_policies_sold_different_numbers_of_seats(self):
        data = pairs(1)
        self.assertEqual(compare.caution(compare.build(data)), [])
        data[0][1]["fairshot"]["bookings"] = []
        result = compare.build(data)
        self.assertIn("Read with care", compare.caution(result)[0])
        self.assertEqual(result["metrics"]["bookings_peak"]["fairshot"]["values"], [0])
        self.assertEqual(result["metrics"]["bookings_peak"]["favors"], "fcfs")

    def test_a_policy_is_called_better_only_if_every_run_agrees(self):
        self.assertEqual(compare.compare_metric("up", [1, 1], [2, 3])["favors"], "fairshot")
        self.assertEqual(compare.compare_metric("up", [1, 1], [2, 0])["favors"], "mixed")
        self.assertEqual(compare.compare_metric("up", [1, 1], [2, None])["favors"], "mixed")
        self.assertEqual(compare.compare_metric("up", [1, 4], [2, 8])["paired_difference"]["values"], [1, 4])

    def test_every_metric_has_a_definition_and_reaches_the_report_and_the_csv(self):
        data = compare.build(pairs())
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            compare.write_report(data, out / "comparison.md")
            compare.write_csv(data, out / "comparison.csv")
            compare.draw_charts(data, out)
            report = (out / "comparison.md").read_text()
            with open(out / "comparison.csv", newline="") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual({p.stem for p in out.glob("*.png")}, {name for name, _ in compare.CHARTS})
        for key, label, definition, *_ in compare.METRICS:
            self.assertTrue(definition)
            self.assertIn(f"| {label}", report)
            self.assertEqual(sum(r["metric"] == key for r in rows), 4, key)
        self.assertNotIn("Smoke run", report)

    def test_smoke_output_says_it_is_not_a_measurement(self):
        data = pairs(1)
        for run in data[0][1].values():
            run["run"]["smoke"] = True
        with tempfile.TemporaryDirectory() as temp:
            compare.write_report(compare.build(data), Path(temp) / "r.md")
            self.assertIn("not a measurement", (Path(temp) / "r.md").read_text())


if __name__ == "__main__":
    unittest.main()
