"""The inference loop: fresh reports and alerts run the ML again; each run says why and what changed."""
import asyncio
import json
import os
import unittest
from datetime import datetime, timedelta
from pathlib import Path

os.environ["CLOUD9_AI"] = "off"
os.environ["CLOUD9_RADIO_SIM"] = "off"

from fastapi.testclient import TestClient

from backend.inference import changes, is_threat
from backend.main import app, inference, store

EVENTS = {e["id"]: e for e in store.scenario["events"]}
SALVO_FILE = Path(__file__).parents[2] / "ml" / "tests" / "missile_salvo.json"


class Loop(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def runs(self):
        return self.client.get("/state").json()["inference"]

    def test_every_fresh_report_runs_the_ml_again_and_says_what_changed(self):
        self.assertEqual(self.runs()["runs"], 0)
        for event_id in ("E2", "E3"):
            self.assertEqual(self.client.post("/events", json=EVENTS[event_id]).status_code, 201)
        loop = self.runs()
        self.assertEqual(loop["runs"], 2)
        last = loop["last"]
        self.assertEqual(last["reports"], ["E3"])
        self.assertEqual(loop["recent"][0]["n"], 2)                     # newest first
        joined = last["changes"]["joined"]
        self.assertEqual([j["event_id"] for j in joined], ["E3"])       # the hotline report joined the cyber attack
        self.assertEqual(joined[0]["incident_id"], "INC-E2")
        self.assertIn("E3", last["text"])
        self.assertGreaterEqual(last["ms"], 0)
        self.assertEqual(last["events_total"], 2)

    def test_a_threat_is_marked_and_a_status_change_is_an_update(self):
        self.client.post("/events", json=EVENTS["E5"])                 # a suspicious object: security, severity 5
        self.assertEqual(self.runs()["last"]["trigger"], "alert")
        self.assertEqual(self.runs()["last"]["alerts"], ["E5"])
        self.client.post("/events", json=dict(EVENTS["E5"], status="resolved"))
        self.assertEqual(self.runs()["last"]["trigger"], "status")

    def test_reports_that_come_together_are_one_run(self):
        self.client.post("/scenario/start", params={"speed": 0})
        loop = self.runs()
        self.assertEqual(loop["runs"], 1)
        self.assertEqual(sorted(loop["last"]["reports"]), sorted(EVENTS))
        self.assertEqual((loop["last"]["trigger"], loop["last"]["via"]), ("batch", "loaded"))
        self.assertIn("E5", loop["last"]["alerts"])                        # the suspicious object is a threat
        new = loop["last"]["changes"]["new_incidents"]
        self.assertEqual(len(new), len(set(new)))                         # each new incident once
        self.assertTrue(loop["last"]["text"].startswith("7 דיווחים יחד"))

    def test_the_state_carries_the_pace(self):
        self.client.post("/events", json=EVENTS["E2"])
        self.client.post("/events", json=EVENTS["E3"])
        pace = self.client.get("/state").json()["pace"]
        self.assertEqual(pace["reports"], 2)
        self.assertEqual(pace["mean_gap_s"], 60.0)                    # E2 10:19, E3 10:20
        self.assertIsNotNone(pace["normal_gap_s"])
        self.assertEqual(self.runs()["last"]["pace"]["mean_gap_s"], 60.0)

    def test_the_clock_is_a_run_only_when_the_pace_changes(self):
        self.client.post("/events", json=EVENTS["E2"])
        before = self.runs()["runs"]
        asyncio.run(inference.tick())                                  # first tick: remembers where things are
        asyncio.run(inference.tick())
        self.assertEqual(self.runs()["runs"], before)                  # nothing moved: no run

    def test_a_salvo_turns_the_surge_on_and_the_clock_turns_it_off(self):
        scenario = "scenario-missiles"
        self.client.post("/scenario/reset", params={"scenario_id": scenario})
        salvo = json.loads(SALVO_FILE.read_text(encoding="utf-8"))["events"]
        for event in salvo:
            self.client.post("/events", json=event)
        loop = self.runs()
        self.assertTrue(self.client.get("/state").json()["pace"]["surge"])
        self.assertTrue(any(r["surge_turn"] == "on" for r in loop["recent"]))
        self.assertEqual(loop["recent"][-1]["reports"], ["M1"])          # the first run: the missile alert
        self.assertEqual(loop["recent"][-1]["trigger"], "alert")
        # much later information (a unit's position, an hour on): the pace is measured again, the surge is over
        later = (datetime.fromisoformat(salvo[-1]["timestamp"]) + timedelta(hours=1)).isoformat()
        store._seen(later)
        asyncio.run(inference.tick())
        last = self.runs()["last"]
        self.assertEqual((last["trigger"], last["surge_turn"]), ("clock", "off"))
        self.assertFalse(self.client.get("/state").json()["pace"]["surge"])


class Pieces(unittest.TestCase):
    def test_what_counts_as_a_threat(self):
        self.assertTrue(is_threat({"category": "cyber", "severity_reported": 4}))
        self.assertTrue(is_threat({"category": "security", "severity_reported": 5}))
        self.assertFalse(is_threat({"category": "infrastructure", "severity_reported": 5}))
        self.assertTrue(is_threat({"category": "load"}, {"risk": {"score": 80}}))

    def test_changes_reads_merges_and_new_incidents(self):
        before = {"events": [{"id": "A", "incident_id": "INC-A", "risk": {"score": 40}},
                             {"id": "B", "incident_id": "INC-B", "risk": {"score": 30}}],
                  "incidents": [{"id": "INC-A", "event_ids": ["A"], "links": []},
                                {"id": "INC-B", "event_ids": ["B"], "links": []}], "forecast": []}
        after = {"events": [{"id": "A", "incident_id": "INC-A", "risk": {"score": 60}},
                            {"id": "B", "incident_id": "INC-A", "risk": {"score": 30}},
                            {"id": "C", "incident_id": "INC-A", "risk": {"score": 50}},
                            {"id": "D", "incident_id": "INC-D", "risk": {"score": 10}}],
                 "incidents": [{"id": "INC-A", "event_ids": ["A", "B", "C"],
                                "links": [{"a": "A", "b": "C", "score": 0.9, "evidence": {"real_calls": 0.3}},
                                          {"a": "B", "b": "C", "score": 0.8, "evidence": {}}]},
                               {"id": "INC-D", "event_ids": ["D"], "links": []}], "forecast": []}
        out = changes(before, after, ["C", "D"])
        self.assertEqual(out["joined"], [{"event_id": "C", "incident_id": "INC-A", "with": "A", "score": 0.9,
                                          "real_calls": 0.3}])
        self.assertEqual(out["new_incidents"], ["INC-D"])
        self.assertEqual(out["merged"], [{"incident_id": "INC-A", "from": ["INC-A", "INC-B"]}])
        self.assertEqual([s["event_id"] for s in out["scores"]], ["A"])


if __name__ == "__main__":
    unittest.main()
