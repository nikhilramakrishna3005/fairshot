import itertools
import math
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path

import account_multiplicity as a


class TheoryTest(unittest.TestCase):

    def test_matches_exact_hypergeometric_probabilities(self):
        for accounts, first in itertools.product(a.ACCOUNTS, a.FIRST):
            exact = 1 - Fraction(math.comb(2000, first), math.comb(2000 + accounts, first))
            self.assertAlmostEqual(a.p_any(2000, accounts, first), float(exact), places=12)

    def test_the_first_rank_is_k_over_n_plus_k(self):
        for accounts in a.ACCOUNTS:
            self.assertAlmostEqual(a.p_any(2000, accounts, 1), a.p_first(2000, accounts), places=14)
        self.assertEqual(a.p_first(2000, 100), 100 / 2100)

    def test_matches_a_full_enumeration_of_a_small_draw(self):
        orders = list(itertools.permutations(range(6)))  # entries 0 and 1 belong to the adversary
        for first in range(1, 7):
            found = [len({0, 1} & set(order[:first])) for order in orders]
            mean = sum(found) / len(orders)
            self.assertAlmostEqual(a.p_any(4, 2, first), sum(n > 0 for n in found) / len(orders))
            self.assertAlmostEqual(a.expected_accounts(4, 2, first), mean)
            self.assertAlmostEqual(a.variance_accounts(4, 2, first), sum((n - mean) ** 2 for n in found) / len(orders))

    def test_one_account_has_the_chance_of_any_other_customer(self):
        for first in a.FIRST:
            self.assertAlmostEqual(a.p_any(2000, 1, first), first / 2001)

    def test_certain_once_fewer_others_than_ranks(self):
        self.assertEqual(a.p_any(5, 1, 6), 1)
        self.assertEqual(a.p_any(5, 0, 3), 0)


class UncertaintyTest(unittest.TestCase):

    def test_wilson_interval(self):
        low, high = a.wilson(10, 100)  # published example: 0.0552 to 0.1744
        self.assertAlmostEqual(low, 0.0552, places=4)
        self.assertAlmostEqual(high, 0.1744, places=4)
        self.assertAlmostEqual(a.wilson(0, 100)[0], 0)
        self.assertAlmostEqual(a.wilson(100, 100)[1], 1)

    def test_exact_p_value(self):
        self.assertAlmostEqual(a.binomial_p_value(0, 10, 0.5), 2 / 1024)
        self.assertAlmostEqual(a.binomial_p_value(5, 10, 0.5), 1)
        self.assertLess(a.binomial_p_value(80, 10_000, 0.005), 0.001)

    def test_a_biased_result_is_not_called_consistent(self):
        row = {"placement": "first", "p_value": 0.5, "ci_low": 0.1, "ci_high": 0.3, "theory": 0.2}
        self.assertTrue(a.check([row] * 12)["consistent"])
        self.assertFalse(a.check([row] * 11 + [row | {"p_value": 0.001}])["consistent"])


class SimulationTest(unittest.TestCase):

    def test_the_seed_alone_determines_the_result(self):
        run = a.simulate(600, 10, 60, "s")
        self.assertEqual(run, a.simulate(600, 10, 60, "s"))
        self.assertEqual(run, a.simulate(600, 10, 60, "s", jobs=2, chunk=7))
        self.assertNotEqual(run["best_rank_sha256"], a.simulate(600, 10, 60, "t")["best_rank_sha256"])

    def test_recorded_result(self):
        # Changes if the lottery, the seeding or the placement changes; published results would then no longer reproduce.
        run = a.simulate(600, 10, 60, "recorded")
        self.assertEqual(run["best_rank_sha256"][:16], "c441f104469a89f1")

    def test_uses_the_verified_lottery_and_counts_ranks(self):
        order = a.rank_order(range(1, 611), a.draw_seed("s:k10:0"))
        hits, counts, best = a.simulate_chunk((600, 10, "s", 0, 1))
        self.assertEqual(best[0], min(order.index(entry) for entry in range(1, 11)) + 1)
        self.assertEqual(counts["last"][500], sum(entry > 600 for entry in order[:500]))
        self.assertEqual(hits["first"][1], int(order[0] <= 10))

    def test_every_placement_has_k_distinct_valid_entries(self):
        for accounts, placement in itertools.product(a.ACCOUNTS, a.PLACEMENTS):
            entries = a.adversary_entries(2000, accounts, placement)
            self.assertEqual(len(entries), accounts)
            self.assertTrue(entries <= set(range(1, 2001 + accounts)))

    def test_simulation_agrees_with_theory_for_a_fixed_seed(self):
        run = a.simulate(600, 50, 2000, "agreement")
        for placement, first in itertools.product(a.PLACEMENTS, a.FIRST):
            self.assertGreater(a.binomial_p_value(run["hits"][placement][first], 2000, a.p_any(600, 50, first)), 0.001)


class OutputTest(unittest.TestCase):

    def test_a_probability_below_one_is_never_shown_as_certain(self):
        self.assertEqual(a.percent(0.9999997), ">99.99%")
        self.assertEqual(a.percent(1), "100.00%")
        self.assertEqual(a.percent(1 / 2001), "0.05%")

    def test_existing_results_are_never_overwritten(self):
        with tempfile.TemporaryDirectory() as existing, self.assertRaises(SystemExit):
            a.main(["--output", existing])
        with tempfile.TemporaryDirectory() as parent:
            out = Path(parent) / "new"
            a.main(["--output", str(out), "--draws", "20", "--others", "500", "--jobs", "1"])
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["figures", "results.json", "summary.csv", "summary.md"])


if __name__ == "__main__":
    unittest.main()
