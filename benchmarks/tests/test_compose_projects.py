"""Checks which Docker Compose project, volume and network each FairShot stack really uses.

Each script's "down" command runs with a stub in place of docker. The stub never runs the command: it
passes the script's own project, file and environment options to "docker compose config", which only
resolves configuration. The Docker CLI with Compose v2 is needed, but no running daemon.
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
CINEVA_PROJECT = "movie-booking"

DOCKER_STUB = """#!/bin/bash
[ "$1" = compose ] || exit 0
options=()
for arg in "$@"; do
    case "$arg" in
        down) exec "$REAL_DOCKER" "${options[@]}" config --format json > "$RESOLVED" ;;
        *) options+=("$arg") ;;
    esac
done
echo "unexpected docker command: $*" >&2
exit 1
"""

SCRIPT_STACKS = {
    "fairshot-bench": (["benchmarks/bench-env.sh", "down"], "fairshot_bench", {"3100", "5433"}),
    "fairshot-e2e": (["scripts/e2e-stack.sh", "down"], "fairshot_e2e", {"3200", "5434"}),
    "fairshot-demo": (["scripts/visa-demo.sh", "down"], "fairshot_demo", {"3977", "5977"}),
}


class ComposeProjectsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        self.docker = shutil.which("docker")
        self.assertIsNotNone(self.docker, "the Docker CLI is required")
        stub = self.temp / "docker"
        stub.write_text(DOCKER_STUB)
        stub.chmod(0o755)

    def environment(self, **extra):
        inherited = {k: v for k, v in os.environ.items()
                     if not k.startswith(("COMPOSE_", "POSTGRES_", "E2E_", "DEMO_", "BENCH_")) and k != "FRONTEND_HOST_PORT"}
        return {**inherited, "POSTGRES_USER": "test", "POSTGRES_PASSWORD": "test", **extra}

    def run_script(self, command, **extra):
        resolved = self.temp / "resolved.json"
        resolved.unlink(missing_ok=True)
        env = self.environment(REAL_DOCKER=self.docker, RESOLVED=str(resolved), **extra)
        env["PATH"] = f"{self.temp}:{env['PATH']}"
        result = subprocess.run(["/bin/bash", *command], cwd=REPO_ROOT, env=env, stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=60)
        return result, json.loads(resolved.read_text()) if resolved.exists() else None

    def main_stack(self):
        result = subprocess.run([self.docker, "compose", "--env-file", ".env.example", "config", "--format", "json"],
                                cwd=REPO_ROOT, env=self.environment(), capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def assert_isolated(self, config, project):
        self.assertEqual(config["name"], project)
        self.assertEqual({v["name"] for v in config["volumes"].values()}, {f"{project}_postgres-data"})
        self.assertEqual({n["name"] for n in config["networks"].values()}, {f"{project}_default"})
        for service in config["services"].values():
            # A fixed container or image name would be shared between projects.
            self.assertNotIn("container_name", service)
            self.assertFalse("build" in service and "image" in service)
            for mount in service.get("volumes", []):
                if project == "fairshot-bench" and mount["type"] == "bind":
                    # The one shared path: the benchmark's proxy configuration, which the container cannot change.
                    self.assertEqual((mount["source"], mount["read_only"]), (str(REPO_ROOT / "benchmarks/nginx/default.conf"), True))
                    continue
                self.assertEqual((mount["type"], mount["source"]), ("volume", "postgres-data"))

    def ports(self, config):
        return {p["published"] for s in config["services"].values() for p in s.get("ports", [])}

    def test_main_stack_uses_the_fairshot_project(self):
        config = self.main_stack()
        self.assert_isolated(config, "fairshot")
        self.assertEqual(self.ports(config), {"3000", "5432"})

    def test_script_stacks_keep_their_own_projects(self):
        for project, (command, database, ports) in SCRIPT_STACKS.items():
            with self.subTest(project):
                result, config = self.run_script(command)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assert_isolated(config, project)
                self.assertEqual(config["services"]["postgres"]["environment"]["POSTGRES_DB"], database)
                self.assertEqual(self.ports(config), ports)

    def test_an_inherited_project_name_cannot_redirect_a_script(self):
        for other in (CINEVA_PROJECT, "fairshot"):
            for project, (command, _, _) in SCRIPT_STACKS.items():
                with self.subTest(project, inherited=other):
                    result, config = self.run_script(command, COMPOSE_PROJECT_NAME=other)
                    if project == "fairshot-bench":
                        self.assertEqual(result.returncode, 2)
                        self.assertIsNone(config)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(config["name"], project)

    def test_benchmark_refuses_to_use_another_stacks_project(self):
        copy = self.temp / "benchmarks"
        shutil.copytree(REPO_ROOT / "benchmarks", copy, ignore=shutil.ignore_patterns("results", ".venv", ".tools"))
        library = copy / "lib.sh"
        original = library.read_text()
        for other in (CINEVA_PROJECT, "fairshot"):
            with self.subTest(other):
                library.write_text(original.replace('BENCH_PROJECT="fairshot-bench"', f'BENCH_PROJECT="{other}"'))
                result, config = self.run_script([str(copy / "bench-env.sh"), "down"])
                self.assertEqual(result.returncode, 2)
                self.assertIn("must differ", result.stderr)
                self.assertIsNone(config)


if __name__ == "__main__":
    unittest.main()
