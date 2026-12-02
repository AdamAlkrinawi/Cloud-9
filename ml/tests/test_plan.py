"""Two futures and the placement of the city's backup units (ml/plan.py), on the demo scenario."""
import copy
import unittest

from ml import cascade, plan
from ml.run_scenario import replay


class Futures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scenario, cls.engine, cls.state = replay()
        cls.resources = copy.deepcopy(cls.scenario["resources"])

    def best(self, **kw):
        return plan.best_plan(self.engine, copy.deepcopy(self.resources), kw.pop("tasks", []), **kw)

    def test_a_unit_helps_only_from_the_minute_it_gets_there(self):
        e = self.engine
        direct = e._direct_damage(e._now(None))
        without = cascade.simulate(e.graph, direct, e.edge_overrides)
        water = without["svc-water-supply-d"]["at"]
        early = cascade.simulate(e.graph, direct, e.edge_overrides, restored_at={"svc-water-pump-d": water - 5})
        late = cascade.simulate(e.graph, direct, e.edge_overrides, restored_at={"svc-water-pump-d": water + 5})
        self.assertNotIn("svc-water-supply-d", early)       # the pump runs again before the supply feels it
        self.assertIn("svc-water-supply-d", late)           # too late: the supply already went down

    def test_the_harm_curve_stops_counting_a_service_once_it_is_back(self):
        e = self.engine
        result = cascade.simulate(e.graph, e._direct_damage(e._now(None)), e.edge_overrides)
        hit = min((s for s in result if result[s]["at"] <= 0), key=lambda s: result[s]["at"])
        whole = plan.curve(e.graph, result)
        restored = plan.curve(e.graph, result, {hit: 10})
        self.assertEqual(whole[:10], restored[:10])
        self.assertLess(restored[10], whole[10])

    def test_the_plan_places_the_generator_at_the_pump_and_saves_the_water(self):
        got = self.best()
        first = {a["unit_type"]: a for a in got["plan"]["assignments"]}
        self.assertEqual(first["generator"]["service_id"], "svc-water-pump-d")
        self.assertIn("svc-water-supply-d", [s["service_id"] for s in first["generator"]["saves"]])
        self.assertLess(got["futures"]["with"]["harm"], got["futures"]["without"]["harm"])
        self.assertGreater(got["plan"]["avoided_pct"], 0)
        self.assertIsNotNone(first["generator"]["act_within_minutes"])

    def test_a_unit_left_out_is_not_placed_and_the_plan_gets_worse(self):
        full = self.best()
        without_generator = self.best(exclude=["res-generator-d"])
        self.assertNotIn("res-generator-d", [a["unit_id"] for a in without_generator["plan"]["assignments"]])
        self.assertGreaterEqual(without_generator["plan"]["harm"], full["plan"]["harm"])
        self.assertTrue(next(u for u in without_generator["units"] if u["id"] == "res-generator-d")["excluded"])

    def test_a_busy_unit_is_not_placed(self):
        task = {"id": "T1", "status": "in_progress", "resource_id": "res-generator-d"}
        got = self.best(tasks=[task])
        self.assertNotIn("res-generator-d", [a["unit_id"] for a in got["plan"]["assignments"]])

    def test_a_generator_powers_a_site_only_while_its_power_supply_is_down(self):
        graph = self.engine.graph
        self.assertTrue(plan.can_back_up("generator", "svc-water-pump-d", graph, {"svc-power-sub-d", "svc-water-pump-d"}))
        self.assertFalse(plan.can_back_up("generator", "svc-water-pump-d", graph, {"svc-water-pump-d"}))   # its power is fine
        self.assertFalse(plan.can_back_up("generator", "svc-power-sub-d", graph, {"svc-power-sub-d"}))     # not a substation
        self.assertFalse(plan.can_back_up("generator", "svc-hotline", graph, {"svc-hotline", "svc-power-sub-d"}))

    def test_the_backup_call_centre_switches_over_without_driving(self):
        unit = {"type": "backup_facility", "at": None}
        self.assertEqual(plan.arrival(unit, self.engine.graph.services["svc-hotline"]), 10)

    def test_the_playbook_placement_is_judged_the_same_way(self):
        got = self.best(playbook=[{"unit_type": "generator", "service_id": "svc-water-pump-d"}])
        self.assertIsNotNone(got["playbook"])
        self.assertLessEqual(got["plan"]["harm"], got["playbook"]["harm"])

    def test_both_futures_start_from_the_same_state(self):
        got = self.best()
        self.assertEqual(got["futures"]["without"]["curve"][0], got["futures"]["with"]["curve"][0])
        self.assertEqual(len(got["futures"]["with"]["curve"]), got["horizon_minutes"] + 1)


    def test_a_unit_that_gets_there_after_its_site_went_down_brings_it_back(self):
        got = self.best()
        hotline = next((a for a in got["plan"]["assignments"] if a["service_id"] == "svc-hotline"), None)
        self.assertIsNotNone(hotline)                      # reported down: the backup call centre brings it back
        self.assertEqual(hotline["brings_back"]["minute"], hotline["eta_minutes"])
        self.assertGreater(hotline["residents_saved"], 0)


if __name__ == "__main__":
    unittest.main()
