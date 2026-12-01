"""Run with:  python3 -m unittest discover -s ml/tests -t .   (pytest also works)"""
import copy
import json
import unittest

from ml import Engine
from ml.link_model import FEATURES, MODEL_FILE, LinkModel
from ml.run_scenario import replay


class ScenarioExpected(unittest.TestCase):
    """The acceptance test from backend/README: reproduce the scenario's `expected` block."""

    @classmethod
    def setUpClass(cls):
        cls.scenario, cls.engine, cls.state = replay()
        cls.expected = cls.scenario["expected"]

    def test_clusters(self):
        got = sorted(sorted(i["event_ids"]) for i in self.state["incidents"] if not i["standalone"])
        want = sorted(sorted(c["event_ids"]) for c in self.expected["clusters"])
        self.assertEqual(got, want)

    def test_standalone(self):
        got = sorted(i["event_ids"][0] for i in self.state["incidents"] if i["standalone"])
        self.assertEqual(got, sorted(self.expected["standalone"]))

    def test_priority_order(self):
        want = self.expected["top_priority_order"]
        self.assertEqual(self.state["priority"][:len(want)], want)

    def test_forecast_water_supply_within_30_minutes(self):
        item = next(i for i in self.state["forecast"] if i["service_id"] == "svc-water-supply-d")
        self.assertLessEqual(item["within_minutes"], 30)
        self.assertEqual(item["population"], 18000)
        self.assertIn("E6", item["event_ids"])

    def test_every_score_has_components_and_explanation(self):
        for event in self.state["events"]:
            self.assertTrue(0 <= event["risk"]["score"] <= 100)
            self.assertEqual(len(event["risk"]["components"]), 5)
            self.assertTrue(event["risk"]["explanation"])

    def test_deepfake_is_flagged_and_not_corroborated(self):
        e7 = next(e for e in self.state["events"] if e["id"] == "E7")
        self.assertIn("suspected_disinformation", e7["confidence"]["flags"])
        self.assertIn("needs_verification", e7["confidence"]["flags"])
        self.assertEqual(e7["confidence"]["corroborated_by"], [])
        for event in self.state["events"]:
            self.assertNotIn("E7", event["confidence"]["corroborated_by"])

    def test_unverified_sensor_is_corroborated_by_police(self):
        e4 = next(e for e in self.state["events"] if e["id"] == "E4")
        self.assertIn("E5", e4["confidence"]["corroborated_by"])
        self.assertGreater(e4["confidence"]["value"], e4["confidence"]["base"])


class BothScorers(unittest.TestCase):
    """The trained model is the default; the rules are the fallback. Both must pass the scenario."""

    def clusters(self, **kwargs):
        scenario = replay()[0]
        engine = Engine.from_scenario(scenario, **kwargs)
        for event in scenario["events"]:
            state = engine.add_event(event)
        want = sorted(sorted(c["event_ids"]) for c in scenario["expected"]["clusters"])
        got = sorted(sorted(i["event_ids"]) for i in state["incidents"] if not i["standalone"])
        return engine, got, want, state["priority"][:5], scenario["expected"]["top_priority_order"]

    def test_trained_model_is_used_by_default(self):
        engine, got, want, top, want_top = self.clusters()
        self.assertIsInstance(engine.link_model, LinkModel)
        self.assertEqual(engine.link_model.meta["training_pairs"] > 1000, True)
        self.assertEqual((got, top), (want, want_top))

    def test_rules_give_the_same_answer(self):
        engine, got, want, top, want_top = self.clusters(link_model=None)
        self.assertIsNone(engine.link_model)
        self.assertEqual((got, top), (want, want_top))

    def test_trained_model_separates_the_scenario_with_a_wide_margin(self):
        engine = self.clusters()[0]
        linked = [l["score"] for l in engine._links.values() if l["linked"]]
        apart = [l["score"] for l in engine._links.values() if not l["linked"]]
        self.assertGreater(min(linked), 0.9)
        self.assertLess(max(apart), 0.1)

    def test_model_file_matches_the_code(self):
        data = json.loads(MODEL_FILE.read_text(encoding="utf-8"))
        self.assertEqual(data["features"], FEATURES)
        self.assertEqual(sorted(data["weights"]), sorted(FEATURES))
        self.assertGreaterEqual(data["meta"]["test"]["f1"], 0.98)


