"""Checks that need no data: model shapes, metric sanity, the allocation rules.

These use random tensors only to check shapes and gradients; they are not sample data.
"""
import unittest

import numpy as np

from ml.sf911.allocate import plan
from ml.sf911.metrics import (apply_group_thresholds, auroc, average_precision, ece, group_report,
                              platt_apply, platt_fit, poisson_deviance, prf, thresholds_by_group)

try:
    import torch
    from ml.sf911.models import DemandModel, LinkModel, TriageModel, triage_loss
except ImportError:  # torch not installed
    torch = None


@unittest.skipIf(torch is None, "torch not installed")
class ModelShapes(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(0)
        self.card = [10, 4, 6, 40]
        self.cats = torch.stack([torch.randint(0, n, (8,)) for n in self.card], dim=1)
        self.nums = torch.randn(8, 5)

    def test_triage(self):
        m = TriageModel(self.card, 5, n_unit_groups=7)
        out = m(self.cats, self.nums)
        self.assertEqual(out["emergency"].shape, (8,))
        self.assertEqual(out["units_log_rate"].shape, (8, 7))
        y = {"emergency": torch.ones(8), "large": torch.zeros(8),
             "units": torch.ones(8, 7), "minutes": torch.full((8,), float("nan"))}
        loss = triage_loss(out, y, torch.tensor(5.0))
        loss.backward()
        self.assertTrue(torch.isfinite(loss))

    def test_link_is_symmetric(self):
        m = LinkModel(self.card, 5, n_pair=7).eval()
        a, b = slice(0, 4), slice(4, 8)
        pair = torch.randn(4, 7)
        ab = m(self.cats[a], self.nums[a], self.cats[b], self.nums[b], pair)
        ba = m(self.cats[b], self.nums[b], self.cats[a], self.nums[a], pair)
        self.assertTrue(torch.allclose(ab, ba, atol=1e-6))

    def test_demand(self):
        m = DemandModel(n_nbhd=5, n_groups=4, horizon=3)
        out = m(torch.rand(2, 24, 4) * 3, torch.tensor([0, 4]),
                torch.randint(0, 24, (2, 24)), torch.randint(0, 7, (2, 24)),
                torch.tensor([1, 2]), torch.tensor([3, 4]))
        self.assertEqual(out.shape, (2, 3, 4))


class Metrics(unittest.TestCase):
    def test_perfect_and_random(self):
        y = np.array([0, 0, 1, 1])
        self.assertEqual(auroc(y, [0.1, 0.2, 0.8, 0.9]), 1.0)
        self.assertEqual(auroc(y, [0.5, 0.5, 0.5, 0.5]), 0.5)
        self.assertEqual(average_precision(y, [0.1, 0.2, 0.8, 0.9]), 1.0)
        self.assertAlmostEqual(ece([0, 1], [0.0, 1.0]), 0.0)
        self.assertAlmostEqual(poisson_deviance([1, 2, 3], [1, 2, 3]), 0.0)

    def test_platt_recovers_known_scaling(self):
        rng = np.random.default_rng(0)
        z = rng.normal(size=50_000)
        y = rng.random(50_000) < platt_apply(z, {"a": 0.5, "b": -2.0})
        cal = platt_fit(z, y)
        self.assertAlmostEqual(cal["a"], 0.5, delta=0.05)
        self.assertAlmostEqual(cal["b"], -2.0, delta=0.05)

    def test_per_group_thresholds(self):
        # Group A: positives score around 0.2, negatives 0.05. Group B: positives 0.9, negatives 0.5.
        g = ["A"] * 80 + ["B"] * 80
        y = [1] * 40 + [0] * 40 + [1] * 40 + [0] * 40
        p = [0.2] * 40 + [0.05] * 40 + [0.9] * 40 + [0.5] * 40
        by = thresholds_by_group(g, y, p)
        self.assertLessEqual(by["A"], 0.2)
        self.assertGreater(by["A"], 0.05)
        self.assertGreater(by["B"], 0.5)
        thr = apply_group_thresholds(g + ["C"], by, fallback=0.99)
        self.assertEqual(thr[-1], 0.99)
        self.assertEqual(prf(y, p, thr[:-1])["f1"], 1.0)      # one global cut-off can't get both groups
        rep = group_report(g, y, p, thr[:-1], min_n=10)
        self.assertEqual(rep["threshold"], "per call type")
        self.assertEqual(rep["gaps"]["recall"], 0.0)

    def test_sampled_negatives_lower_precision(self):
        y, p = [1, 0], [0.9, 0.9]
        self.assertAlmostEqual(prf(y, p, 0.5)["precision"], 0.5)
        self.assertAlmostEqual(prf(y, p, 0.5, neg_weight=4)["precision"], 0.2)


class Allocation(unittest.TestCase):
    def test_duplicates_release_units_and_risk_order(self):
        calls = [
            {"id": "A", "p_emergency": 0.9, "p_large": 0.5, "units": {"ENGINE": 2}, "assigned": {"ENGINE": 1}},
            {"id": "B", "p_emergency": 0.9, "p_large": 0.1, "units": {"ENGINE": 1}, "assigned": {"ENGINE": 1}},
            {"id": "C", "p_emergency": 0.2, "p_large": 0.0, "units": {"ENGINE": 1}, "assigned": {}},
            {"id": "D", "p_emergency": 0.8, "p_large": 0.0, "units": {"ENGINE": 1}, "assigned": {}},
        ]
        out = plan(calls, {"ENGINE": 0}, lead_of={"B": "A"})
        # A and B are one incident needing 2 engines and holding 2: nothing to release or add.
        self.assertEqual(out["incidents"][0]["members"], ["A", "B"])
        self.assertEqual(out["release"], [])
        # No free engines: D (higher risk) and C are both unmet, D listed first.
        self.assertEqual([u["incident"] for u in out["unmet"]], ["D", "C"])

    def test_near_tie_goes_to_the_earlier_call(self):
        calls = [
            {"id": "LATE", "p_emergency": 0.97, "p_large": 0.03, "units": {"MEDIC": 1}, "received": "10:35"},
            {"id": "EARLY", "p_emergency": 0.969, "p_large": 0.03, "units": {"MEDIC": 1}, "received": "10:32"},
            {"id": "HIGH", "p_emergency": 1.0, "p_large": 0.6, "units": {"MEDIC": 1}, "received": "10:40"},
        ]
        out = plan(calls, {"MEDIC": 2})
        # HIGH is clearly riskiest; LATE and EARLY differ by under TIE_MARGIN, so EARLY goes next.
        self.assertEqual([i["lead"] for i in out["incidents"]], ["HIGH", "EARLY", "LATE"])
        self.assertEqual(out["unmet"], [{"incident": "LATE", "group": "MEDIC", "count": 1}])

    def test_private_ambulance_covers_medic_need(self):
        calls = [
            {"id": "A", "p_emergency": 0.9, "p_large": 0.0, "units": {"MEDIC": 1, "PRIVATE": 1}},
            {"id": "B", "p_emergency": 0.8, "p_large": 0.0, "units": {"MEDIC": 1}},
        ]
        out = plan(calls, {"MEDIC": 1, "PRIVATE": 2})
        # A takes the medic and its own private unit; B gets the last private unit as a substitute.
        self.assertIn({"incident": "B", "group": "PRIVATE", "count": 1, "covers": "MEDIC"}, out["assign"])
        self.assertEqual(out["unmet"], [])
        out = plan(calls, {"MEDIC": 1, "PRIVATE": 1})
        self.assertEqual(out["unmet"], [{"incident": "B", "group": "MEDIC", "count": 1}])

    def test_extra_units_on_duplicates_are_freed_and_reused(self):
        calls = [
            {"id": "A", "p_emergency": 0.9, "p_large": 0.0, "units": {"ENGINE": 1}, "assigned": {"ENGINE": 1}},
            {"id": "B", "p_emergency": 0.9, "p_large": 0.0, "units": {"ENGINE": 1}, "assigned": {"ENGINE": 1}},
            {"id": "C", "p_emergency": 0.5, "p_large": 0.0, "units": {"ENGINE": 1}, "assigned": {}},
        ]
        out = plan(calls, {"ENGINE": 0}, lead_of={"B": "A"})
        self.assertEqual(out["release"][0]["count"], 1)
        self.assertEqual(out["assign"], [{"incident": "C", "group": "ENGINE", "count": 1}])
        self.assertEqual(out["unmet"], [])


if __name__ == "__main__":
    unittest.main()
