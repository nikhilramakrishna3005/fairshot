"""Portability tests of the benchmark shell scripts, run with stubbed system commands.

No Docker, k6 or database is needed. On macOS, /bin/bash is Bash 3.2, the oldest shell the scripts
must support; on Linux the same tests cover the Linux branches with the system Bash.
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BENCH_DIR.parent

STUBS = {
    # Answers the runner's queries; everything else (compose, psql scripts) succeeds silently.
    "docker": """case "$*" in
  *"ps --status running"*) echo postgres ;;
  *backend_tree*) echo "abc1234 abc1234" ;;
  *"SELECT st.id"*) echo 7 ;;
  *"count(*) FROM show_seat"*) echo 500 ;;
  *"count(*) FROM payment_attempt"*) echo 0 ;;
  *"info --format"*) echo "8 8321499136" ;;
  *) cat >/dev/null ;;
esac""",
    "git": 'case "$*" in *rev-parse*) echo abc1234 ;; *status*) printf "%s" "${GIT_STATUS:-}" ;; esac',
    "k6": 'echo "k6 v1.4.2 (stub)"; echo "k6 $*|DRAW_SEED=${BENCH_DRAW_SEED:-}" >> "$CALLS"',
    "sleep": ":",
    "gzip": ":",
    "nproc": "echo 4",
    "sysctl": """case "$2" in
  hw.ncpu) echo 8 ;;
  hw.memsize) echo 17179869184 ;;
  machdep.cpu.brand_string) echo "Apple M3" ;;