class Behaviour(unittest.TestCase):
    def setUp(self):
        self.scenario, _, _ = replay()
        self.events = {e["id"]: e for e in self.scenario["events"]}

    def engine(self):
        return Engine.from_scenario(self.scenario)

    def test_state_updates_as_events_arrive(self):
        engine = self.engine()
        first = engine.add_event(self.events["E2"])
        self.assertEqual(len(first["incidents"]), 1)
        score_alone = first["events"][0]["risk"]["score"]
        # with only the SOC report, the hotline is a forecast: it depends on telephony
        self.assertEqual([i["service_id"] for i in first["forecast"]][0], "svc-hotline")
        second = engine.add_event(self.events["E3"])
        self.assertEqual(len(second["incidents"]), 1)          # E3 joined E2's incident
        e2 = next(e for e in second["events"] if e["id"] == "E2")
        self.assertEqual(e2["related_event_ids"], ["E3"])
        self.assertNotEqual(e2["risk"]["score"], score_alone)  # and E2 was re-scored
        # the hotline is now reported, so it is no longer a forecast; the next hop is
        self.assertEqual([i["service_id"] for i in second["forecast"]], ["svc-public-alerts"])

    def test_duplicate_report_is_marked(self):
        engine = self.engine()
        engine.add_event(self.events["E3"])
        again = copy.deepcopy(self.events["E3"])
        again.update(id="E3b", source="field_team", timestamp="2026-12-03T10:21:00+02:00")
        state = engine.add_event(again)
        e3b = next(e for e in state["events"] if e["id"] == "E3b")
        self.assertEqual(e3b["duplicate_of"], ["E3"])
        self.assertEqual(len(state["incidents"]), 1)

    def test_events_hours_apart_are_not_linked(self):
        engine = self.engine()
        engine.add_event(self.events["E4"])
        late = copy.deepcopy(self.events["E5"])
        late["timestamp"] = "2026-12-03T14:30:00+02:00"
        state = engine.add_event(late)
        self.assertEqual(len(state["incidents"]), 2)

    def test_resolved_event_drops_out(self):
        engine = self.engine()
        engine.add_event(self.events["E6"])
        resolved = dict(self.events["E6"], status="resolved")
        state = engine.add_event(resolved)
        self.assertEqual(state["events"][0]["risk"]["score"], 0)
        self.assertEqual(state["forecast"], [])

    def test_what_if_generator_protects_water_supply(self):
        _, engine, state = replay()
        self.assertTrue(any(i["service_id"] == "svc-water-supply-d" for i in state["forecast"]))
        result = engine.what_if([{"type": "backup", "service_id": "svc-water-pump-d"}])
        self.assertIn("svc-water-supply-d", result["services_protected"])
        self.assertLess(result["harm_after"], result["harm_before"])
        self.assertFalse(any(i["service_id"] == "svc-water-supply-d" for i in result["forecast_after"]))

    def test_action_in_effect_changes_the_live_state(self):
        _, engine, _ = replay()
        engine.set_actions([{"type": "backup", "service_id": "svc-water-pump-d"}])
        state = engine.state()
        self.assertFalse(any(i["service_id"] == "svc-water-supply-d" for i in state["forecast"]))
        pump = next(s for s in state["services"] if s["id"] == "svc-water-pump-d")
        self.assertEqual((pump["status"], pump["protected"]), ("ok", True))
        engine.set_actions([])
        self.assertTrue(any(i["service_id"] == "svc-water-supply-d" for i in engine.state()["forecast"]))

    def test_short_backup_only_postpones(self):
        _, engine, _ = replay()
        result = engine.what_if([{"type": "backup", "service_id": "svc-water-pump-d", "minutes": 20}])
        item = next(i for i in result["forecast_after"] if i["service_id"] == "svc-water-supply-d")
        self.assertGreaterEqual(item["within_minutes"], 50)


if __name__ == "__main__":
    unittest.main()
