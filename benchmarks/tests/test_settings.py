"""The benchmark must run the approved policy, not a tuned one (docs/comparison-experiment.md section 1)."""

import re
import unittest
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BENCH_DIR.parent


class SettingsTest(unittest.TestCase):
    def setUp(self):
        lines = (BENCH_DIR / "bench.env").read_text().splitlines()
        self.env = dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))
        self.overlay = (BENCH_DIR / "compose.benchmark.yaml").read_text()

    def test_fairshot_settings_are_the_approved_values_and_the_application_defaults(self):
        self.assertEqual([self.env[k] for k in ("BENCH_OPENING_WINDOW_SECONDS", "BENCH_ADMISSION_CAP", "BENCH_ADMISSION_TTL",
                                                "BENCH_OFFER_TTL", "BENCH_ALLOCATOR_INTERVAL")], ["60", "10", "120s", "60s", "1s"])
        application = (REPO_ROOT / "backend/src/main/resources/application.yml").read_text()
        for default in ("max-outstanding: 10\n", "${FAIRSHOT_ADMISSION_TTL:120s}", "${FAIRSHOT_OFFER_TTL:60s}",
                        "${FAIRSHOT_ALLOCATOR_INTERVAL:1s}"):
            self.assertIn(default, application)

    def test_visa_seeding_is_off_and_only_the_benchmark_overlay_allows_a_seeded_draw(self):
        self.assertRegex(self.overlay, r'FAIRSHOT_VISA_DEMO_SEED: "false"')
        self.assertIn("SPRING_PROFILES_ACTIVE: benchmark", self.overlay)
        for name in ("docker-compose.yml", "docker-compose.e2e.yml"):
            self.assertIsNone(re.search("RANDOM_SEED|SPRING_PROFILES_ACTIVE", (REPO_ROOT / name).read_text()), name)

    def test_clients_never_branch_on_the_role_or_send_it(self):
        for name in ("common.js", "fcfs-client.js", "fairshot-client.js"):
            source = (BENCH_DIR / "k6" / name).read_text()
            self.assertNotIn("workloadClass", source)
            for line in source.splitlines():
                if ".role" in line:
                    self.assertRegex(line, r"role: p\.role", f"{name}: {line}")


if __name__ == "__main__":
    unittest.main()
