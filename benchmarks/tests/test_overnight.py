"""The overnight batch with every command stubbed: what runs, when it stops, and what is always kept."""

import gzip
import hashlib
import json
import os
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent.parent

# Records the call and leaves the files a run would leave. FAIL names a results set and scenario.
RUNNER = r'''
echo "run $*" >> "$CALLS"
while [ $# -gt 0 ]; do case "$1" in --scenario) s=$2; shift ;; --results-set) set=$2; shift ;; --pilot) kind=pilot ;; --runs) kind=run-1 ;; esac; shift; done
here="$(cd "$(dirname "$0")" && pwd)"
for p in fcfs fairshot; do
  d="$here/results/$set/extended/$p-$s/$kind"; mkdir -p "$d"
  if [ "${HANG:-}" = "$set $s" ]; then echo started > "$d/INCOMPLETE"; echo '{"half": 1}' > "$d/k6-raw.json"; echo hanging >> "$CALLS"; exec sleep 30; fi
  echo '{}' | gzip -n > "$d/k6-raw.json.gz"; (cd "$d" && shasum -a 256 k6-raw.json.gz > k6-raw.sha256)
  ok=true; [ "${FAIL:-}" != "$set $s" ] || ok=false
  echo '{"started_at": "2026-12-20T01:00:00Z"}' > "$d/run.json"
  echo "{\"valid\": $ok, \"checks\": [{\"check\": \"generator_on_time\", \"passed\": $ok, \"found\": \"p95 5 ms\"}]}" > "$d/validity.json"
  $ok || { echo "$p $s is invalid" > "$here/results/$set/extended/STOPPED.txt"; exit 1; }
done
'''
PYTHON = r'''
case "$*" in
  *overnight_summary.py*) exec "$REAL_PYTHON" "$@" ;;
  *compare.py*) echo "compare $*" >> "$CALLS"; [ -z "${INCOMPARABLE:-}" ] || exit 1
    for s in opening-drop released-inventory; do mkdir -p "$2/comparison-$s-pilot"; [ "${NO_PAIR:-}" = $s ] || echo '{}' > "$2/comparison-$s-pilot/comparison.json"; done ;;
esac
'''
STUBS = {
    "docker": 'case "$*" in "ps --format"*) printf "%s" "${CONTAINERS:-}" ;; esac',
    "git": 'case "$*" in *status*) printf "%s" "${GIT_STATUS:-}" ;; *) echo abc ;; esac',
    "uname": "echo Darwin", "pmset": "echo \"Now drawing from '${POWER:-AC Power}'\"", "pgrep": '[ -n "${CHROME:-}" ]',
    "df": 'printf "head\\nd 100 50 ${FREE:-50}\\n"', "caffeinate": 'echo "caffeinate $1" >> "$CALLS"; shift; exec "$@"',
    "sw_vers": ":", "sysctl": "echo 0", "memory_pressure": "echo 0%", "top": "/bin/sleep 1",
}


