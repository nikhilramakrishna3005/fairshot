import unittest

import contention


def seat_event(id, status, at, seat="1"):
    return {"id": str(id), "seat_id": seat, "new_status": status, "recorded_ms": str(at)}


class ContentionTest(unittest.TestCase):

    def test_a_wait_that_grows_over_several_samples_is_one_incident(self):
        samples = [(99.0, 4, 255), (99.5, 6, 754), (150.0, 2, 300)]
        self.assertEqual([(99.0, 99.5, 6, 754), (150.0, 150.0, 2, 300)],
                         [tuple(i.values()) for i in contention.long_waits(samples)])

    def test_waits_during_the_arrivals_and_short_waits_are_not_incidents(self):
        self.assertEqual([], contention.long_waits([(2.0, 8, 900), (50.0, 3, 199), (60.0, 0, 0)]))

    def test_a_pass_that_stalled_is_counted_once_however_many_seats_it_moved(self):
        events = [seat_event(1, "RELEASED", 0), seat_event(2, "RELEASED", 1, "2"), seat_event(3, "OFFERED", 1000), seat_event(4, "OFFERED", 1001, "2")]
        self.assertEqual([0.0], contention.stalled_passes(events))

    def test_an_offer_made_at_once_is_not_a_stall(self):
        self.assertEqual([], contention.stalled_passes([seat_event(1, "RELEASED", 0), seat_event(2, "OFFERED", 2)]))

    def test_busy_slots_are_the_rate_times_the_time_per_admission(self):
        entries = [{"admitted_ms": str(i * 500), "consumed_ms": str(i * 500 + 2000)} for i in range(3)]
        self.assertEqual({"admissions_per_s": 3.0, "seconds_per_admission": 2.0, "busy_slots": 6.0}, contention.slots(entries))

    def test_slots_are_undefined_when_most_admissions_were_never_used(self):
        used = [{"admitted_ms": "0", "consumed_ms": "5"}, {"admitted_ms": "9", "consumed_ms": "15"}]
        self.assertIsNone(contention.slots(used + [{"admitted_ms": "0", "consumed_ms": ""}] * 10))

    def test_peak_per_second(self):
        self.assertEqual(3, contention.peak_per_second(["0", "500", "999", "1000", "5000"]))
        self.assertEqual(0, contention.peak_per_second([]))


if __name__ == "__main__":
    unittest.main()
