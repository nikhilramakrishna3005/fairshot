import copy
import gzip
import json
import tempfile
import unittest
import unittest.mock
from pathlib import Path

import metrics
import validate
from test_compare import recorded_run

CLOCK = {"offset_ms": 1.0, "uncertainty_ms": 0.5}


def valid_run(policy="fcfs"):
    """The comparison fixture, completed to a full run as far as validation looks at it."""
    run = recorded_run(policy)
    for journey in run["journeys"]:
        journey["ended_ms"] = "39000"
    run["plan"]["seatCount"] = 2
    run["proxy"] = {"requests": 100, "connections_opened": 3, "connection_failures": 0, "failure_reasons": {}, "backend_timeouts": 0}
    run["db_activity"] = [[i * 500.0, 1, 0, 0] for i in range(80)]
    run["run"] |= {"host": "8 vCPU", "purpose": "smoke", "smoke": True, "database_clock_after": CLOCK}
    if policy == "fairshot":
        run["queue_entries"] = [{"rank": str(i), "user_id": str(100 + i), "joined_ms": "0", "admitted_ms": "", "offered_ms": "",
                                 "status": "WAITING", "band": "OPENING"} for i in range(1, 6)]
        run["draw"] = {"ranks_match_seed": True, "late_entries_in_arrival_order": True, "opening_entries": 5, "late_entries": 0}
        run["responses"].append({"endpoint": "join", "status": "201", "code": "", "count": "5"})
    return run


def failed(run):
    return [c["check"] for c in validate.checks(run, metrics.compute(run)) if not c["passed"]]


class ChecksTest(unittest.TestCase):

    def test_a_sound_run_of_either_policy_passes(self):
        self.assertEqual(failed(valid_run()), [])
        self.assertEqual(failed(valid_run("fairshot")), [])

    def test_each_defect_is_caught_by_its_own_check(self):
        def journeys(field, value):
            return lambda r: [j.update({field: value}) for j in r["journeys"]]
        for name, change, expected in [
            ("invariant", lambda r: r["run"].update(invariant_exit_code=1), "invariants"),
            ("k6 failed", lambda r: r["run"].update(k6_exit_code=99), "workload_completed"),
            ("unfinished participant", lambda r: r["journeys"][1].update(outcome="", ended_ms=""), "workload_completed"),
            ("dropped iterations", lambda r: r["k6_summary"]["metrics"].update(dropped_iterations={"count": 1}), "workload_completed"),
            ("late starts", journeys("started_ms", "450"), "generator_on_time"),
            ("slow timers", journeys("timer_lag_ms", "450"), "generator_on_time"),
            ("busy generator", lambda r: r["run"].update(k6_cpu_s=200.0), "generator_cpu"),
            ("clock drifted", lambda r: r["run"].update(database_clock_after={"offset_ms": -400, "uncertainty_ms": 1}), "clock_synchronized"),
            ("clock not measured", lambda r: r["run"].pop("database_clock_after"), "clock_synchronized"),
            ("sampler stopped", lambda r: r.update(db_activity=r["db_activity"][:20]), "observation_covers_sessions"),
            ("wrong label", lambda r: r["bookings"][1].update(from_released="f"), "attribution_consistent"),
            ("unresolved payment", lambda r: r["run"].update(unresolved_after_poll=1), "payments_reconciled"),
            ("booking without capture", lambda r: r["payments"][0].update(ledger_status="VOIDED"), "payments_reconciled"),
            ("not full size", lambda r: r["run"].update(purpose="pilot"), "population"),
            ("proxy out of ports", lambda r: r["proxy"].update(connection_failures=1), "proxy_reached_backend"),
            ("502 from the proxy", lambda r: r["responses"].append({"endpoint": "queue_status", "status": "502", "code": "", "count": "1"}),
             "proxy_reached_backend"),
            ("no answer at all", lambda r: r["responses"].append({"endpoint": "queue_status", "status": "0", "code": "", "count": "1"}),
             "proxy_reached_backend"),
            ("proxy log missing", lambda r: r.update(proxy=None), "proxy_reached_backend"),
            ("draw differs", lambda r: r["draw"].update(ranks_match_seed=False), "draw_reproduced"),
            ("join not in the draw", lambda r: r["draw"].update(opening_entries=4), "draw_covers_every_entry"),
        ]:
            with self.subTest(name):
                run = copy.deepcopy(valid_run("fairshot"))
                change(run)
                self.assertEqual(failed(run), [expected])

    def test_extended_runs_must_serve_before_anyone_may_leave(self):
        run = valid_run()
        run["run"]["condition"] = "extended"
        self.assertEqual(failed(run), [])
        for participant in run["plan"]["participants"]:
            participant["sessionMs"] = 10000  # the last hold is at 20 s
        self.assertEqual(failed(run), ["service_within_patience"])

    def test_poor_results_are_not_validity_failures(self):
        run = valid_run("fairshot")
        run["bookings"], run["payments"] = [], []
        run["responses"].append({"endpoint": "hold", "status": "503", "code": "", "count": "9"})
        run["responses"].append({"endpoint": "hold", "status": "500", "code": "INTERNAL_ERROR", "count": "2"})
        run["responses"].append({"endpoint": "hold", "status": "504", "code": "", "count": "3"})
        run["proxy"]["backend_timeouts"] = 3
        self.assertEqual(failed(run), [])


