import json
import unittest

import headline_chart as chart


class HeadlineChartTest(unittest.TestCase):
    """The chart shows the published medians (docs/research-summary.md §5.1 and comparison-results.md §3.2)."""

    def setUp(self):
        self.values = chart.headline(json.loads(chart.NUMBERS.read_text()))

    def test_extended_opening_drop_booking_rates(self):
        self.assertEqual(round(100 * self.values["fcfs"]["humans"], 1), 18.8)
        self.assertEqual(round(100 * self.values["fairshot"]["humans"], 1), 27.7)
        self.assertEqual(round(100 * self.values["fcfs"]["snipers"], 1), 100.0)
        self.assertEqual(round(100 * self.values["fairshot"]["snipers"], 1), 28.5)

    def test_equal_chance_reference(self):
        self.assertEqual(round(100 * chart.EQUAL_CHANCE, 1), 27.8)

    def test_seats_sold_shows_the_short_patience_failure(self):
        self.assertEqual(self.values["fcfs"]["sold_extended"], 500)
        self.assertEqual(self.values["fairshot"]["sold_extended"], 500)
        self.assertEqual(self.values["fcfs"]["sold_original"], 500)
        self.assertEqual(self.values["fairshot"]["sold_original"], 2)


if __name__ == "__main__":
    unittest.main()
