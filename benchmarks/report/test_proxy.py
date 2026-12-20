import unittest

import proxy

ACCESS = '172.19.0.1 - bench.1 [18/Dec/2026:23:00:00 +0000] "GET /api/showtimes/1/queue/me HTTP/1.1" 200 90 "-" "k6" "-"'
DETAILS = ', client: 172.19.0.1, server: _, request: "GET /api/x HTTP/1.1", upstream: "http://172.19.0.3:8080/api/x", host: "h"'


def error(message, level="error", number=5):
    return f"2026/12/18 23:00:00 [{level}] 31#31: *{number} {message}{DETAILS}"


class ProxyLogTest(unittest.TestCase):

    def test_port_exhaustion_is_counted_once_per_request_and_grouped(self):
        lines = [ACCESS, error("connect() to 172.19.0.3:8080 failed (99: Address not available) while connecting to upstream", "crit", 1),
                 error("connect() to 172.19.0.3:8080 failed (99: Address not available) while connecting to upstream", "crit", 2)]
        result = proxy.summarize(lines, 10, 14)
        self.assertEqual((result["requests"], result["connections_opened"], result["connection_failures"]), (1, 4, 2))
        self.assertEqual(result["failure_reasons"], {"connect() failed (99: Address not available) while connecting to upstream": 2})

    def test_every_kind_of_broken_connection_is_a_failure(self):
        for message in ["connect() failed (111: Connection refused) while connecting to upstream",
                        "upstream timed out (110: Operation timed out) while connecting to upstream",
                        "upstream prematurely closed connection while reading response header from upstream",
                        "no live upstreams while connecting to upstream", "something never seen before"]:
            with self.subTest(message):
                self.assertEqual(proxy.summarize([error(message)], 0, 0)["connection_failures"], 1)
        self.assertEqual(proxy.summarize(["2026/12/18 23:00:00 [alert] 31#31: 1024 worker_connections are not enough"], 0, 0)["connection_failures"], 1)

    def test_a_slow_backend_is_a_result_not_a_failure(self):
        result = proxy.summarize([error("upstream timed out (110: Operation timed out) while reading response header from upstream")], 0, 0)
        self.assertEqual((result["connection_failures"], result["backend_timeouts"]), (0, 1))

    def test_application_errors_warnings_and_notices_are_not_failures(self):
        lines = [ACCESS.replace(" 200 ", " 500 "), error("an upstream response is buffered to a temporary file", "warn"),
                 "2026/12/18 23:00:00 [notice] 1#1: start worker process 31"]
        self.assertEqual(proxy.summarize(lines, 0, 0)["connection_failures"], 0)


if __name__ == "__main__":
    unittest.main()
