import csv
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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
        "host": "h", "condition": "original", "smoke": False, "purpose": "measurement", "harness_tree": "t", "k6_exit_code": 0, "draw_exit_code": 0, "k6_elapsed_s": 40.0, "k6_cpu_s": 4.0,
        "environment": {"images": {"backend": {"id": "sha256:1"}}, "docker": {"vm_cpus": 8}, "postgres": {"server_version": "16"},
                        "java": "21", "database_clock": CLOCK},
    }
    run["validity"] = {"valid": True, "complete": True, "checks": []}
    return run


def pairs(count=5):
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

    def test_an_invalid_run_stays_in_the_tables_and_blocks_every_conclusion(self):
        data = pairs()
        data[1][1]["fairshot"]["validity"] = {"valid": False, "complete": True, "checks": [
            {"check": "generator_on_time", "passed": False, "found": "late start p95 900 ms", "required": "100 ms"}]}
        result = compare.build(data)
        self.assertEqual(len(result["metrics"]["utilization"]["fairshot"]["values"]), 5)
        self.assertTrue(all(x["direction"] is None for x in result["metrics"].values()))
        self.assertIn("run-2 FairShot is invalid (generator_on_time", result["conclusions"]["reasons"][0])
        report = self.report(result)
        self.assertIn("## No conclusions", report)
        self.assertNotIn("In favor of", report)
        self.assertIn("**NO**", report)

    def test_only_a_complete_set_of_measurements_supports_conclusions(self):
        self.assertTrue(compare.build(pairs())["conclusions"]["allowed"])
        self.assertIn("2 of 5 planned pairs", compare.build(pairs(2))["conclusions"]["reasons"][0])
        self.assertEqual(compare.build(pairs(), ["run-6 FCFS was not run"])["conclusions"]["reasons"], ["run-6 FCFS was not run"])
        for purpose in ("pilot", "smoke"):
            data = pairs()
            for _, runs in data:
                for run in runs.values():
                    run["run"]["purpose"] = purpose
            result = compare.build(data)
            self.assertFalse(result["conclusions"]["allowed"])
            self.assertIn("not a measurement", self.report(result))

    def test_runs_without_a_partner_are_named(self):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp) / "fcfs-opening-drop/run-1").mkdir(parents=True)
            found, incomplete = compare.load_pairs(Path(temp), "opening-drop", "run")
        self.assertEqual(found, [])
        self.assertIn("run-1 FCFS is incomplete", incomplete[0])
        self.assertIn("run-1 FairShot was not run", incomplete[1])

    def test_released_inventory_has_no_direction_where_the_cohorts_start_differently(self):
        data = pairs()
        for _, runs in data:
            for run in runs.values():
                run["plan"]["scenario"] = "released-inventory"
                run["plan_bytes"] = b"same"
        metrics = compare.build(data)["metrics"]
        for key in ("human_success", "fast_slow_ratio", "bot_share_initial"):
            self.assertIn("setup cohort", metrics[key]["no_direction_because"])
        self.assertIsNotNone(metrics["utilization"]["direction"])

    def test_released_seats_never_get_a_direction_and_are_kept_apart_from_initial_ones(self):
        result = compare.build(pairs())
        released = [x for x in result["metrics"].values() if x["group"] == "released"]
        self.assertTrue(released)
        self.assertTrue(all(x["direction"] is None and x["no_direction_because"] for x in released))
        report = self.report(result)
        self.assertLess(report.index("## End-to-end allocation"), report.index("## Initial inventory only"))
        self.assertLess(report.index("## Initial inventory only"), report.index("## Released inventory only"))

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

    def test_seat_shares_have_no_direction_when_the_policies_sold_different_numbers_of_seats(self):
        data = pairs()
        self.assertEqual(compare.build(data)["metrics"]["bot_share_all"]["direction"], "equal")
        for _, runs in data:
            runs["fairshot"]["bookings"] = []
        result = compare.build(data)["metrics"]
        self.assertIn("different shares of the seats", result["bot_share_all"]["no_direction_because"])
        self.assertEqual(result["bookings_peak"]["fairshot"]["values"], [0] * 5)
        self.assertEqual(result["bookings_peak"]["direction"], "fcfs")

    def test_few_lock_waits_are_no_advantage_for_a_policy_that_sold_almost_nothing(self):
        data = pairs()
        for _, runs in data:
            runs["fcfs"]["db_activity"] = [[i * 500.0, 4, 2, 50] for i in range(10)]
            runs["fairshot"]["db_activity"] = [[i * 500.0, 1, 0, 0] for i in range(10)]
        same_work = compare.build(data)["metrics"]
        for _, runs in data:
            runs["fairshot"]["bookings"], runs["fairshot"]["holds"] = [], []
        little_work = compare.build(data)["metrics"]
        for key in ("lock_waiters", "lock_per_hold", "lock_share", "lock_longest"):
            self.assertEqual(same_work[key]["direction"], "fairshot", key)
            self.assertIsNone(little_work[key]["direction"], key)
            self.assertIn("different shares of the seats", little_work[key]["no_direction_because"])
        # 2 connections waiting for 40 s, 4 holds.
        self.assertEqual(same_work["lock_per_hold"]["fcfs"]["values"], [20000] * 5)
        self.assertEqual(little_work["lock_per_hold"]["fairshot"]["values"], [None] * 5)

    def compared(self, fcfs, fairshot):
        results = {p: [{"value": value, "inventory_utilization": 1.0} for value in values] for p, values in (("fcfs", fcfs), ("fairshot", fairshot))}
        metric = compare.Metric("end_to_end", "k", "K", "d", "%", "up", compare.get("value"), lambda r: 10)
        return compare.compare_metric(metric, "opening-drop", results, {"allowed": True})

    def test_a_direction_needs_every_pair_to_agree(self):
        self.assertEqual(self.compared([1, 1], [2, 3])["direction"], "fairshot")
        self.assertEqual(self.compared([1, 1], [2, 0])["direction"], "varies")
        self.assertEqual(self.compared([1, 1], [2, None])["direction"], "varies")

    def test_statistics_and_paired_differences(self):
        result = self.compared([1, 2, 6], [2, 4, 3])
        self.assertEqual({k: result["fcfs"][k] for k in ("mean", "median", "min", "max", "defined", "runs")},
                         {"mean": 3, "median": 2, "min": 1, "max": 6, "defined": 3, "runs": 3})
        self.assertAlmostEqual(result["fcfs"]["sample_sd"], 7 ** 0.5)  # n - 1, not n
        self.assertEqual(result["paired_difference"]["values"], [1, 2, -3])
        self.assertEqual(result["paired_difference"]["mean"], 0)

    def test_undefined_values_are_kept_and_counted_not_replaced(self):
        result = self.compared([None, 2], [1, 4])
        self.assertEqual(result["fcfs"]["values"], [None, 2])
        self.assertEqual((result["fcfs"]["mean"], result["fcfs"]["defined"], result["fcfs"]["runs"]), (2, 1, 2))
        self.assertIsNone(result["fcfs"]["sample_sd"])
        self.assertEqual(result["paired_difference"]["values"], [None, 2])
        self.assertIsNone(compare.summary([None, None])["mean"])

    def report(self, data):
        with tempfile.TemporaryDirectory() as temp:
            compare.write_report(data, Path(temp) / "r.md")
            return (Path(temp) / "r.md").read_text()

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
        for metric in compare.METRICS:
            self.assertIn(f"| {metric.label}", report)
            self.assertIn(f"- **{metric.label}:** {metric.definition}.", report)
            self.assertEqual(sum(r["metric"] == metric.key for r in rows), 10, metric.key)
        self.assertEqual({r["denominator"] for r in rows if r["metric"] == "human_success"}, {"2"})
        self.assertNotIn("Smoke run", report)
        self.assertIn("not a test of statistical significance", report)

    def test_an_existing_report_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp) / "comparison-opening-drop").mkdir()
            with mock.patch.object(compare, "load_pairs", return_value=(pairs(), [])), \
                    mock.patch.object(sys, "argv", ["compare.py", temp]), self.assertRaisesRegex(SystemExit, "never overwritten"):
                compare.main()


if __name__ == "__main__":
    unittest.main()