esac""",
}
PYTHON_STUB = 'case "$*" in *"draw.py seed"*) echo 42 ;; *"validate.py run"*"${INVALID_RUN:-none}") exit_code=1 ;; *"validate.py gate"*) exit_code="${GATE:-0}" ;; *"quiet_window.py"*) exit_code="${QUIET:-0}" ;; esac; printf "%s|HOST_INFO=%s\\n" "$*" "${HOST_INFO:-}" >> "$CALLS"; exit "${exit_code:-0}"'


def write_stub(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/bash\n{body}\n")
    path.chmod(0o755)


class PortabilityTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bench = self.root / "benchmarks"
        shutil.copytree(BENCH_DIR, self.bench, ignore=shutil.ignore_patterns("results", ".venv", ".tools", "__pycache__"))
        self.stubs = self.root / "stubs"
        for name, body in STUBS.items():
            write_stub(self.stubs / name, body)
        write_stub(self.bench / ".venv/bin/python", PYTHON_STUB)
        self.calls = self.root / "calls.txt"

    def bash(self, *args, system="Linux", **extra):
        write_stub(self.stubs / "uname", f'if [ "$1" = -s ]; then echo {system}; else echo "{system} 1.0"; fi')
        env = {**os.environ, "PATH": f"{self.stubs}:/usr/bin:/bin:/usr/sbin:/sbin", "CALLS": str(self.calls),
               **extra}
        env.pop("COMPOSE_PROJECT_NAME", None)
        return subprocess.run(["/bin/bash", *map(str, args)], env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=60)

    MEASURE = ("--policy", "both", "--after-pilot", "pilot-set")

    def run_experiment(self, *args, code=0, **extra):
        # The host description is tested on its own; here it only has to reach the recorded run.
        with open(self.bench / "lib.sh", "a") as lib:
            lib.write('\nbench_host_info() { echo "test host"; }\n')
        result = self.bash(self.bench / "run-experiment.sh", "--scenario", "opening-drop", *args, **extra)
        self.assertEqual(result.returncode, code, result.stderr)
        return self.calls.read_text().splitlines()

    def test_full_run_passes_no_account_limit(self):
        calls = self.run_experiment(*self.MEASURE, "--runs", "2")
        plans = [c for c in calls if "generate_plan.py" in c]
        self.assertEqual(len(plans), 4)
        self.assertIn("--seed opening-drop-s1 ", plans[0])
        self.assertIn("--seat-count 500 ", plans[0])
        self.assertNotIn("--max-accounts", "".join(plans))
        self.assertEqual(sum("HOST_INFO=test host" in c for c in calls), 4)
        self.assertEqual(sum("generate_report.py" in c for c in calls), 2)

    def test_smoke_run_limits_accounts(self):
        plans = [c for c in self.run_experiment("--smoke") if "generate_plan.py" in c]
        self.assertEqual(len(plans), 1)
        self.assertIn("--max-accounts 200|", plans[0])

    def clients(self, calls):
        return [c.split("/k6/")[1].split("-client.js")[0] for c in calls if c.startswith("k6 run") and "-client.js" in c]

    def test_both_policies_alternate_and_get_the_same_seeds_and_settings(self):
        calls = self.run_experiment(*self.MEASURE, "--runs", "3", "--condition", "extended")
        self.assertEqual(self.clients(calls), ["fcfs", "fairshot", "fairshot", "fcfs", "fcfs", "fairshot"])
        plans = [c for c in calls if "generate_plan.py" in c]
        seeds = [c.split("--seed ")[1].split()[0] for c in plans]
        self.assertEqual(seeds, [f"opening-drop-s{i}" for i in (1, 1, 2, 2, 3, 3)])
        self.assertTrue(all("--condition extended" in c for c in plans))
        loads = [c for c in calls if "-client.js" in c]
        self.assertTrue(all("OPENING_WINDOW_SECONDS=60 " in c and c.endswith("DRAW_SEED=42") for c in loads))
        self.assertEqual(sum("warmup.js" in c for c in calls), 6)
        self.assertEqual(sum("draw.py verify" in c for c in calls), 3)

    def test_conditions_are_stored_separately_and_results_are_never_overwritten(self):
        self.run_experiment("--smoke", "--results-set", "set")
        self.run_experiment("--smoke", "--results-set", "set", "--condition", "extended")
        self.assertTrue((self.bench / "results/set/original/fcfs-opening-drop/smoke").is_dir())
        self.assertTrue((self.bench / "results/set/extended/fcfs-opening-drop/smoke").is_dir())
        again = self.bash(self.bench / "run-experiment.sh", "--scenario", "opening-drop", "--smoke", "--results-set", "set")
        self.assertEqual(again.returncode, 2)
        self.assertIn("results are never overwritten", again.stderr)

    def test_the_first_invalid_run_stops_the_measurements_and_is_kept(self):
        calls = self.run_experiment(*self.MEASURE, "--runs", "5", "--results-set", "set", code=1, INVALID_RUN="fairshot-opening-drop/run-2")
        self.assertEqual(self.clients(calls), ["fcfs", "fairshot", "fairshot"])
        directory = self.bench / "results/set/original"
        self.assertIn("fairshot opening-drop run-2 is invalid", (directory / "STOPPED.txt").read_text())
        self.assertTrue((directory / "fairshot-opening-drop/run-2").is_dir())
        self.assertFalse(any("generate_report.py" in c for c in calls))

    def test_measurements_need_a_passing_gate_a_pilot_and_both_policies(self):
        calls = self.run_experiment(*self.MEASURE, code=2, GATE="1")
        self.assertEqual(self.clients(calls), [])
        self.assertIn("results/pilot-set/original", calls[0])
        run = [self.bench / "run-experiment.sh", "--scenario", "opening-drop"]
        self.assertIn("--after-pilot", self.bash(*run, "--policy", "both").stderr)
        self.assertIn("paired", self.bash(*run, "--policy", "fcfs", "--after-pilot", "x").stderr)
        self.assertIn("paired", self.bash(*run, "--pilot").stderr)

    def test_a_pilot_is_one_full_size_pair_with_its_own_seed(self):
        calls = self.run_experiment("--pilot", "--policy", "both")
        self.assertEqual(self.clients(calls), ["fcfs", "fairshot"])
        plans = [c for c in calls if "generate_plan.py" in c]
        self.assertTrue(all("--seed opening-drop-pilot " in c and "--max-accounts" not in c for c in plans))
        self.assertFalse(any("validate.py gate" in c for c in calls))

    def test_an_invalid_pilot_stops_the_pilots(self):
        calls = self.run_experiment("--pilot", "--policy", "both", code=1, INVALID_RUN="fcfs-opening-drop/pilot")
        self.assertEqual(self.clients(calls), ["fcfs"])

    def test_every_full_size_run_of_both_policies_waits_for_the_same_quiet_window(self):
        calls = self.run_experiment(*self.MEASURE, "--runs", "2", "--condition", "extended")
        steps = [c.split("|")[0] for c in calls if "quiet_window.py" in c or "-client.js" in c]
        self.assertEqual(len(steps), 8)
        guards = steps[::2]
        self.assertTrue(all("quiet_window.py wait --run-minutes 13" in guard for guard in guards))
        self.assertEqual(len(set(guards)), 1, "the guard must not depend on the policy")
        self.assertTrue(all("-client.js" in step for step in steps[1::2]))

    def test_smoke_runs_do_not_wait(self):
        self.assertFalse(any("quiet_window.py" in c for c in self.run_experiment("--smoke")))

    def test_nothing_runs_if_no_quiet_window_can_be_found(self):
        calls = self.run_experiment("--pilot", "--policy", "both", "--results-set", "set", code=2, QUIET="1")
        self.assertEqual(self.clients(calls), [])
        self.assertFalse((self.bench / "results/set").exists())

    def test_an_interrupted_run_stays_marked_incomplete(self):
        write_stub(self.stubs / "gzip", "exit 1")
        self.run_experiment("--smoke", "--results-set", "set", code=2)
        self.assertTrue((self.bench / "results/set/original/fcfs-opening-drop/smoke/INCOMPLETE").exists())

    def test_uncommitted_or_mismatched_code_stops_the_runner(self):
        run = [self.bench / "run-experiment.sh", "--scenario", "opening-drop", "--smoke"]
        dirty = self.bash(*run, GIT_STATUS=" M backend/pom.xml")
        self.assertEqual(dirty.returncode, 2)
        self.assertIn("uncommitted changes", dirty.stderr)
        write_stub(self.stubs / "git", 'case "$*" in *rev-parse*) echo def5678 ;; esac')
        with open(self.bench / "lib.sh", "a") as lib:
            lib.write('\nbench_host_info() { echo "test host"; }\n')
        stale = self.bash(*run)
        self.assertEqual(stale.returncode, 2)
        self.assertIn("not built from this commit", stale.stderr)
        self.assertFalse(self.calls.exists())

    def test_unknown_policy_or_condition_is_refused(self):
        for option in ("--policy", "--condition"):
            result = self.bash(self.bench / "run-experiment.sh", "--scenario", "opening-drop", option, "best")
            self.assertEqual(result.returncode, 2, option)

    def test_macos_host_info_names_the_mac_and_the_docker_vm(self):
        result = self.bash("-c", f'. "{self.bench}/lib.sh"; bench_host_info', system="Darwin")
        self.assertEqual(result.stdout, "8 vCPU (Apple M3), 16 GiB, Darwin 1.0; Docker VM 8 vCPU, 7.8 GiB\n", result.stderr)

    def test_linux_host_info_keeps_the_recorded_format(self):
        write_stub(self.stubs / "awk", 'echo "16 GiB"')
        result = self.bash("-c", f'. "{self.bench}/lib.sh"; bench_host_info')
        self.assertEqual(result.stdout, "4 vCPU, 16 GiB, Linux 1.0\n", result.stderr)

    def test_unreadable_host_info_stops_the_runner(self):
        write_stub(self.stubs / "nproc", "exit 1")
        result = self.bash(self.bench / "run-experiment.sh", "--scenario", "opening-drop", "--smoke")
        self.assertEqual(result.returncode, 2)
        self.assertIn("cannot read this host's CPU and memory details", result.stderr)
        self.assertFalse(self.calls.exists())

    def test_project_local_k6_is_preferred(self):
        lookup = f'. "{self.bench}/lib.sh"; bench_k6'
        self.assertEqual(self.bash("-c", lookup).stdout.strip(), str(self.stubs / "k6"))
        write_stub(self.bench / ".tools/k6", ":")
        self.assertEqual(self.bash("-c", lookup).stdout.strip(), str(self.bench / ".tools/k6"))

    def test_no_python_bytecode_is_tracked(self):
        tracked = subprocess.run(["git", "-C", str(REPO_ROOT), "ls-files", "*.pyc", "*.pyo"],
                                 capture_output=True, text=True, check=True).stdout
        self.assertEqual(tracked, "")


if __name__ == "__main__":
    unittest.main()
