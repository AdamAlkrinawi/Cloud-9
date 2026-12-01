"""The triage model: trained on real 911 calls (ml/triage), applied with the standard library."""
import json
import unittest
from pathlib import Path

from ml import Engine
from ml.triage.model import MODEL_FILE, TriageModel

ROOT = Path(__file__).resolve().parents[2]


class TriageModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = TriageModel.load()
        cls.data = json.loads(MODEL_FILE.read_text(encoding="utf-8"))

    def test_trained_on_real_calls_and_beats_the_baselines_on_an_unseen_year(self):
        self.assertGreater(self.data["train_calls"], 700_000)
        large = self.data["models"]["large"]["test_2024"]
        self.assertGreater(large["model"]["auroc"], large["call type alone"]["auroc"] + 0.05)
        self.assertGreater(large["model"]["auroc"], large["initial priority alone"]["auroc"] + 0.05)
        self.assertEqual(large["old hand-set danger"]["auroc"], 0.5)
        self.assertLess(large["model"]["calibration_error"], 0.02)
        emergency = self.data["models"]["emergency"]["test_2024"]
        self.assertGreater(emergency["model"]["auroc"], emergency["initial priority alone"]["auroc"])
        self.assertLess(emergency["model"]["calibration_error"], 0.03)

    def test_predictions_match_the_real_rates(self):
        for call_type in ("Structure Fire / Smoke in Building", "Confined Space / Structure Collapse",
                          "Gas Leak (Natural and LP Gases)"):
            real = self.data["per_type"][call_type]["large_rate"]
            self.assertAlmostEqual(self.model.p_large(call_type, "3"), real, delta=0.1, msg=call_type)

    def test_only_reports_with_a_real_counterpart_are_matched(self):
        fire = {"category": "emergency", "title": "שריפה בבניין מגורים", "severity_reported": 5}
        gas = {"category": "emergency", "title": "ריח חזק של גז ברחוב", "severity_reported": 4}
        crowd = {"category": "load", "title": "עומס קהל חריג", "severity_reported": 4}
        cyber = {"category": "cyber", "title": "כופרה בשרתים", "severity_reported": 5}
        injured = {"category": "emergency", "title": "35 פצועים בחדר המיון", "severity_reported": 4}
        self.assertGreater(self.model.assess(fire)["danger"], 0.95)     # the anchor: a building fire
        gas_risk = self.model.assess(gas)
        self.assertGreater(gas_risk["p_emergency"], 0.9)                  # treated as an emergency...
        self.assertLess(gas_risk["p_large"], 0.1)                         # ...but it rarely grows
        self.assertLess(gas_risk["danger"], 0.6)
        for report in (crowd, cyber, injured):
            self.assertIsNone(self.model.assess(report), report["title"])

    def test_scores_cite_the_real_data(self):
        scenario = json.loads((ROOT / "data" / "scenarios" / "scenario-quake.json").read_text(encoding="utf-8"))
        engine = Engine.from_scenario(scenario)
        for event in sorted(scenario["events"], key=lambda e: e["timestamp"]):
            state = engine.add_event(event)
        by_id = {e["id"]: e for e in state["events"]}
        self.assertEqual(by_id["Q6"]["risk"]["real_data"]["call_type"], "Structure Fire / Smoke in Building")
        self.assertIn("קריאות 911 אמיתיות", by_id["Q6"]["risk"]["explanation"])
        self.assertIsNone(by_id["Q9"]["risk"]["real_data"])            # mass casualties: no counterpart
        self.assertLess(by_id["Q5"]["risk"]["score"], by_id["Q6"]["risk"]["score"] - 30)