class ContaminatedPilotTest(unittest.TestCase):
    """The recorded pilots that the first version of these rules accepted."""

    def test_the_contaminated_fairshot_pilots_no_longer_pass(self):
        pilots = Path(__file__).resolve().parent.parent / "results/pilot-1/original"
        for scenario, errors in [("opening-drop", 22234), ("released-inventory", 13091)]:
            with self.subTest(scenario):
                run_dir = pilots / f"fairshot-{scenario}/pilot"
                self.assertTrue(json.loads((run_dir / "validity.json").read_text())["valid"])
                validity = validate.validate(run_dir)
                self.assertFalse(validity["valid"])
                self.assertIn(f"{errors} responses with status 502", " ".join(validate.failures(validity)))


class GateTest(unittest.TestCase):

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.condition = self.root / "set/original"
        self.pilot = self.root / "pilot/original"
        self.condition.mkdir(parents=True)

    def gate(self, tree="t", host="8 vCPU"):
        return validate.gate(self.condition, "opening-drop", self.pilot, tree, host)

    def pilots(self, **run):
        values = {"purpose": "pilot", "condition": "original", "scenario": "opening-drop", "harness_tree": "t", "host": "8 vCPU"} | run
        for policy in ("fcfs", "fairshot"):
            directory = self.pilot / f"{policy}-opening-drop/pilot"
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "run.json").write_text(json.dumps(values))

    def passing(self):
        return unittest.mock.patch.object(validate, "validate", return_value={"valid": True, "complete": True, "checks": []})

    def test_no_measurement_without_both_pilots(self):
        self.assertEqual(len(self.gate()), 2)

    def test_a_valid_matching_pilot_opens_the_gate(self):
        self.pilots()
        with self.passing():
            self.assertEqual(self.gate(), [])

    def test_a_pilot_vouches_only_for_its_own_code_host_and_experiment(self):
        self.pilots()
        with self.passing():
            self.assertIn("changed since the pilot", self.gate(tree="other")[0])
            self.assertIn("another host", self.gate(host="other")[0])
            self.pilots(condition="extended")
            self.assertIn("not a original opening-drop pilot", self.gate()[0])
            self.pilots(purpose="smoke")
            self.assertEqual(len(self.gate()), 2)

    def test_an_incomplete_pilot_does_not_count(self):
        self.pilots()
        self.assertTrue(all("run_complete" in reason for reason in self.gate()))

    def test_a_stopped_set_or_an_interrupted_run_stays_blocked(self):
        self.pilots()
        (self.condition / validate.STOPPED).write_text("run-2 is invalid")
        with self.passing():
            self.assertIn("measurements were stopped", self.gate()[0])
        (self.condition / validate.STOPPED).unlink()
        (self.condition / "fcfs-opening-drop/run-1").mkdir(parents=True)
        self.assertTrue(any(reason.startswith("fcfs run-1: run_complete") for reason in self.gate()))


class RawOutputTest(unittest.TestCase):

    def test_raw_output_must_match_its_checksum_but_may_be_archived_elsewhere(self):
        with tempfile.TemporaryDirectory() as temp:
            run = Path(temp)
            archive = run / "k6-raw.json.gz"
            self.assertFalse(validate.raw_output(run)[0])
            archive.write_bytes(gzip.compress(b"{}"))
            (run / "k6-raw.sha256").write_text(f"{validate.sha256(archive)}  k6-raw.json.gz  1 bytes\n")
            self.assertTrue(validate.raw_output(run)[0])
            archive.write_bytes(b"damaged")
            self.assertFalse(validate.raw_output(run)[0])
            archive.unlink()
            self.assertIn("archived elsewhere", validate.raw_output(run)[1])


if __name__ == "__main__":
    unittest.main()
