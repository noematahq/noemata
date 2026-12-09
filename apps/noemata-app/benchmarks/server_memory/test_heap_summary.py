import unittest
import random
from heap_summary import dominators


class DominatorsTest(unittest.TestCase):
    def test_shared_child_cycle_and_unreachable(self):
        outgoing = [[1, 2], [3, 4], [3], [4], [3, 5], [], [5]]
        incoming = [[] for _ in outgoing]
        for source, targets in enumerate(outgoing):
            for target in targets:
                incoming[target].append(source)
        result, order = dominators(outgoing, incoming)
        self.assertEqual(result, [-1, 0, 0, 0, 0, 4, -1])
        self.assertEqual(set(order), {0, 1, 2, 3, 4, 5})

    def test_random_graphs_against_set_intersection(self):
        rng = random.Random(408)
        for size in range(2, 24):
            for _ in range(12):
                outgoing = [[j for j in range(size) if rng.random() < 0.15] for i in range(size)]
                incoming = [[] for _ in outgoing]
                for source, targets in enumerate(outgoing):
                    for target in targets:
                        incoming[target].append(source)
                actual, order = dominators(outgoing, incoming)
                reachable = set(order)
                sets = [{0} if i == 0 else set(reachable) for i in range(size)]
                changed = True
                while changed:
                    changed = False
                    for node in order[1:]:
                        parents = [sets[p] for p in incoming[node] if p in reachable]
                        updated = set.intersection(*parents) | {node}
                        if updated != sets[node]:
                            sets[node] = updated
                            changed = True
                expected = [-1] * size
                for node in order[1:]:
                    strict = sets[node] - {node}
                    expected[node] = max(strict, key=lambda d: len(sets[d]))
                self.assertEqual(actual, expected)


if __name__ == '__main__':
    unittest.main()
