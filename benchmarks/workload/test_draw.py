import unittest

from draw import draw_seed, rank_order, verify


def entries(order, users=None, late=()):
    rows = [{"entry_id": str(e), "user_id": str((users or {}).get(e, e)), "band": "OPENING", "rank": str(r)}
            for r, e in enumerate(order, 1)]
    return rows + [{"entry_id": str(e), "user_id": str(e), "band": "LATE", "rank": str(len(order) + i)}
                   for i, e in enumerate(late, 1)]


class DrawTest(unittest.TestCase):

    def test_matches_java(self):
        # Printed by JDK 21: Collections.shuffle(ids, new java.util.Random(seed)).
        self.assertEqual(rank_order([i * 10 for i in range(1, 13)], 7), [20, 40, 10, 80, 100, 90, 70, 30, 120, 60, 110, 50])
        self.assertEqual(rank_order(range(1, 9), -4611686018427387905), [2, 6, 1, 8, 5, 4, 7, 3])

    def test_the_draw_seed_is_a_stable_signed_64_bit_number_per_run_seed(self):
        seeds = [draw_seed(f"opening-drop-s{i}") for i in range(1, 6)]
        self.assertEqual(len(set(seeds)), 5)
        self.assertEqual(seeds, [draw_seed(f"opening-drop-s{i}") for i in range(1, 6)])
        self.assertTrue(all(-2**63 <= s < 2**63 for s in seeds))

    def test_identical_entries_and_seed_give_identical_ranks_whatever_order_they_are_read_in(self):
        order = rank_order(range(1, 51), draw_seed("s1"))
        self.assertEqual(order, rank_order(reversed(range(1, 51)), draw_seed("s1")))
        self.assertTrue(verify(entries(order, late=(60, 61)), "s1")["ranks_match_seed"])

    def test_wrong_seed_or_altered_rank_is_detected(self):
        order = rank_order(range(1, 51), draw_seed("s1"))
        self.assertFalse(verify(entries(order), "s2")["ranks_match_seed"])
        order[3], order[4] = order[4], order[3]
        self.assertFalse(verify(entries(order), "s1")["ranks_match_seed"])
        self.assertFalse(verify([], "s1")["ranks_match_seed"])

    def test_arrival_timing_changes_the_participants_but_not_the_drawn_positions(self):
        # A second run: other surrogate ids, and participants 1 and 2 arrived in the opposite order.
        seed = draw_seed("s1")
        first = verify(entries(rank_order(range(1, 51), seed)), "s1")
        users = {i + 1000: i for i in range(1, 51)} | {1001: 2, 1002: 1}
        second = verify(entries(rank_order(range(1001, 1051), seed), users), "s1")
        self.assertEqual(first["rank_by_arrival_position_sha256"], second["rank_by_arrival_position_sha256"])
        self.assertNotEqual(first["participants_in_rank_order_sha256"], second["participants_in_rank_order_sha256"])

    def test_late_entries_must_follow_in_arrival_order(self):
        order = rank_order(range(1, 11), draw_seed("s1"))
        self.assertTrue(verify(entries(order, late=(11, 12)), "s1")["late_entries_in_arrival_order"])
        self.assertFalse(verify(entries(order, late=(12, 11)), "s1")["late_entries_in_arrival_order"])


if __name__ == "__main__":
    unittest.main()