class OvernightTest(unittest.TestCase):

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bench = Path(temp.name).resolve() / "benchmarks"
        self.bench.mkdir()
        for name in ("overnight-extended.sh", "archive-raw.sh", "lib.sh", "bench.env"):
            shutil.copy(BENCH_DIR / name, self.bench)
        shutil.copytree(BENCH_DIR / "schedule", self.bench / "schedule", ignore=shutil.ignore_patterns("__pycache__"))
        self.stub(self.bench / "run-experiment.sh", RUNNER)
        self.stub(self.bench / "bench-env.sh", 'echo "env $*" >> "$CALLS"')
        self.stub(self.bench / ".venv/bin/python", PYTHON)
        self.stubs = self.bench.parent / "stubs"
        for name, body in STUBS.items():
            self.stub(self.stubs / name, body)
        self.calls_file = self.bench.parent / "calls"
        self.results = self.bench / "results"

    def stub(self, path, body):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"#!/bin/bash\n{body}\n")
        path.chmod(0o755)

    def environment(self, **extra):
        env = {**os.environ, "PATH": f"{self.stubs}:/usr/bin:/bin:/usr/sbin:/sbin", "CALLS": str(self.calls_file),
               "REAL_PYTHON": shutil.which("python3"), **extra}
        env.pop("OVERNIGHT_AWAKE", None)
        return env

    def overnight(self, *args, **extra):
        return subprocess.run(["/bin/bash", self.bench / "overnight-extended.sh", *args], env=self.environment(**extra),
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)

    def calls(self, start=""):
        lines = self.calls_file.read_text().splitlines() if self.calls_file.exists() else []
        return [line for line in lines if line.startswith(start)]

    def summary(self):
        return (self.results / "pilot-4/overnight-summary.txt").read_text()

    def test_a_good_night_runs_pilots_then_measurements_then_stops_only_the_benchmark_stack(self):
        result = self.overnight()
        self.assertEqual(result.returncode, 0, result.stderr)
        runs = self.calls("run")
        self.assertEqual(len(runs), 4)
        for call, scenario in zip(runs, ["opening-drop", "released-inventory"] * 2, strict=True):
            self.assertIn(f"--scenario {scenario} --condition extended --policy both", call)
        self.assertTrue(all("--pilot --results-set pilot-4" in c for c in runs[:2]))
        self.assertTrue(all("--runs 5 --after-pilot pilot-4 --results-set measurements-2" in c for c in runs[2:]))
        self.assertEqual(self.calls("env"), ["env up", "env reset --yes", "env down"])
        self.assertEqual(self.calls("caffeinate"), ["caffeinate -is"])
        self.assertIn("complete: 4 pilots and 20 measurements", self.summary())
        self.assertEqual(self.summary().count("raw archive: verified"), 2)

    def test_an_invalid_pilot_prevents_every_measurement_and_everything_is_kept(self):
        result = self.overnight(FAIL="pilot-4 opening-drop")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(self.calls("run")), 1)
        self.assertFalse((self.results / "measurements-2").exists())
        self.assertEqual(self.calls("env")[-1], "env down")
        self.assertIn("no measurement was started", self.summary())
        self.assertIn("INVALID", self.summary())
        self.assertIn("raw archive: verified", self.summary())

    def test_pilots_that_are_not_comparable_prevent_every_measurement(self):
        for extra in ({"INCOMPARABLE": "1"}, {"NO_PAIR": "released-inventory"}):
            with self.subTest(extra):
                self.setUp()
                self.assertEqual(self.overnight(**extra).returncode, 1)
                self.assertEqual(len(self.calls("run")), 2)
                self.assertIn("not comparable", self.summary())

    def test_an_invalid_measurement_stops_the_batch(self):
        self.assertEqual(self.overnight(FAIL="measurements-2 opening-drop").returncode, 1)
        self.assertEqual(len(self.calls("run")), 3)
        self.assertIn("supports no conclusion", self.summary())
        self.assertEqual(self.summary().count("raw archive: verified"), 2)
        self.assertEqual(self.calls("env")[-1], "env down")

    def test_ctrl_c_still_archives_the_interrupted_run_and_stops_the_stack(self):
        process = subprocess.Popen(["/bin/bash", self.bench / "overnight-extended.sh"], env=self.environment(HANG="pilot-4 opening-drop"),
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        deadline = time.monotonic() + 30
        while not self.calls("hanging") and time.monotonic() < deadline:
            time.sleep(0.05)  # polls for an event of another process; no outcome depends on the length
        os.killpg(process.pid, signal.SIGINT)
        process.communicate(timeout=30)
        self.assertNotEqual(process.returncode, 0)
        run = self.results / "pilot-4/extended/fcfs-opening-drop/pilot"
        raw = run / "k6-raw.json.gz"
        self.assertEqual(json.loads(gzip.decompress(raw.read_bytes())), {"half": 1})
        self.assertEqual((run / "k6-raw.sha256").read_text().split()[0], hashlib.sha256(raw.read_bytes()).hexdigest())
        self.assertTrue((run / "INCOMPLETE").exists())
        self.assertIn("INCOMPLETE", self.summary())
        self.assertIn("interrupted", self.summary())
        self.assertIn("raw archive: verified", self.summary())
        self.assertEqual(self.calls("env")[-1], "env down")

    def test_it_refuses_to_start_when_the_night_would_be_wasted_or_results_overwritten(self):
        for extra, message in [({"CHROME": "1"}, "Chrome is open"), ({"POWER": "Battery Power"}, "not plugged in"), ({"FREE": "3"}, "disk space"),
                               ({"CONTAINERS": "movie-booking-backend-1"}, "other containers"), ({"GIT_STATUS": " M x"}, "uncommitted")]:
            with self.subTest(message):
                result = self.overnight(**extra)
                self.assertEqual(result.returncode, 2)
                self.assertIn(message, result.stderr)
        (self.results / "measurements-2").mkdir(parents=True)
        self.assertIn("never overwritten", self.overnight().stderr)
        self.assertEqual(self.calls(), [])

    def test_check_starts_nothing(self):
        result = self.overnight("--check")
        self.assertEqual((result.returncode, self.calls()), (0, []), result.stderr)
        self.assertFalse(self.results.exists())


if __name__ == "__main__":
    unittest.main()
