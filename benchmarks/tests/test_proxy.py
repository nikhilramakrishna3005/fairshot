"""The benchmark proxy is the application's proxy plus connection reuse, and nothing else."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
APPLICATION = "proxy_pass http://backend:8080;"
REUSED = 'proxy_pass http://backend_reused;'
CLEARED = '        proxy_set_header Connection "";\n'


class ProxyConfigurationTest(unittest.TestCase):

    def setUp(self):
        self.application = (ROOT / "frontend/nginx/default.conf").read_text()
        self.benchmark = (ROOT / "benchmarks/nginx/default.conf").read_text()

    def test_it_differs_from_the_application_only_by_connection_reuse(self):
        upstream, server = self.benchmark[:self.benchmark.index("server {\n    listen")], self.benchmark[self.benchmark.index("server {\n    listen"):]
        self.assertEqual(server.replace(REUSED, APPLICATION).replace(CLEARED, ""), self.application)
        directives = [line.strip() for line in upstream.splitlines() if line.strip() and not line.strip().startswith("#")]
        self.assertEqual(directives, ["upstream backend_reused {", "server backend:8080;", "keepalive 64;", "keepalive_timeout 15s;", "}"])

    def test_every_proxied_location_reuses_connections(self):
        self.assertEqual(self.benchmark.count(REUSED), self.application.count(APPLICATION))
        self.assertEqual(self.benchmark.count(REUSED + "\n        proxy_http_version 1.1;\n" + CLEARED), self.benchmark.count(REUSED))

    def test_the_runner_never_chooses_a_proxy_by_policy(self):
        self.assertNotIn("nginx", (ROOT / "benchmarks/run-experiment.sh").read_text())


if __name__ == "__main__":
    unittest.main()
