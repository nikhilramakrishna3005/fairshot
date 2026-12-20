import contextlib
import io
import unittest
from datetime import datetime, timedelta

import quiet_window as q

T = datetime(2026, 12, 19, 22, 0, 0)
RUN = timedelta(minutes=13)


def minutes(value):
    return timedelta(minutes=value)


class Host:
    """A clock that only moves when somebody sleeps or runs, and a log with synchronizations of 30 s."""

    def __init__(self, syncs, now=T):
        self.syncs, self.time = syncs, now

    def now(self):
        return self.time

    def sleep(self, seconds):
        self.time += timedelta(seconds=seconds)

    def read(self, last_minutes):
        entries = [s + timedelta(seconds=i) for s in self.syncs for i in (0, 15, 30)]
        return [e for e in entries if self.time - minutes(last_minutes) <= e <= self.time]

    def wait(self):
        with contextlib.redirect_stderr(io.StringIO()):
            return q.wait(RUN, self.read, self.now, self.sleep)


class DecisionTest(unittest.TestCase):

    def decide(self, after, run=RUN):
        return q.decide(T + minutes(after), (T, T + timedelta(seconds=30)), run)[0]

    def test_a_run_starts_only_if_it_ends_the_margin_before_the_earliest_next_sync(self):
        self.assertTrue(self.decide(51 - 2 - 13))
        self.assertFalse(self.decide(51 - 2 - 13 + 0.1))
        self.assertTrue(self.decide(51 - 2 - 4, minutes(4)))

    def test_a_run_never_starts_during_or_within_the_margin_after_a_sync(self):
        self.assertFalse(self.decide(0.2))
        self.assertFalse(self.decide(2.4))
        self.assertTrue(self.decide(2.5))

    def test_an_overdue_or_unknown_sync_does_not_block_forever(self):
        self.assertFalse(self.decide(74))
        self.assertTrue(self.decide(74.1))
        self.assertTrue(q.decide(T, None, RUN)[0])

    def test_log_entries_of_one_sync_are_one_burst(self):
        found = q.bursts([T + timedelta(seconds=s) for s in (30, 0, 15, 3600, 3610)])
        self.assertEqual([b[0] for b in found], [T, T + minutes(60)])


class WaitTest(unittest.TestCase):

    def test_it_waits_for_the_sync_to_happen_and_then_for_the_margin(self):
        host = Host([T, T + minutes(60)], T + minutes(40))
        result = host.wait()
        self.assertGreaterEqual(host.time, T + minutes(62.5))
        self.assertLess(host.time, T + minutes(63))
        self.assertEqual(result["last_sync"], (T + minutes(60)).isoformat())

    def test_it_follows_a_sync_that_moves_away_from_its_usual_minute(self):
        # 2026-12-19: 17:30, 18:42, 19:33, 20:33. Fixed minutes would have allowed a run at 18:36.
        syncs = [T + minutes(m) for m in (0, 72, 123, 183)]
        host = Host(syncs, T + minutes(3))
        while host.time < T + minutes(183):
            host.wait()
            start, host.time = host.time, host.time + RUN
            for sync in syncs:
                self.assertFalse(start - q.MARGIN < sync < host.time + q.MARGIN, (start, sync))

    def test_a_night_of_24_runs_meets_no_sync_at_any_interval_seen(self):
        for interval in (51, 58.6, 60, 61.5, 72):
            with self.subTest(interval):
                syncs = [T + minutes(interval * i) for i in range(30)]
                host = Host(syncs, T + minutes(30))
                for _ in range(24):
                    host.wait()
                    start, host.time = host.time, host.time + minutes(12)
                    self.assertFalse(any(start <= s <= host.time for s in syncs))
                self.assertLess(host.time - T, minutes(10.5 * 60))

    def test_an_unreadable_log_is_an_error_not_a_free_start(self):
        def unreadable(_):
            raise RuntimeError("cannot read the system log")
        with self.assertRaises(RuntimeError):
            q.wait(RUN, unreadable)


if __name__ == "__main__":
    unittest.main()
