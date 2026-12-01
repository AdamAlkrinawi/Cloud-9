"""Run from the repository root:  python -m unittest discover -s backend/tests -t ."""
import importlib.util
import json
import unittest

from fastapi.testclient import TestClient

from backend.main import app, store

EVENTS = {e["id"]: e for e in store.scenario["events"]}


class Api(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.client.post("/scenario/reset")

    def load_all(self):
        self.assertEqual(self.client.post("/scenario/start", params={"speed": 0}).status_code, 200)

    def test_post_event_returns_enriched_event(self):
        response = self.client.post("/events", json=EVENTS["E2"])
        self.assertEqual(response.status_code, 201)
        body = response.json()
        self.assertEqual(body["id"], "E2")
        for key in ("related_event_ids", "incident_id", "confidence", "risk"):
            self.assertIn(key, body)
        self.assertIn("explanation", body["risk"])

    def test_invalid_event_is_rejected_with_field_names(self):
        bad = dict(EVENTS["E2"], source="twitter", severity_reported=9)
        del bad["title"]
        response = self.client.post("/events", json=bad)
        self.assertEqual(response.status_code, 422)
        fields = {d["field"] for d in response.json()["detail"]}
        self.assertEqual(fields, {"source", "severity_reported", "(event)"})
        self.assertEqual(self.client.get("/events").json(), [])

    def test_unknown_field_is_rejected(self):
        response = self.client.post("/events", json=dict(EVENTS["E2"], extra_field=1))
        self.assertEqual(response.status_code, 422)

    def test_full_scenario_matches_expected(self):
        self.load_all()
        expected = store.scenario["expected"]
        events = self.client.get("/events").json()
        want = expected["top_priority_order"]
        self.assertEqual([e["id"] for e in events][:len(want)], want)
        clusters = self.client.get("/clusters").json()
        got = sorted(sorted(c["event_ids"]) for c in clusters if not c["standalone"])
        self.assertEqual(got, sorted(sorted(c["event_ids"]) for c in expected["clusters"]))
        forecast = self.client.get("/forecast").json()
        self.assertIn("svc-water-supply-d", [f["service_id"] for f in forecast])

    def test_services_show_status_and_dependencies(self):
        self.load_all()
        services = {s["id"]: s for s in self.client.get("/services").json()}
        self.assertEqual(services["svc-hotline"]["status"], "down")
        self.assertEqual(services["svc-hotline"]["depends_on"], ["svc-telephony"])
        self.assertEqual(services["svc-water-supply-d"]["status"], "at_risk")
        self.assertEqual(services["svc-traffic-center"]["status"], "degraded")

    def test_status_change_replaces_event(self):
        self.load_all()
        self.client.post("/events", json=dict(EVENTS["E6"], status="resolved"))
        events = {e["id"]: e for e in self.client.get("/events").json()}
        self.assertEqual(len(events), 7)
        self.assertEqual(events["E6"]["risk"]["score"], 0)
        self.assertNotIn("svc-water-supply-d", [f["service_id"] for f in self.client.get("/forecast").json()])

    def test_tasks_and_resources(self):
        self.load_all()
        task = self.client.post("/tasks", json={
            "title": "הצבת גנרטור ליד המשאבה בשכונה ד׳", "priority": "critical", "event_ids": ["E6"]}).json()
        self.assertEqual(task["status"], "open")
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 1)

        assigned = self.client.patch("/tasks/" + task["id"], json={"resource_id": "res-generator-d"}).json()
        self.assertEqual(assigned["status"], "assigned")
        resources = {r["id"]: r for r in self.client.get("/resources").json()}
        self.assertEqual(resources["res-generator-d"]["status"], "assigned")
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 0)

        self.client.patch("/tasks/" + task["id"], json={"status": "done"})
        resources = {r["id"]: r for r in self.client.get("/resources").json()}
        self.assertEqual(resources["res-generator-d"]["status"], "available")

    def test_task_errors(self):
        self.assertEqual(self.client.post("/tasks", json={"title": "x", "priority": "urgent"}).status_code, 422)
        self.assertEqual(self.client.post("/tasks", json={"title": "x", "resource_id": "nope"}).status_code, 404)
        self.assertEqual(self.client.get("/tasks").json(), [])
        self.assertEqual(self.client.patch("/tasks/T99", json={"status": "done"}).status_code, 404)

    def test_what_if(self):
        self.assertEqual(self.client.post("/what-if", json={"actions": []}).status_code, 409)
        self.load_all()
        result = self.client.post("/what-if", json={
            "actions": [{"type": "backup", "service_id": "svc-water-pump-d"}]}).json()
        self.assertIn("svc-water-supply-d", result["services_protected"])
        self.assertLess(result["harm_after"], result["harm_before"])
        missing = self.client.post("/what-if", json={"actions": [{"type": "backup", "service_id": "nope"}]})
        self.assertEqual(missing.status_code, 404)

    def test_live_socket_pushes_state_on_every_change(self):
        with self.client.websocket_connect("/live") as socket:
            first = socket.receive_json()
            self.assertEqual(first["reason"], "connected")
            self.assertEqual(first["state"]["events"], [])
            self.client.post("/events", json=EVENTS["E5"])
            update = socket.receive_json()
            self.assertEqual(update["reason"], "event:E5")
            self.assertEqual([e["id"] for e in update["state"]["events"]], ["E5"])

    def test_state_is_json_and_complete(self):
        self.load_all()
        state = self.client.get("/state").json()
        for key in ("generated_at", "priority", "events", "incidents", "services", "forecast",
                    "tasks", "resources", "summary"):
            self.assertIn(key, state)
        self.assertEqual(state["summary"]["unverified_event_ids"], ["E7"])
        json.dumps(state)

    def test_briefing_is_served_once_the_ai_team_adds_it(self):
        self.load_all()
        response = self.client.get("/briefing")
        if importlib.util.find_spec("ai") and importlib.util.find_spec("ai.briefing"):
            self.assertEqual(response.status_code, 200)
        else:
            self.assertEqual(response.status_code, 503)

    def test_reset_clears_everything(self):
        self.load_all()
        self.client.post("/tasks", json={"title": "x"})
        self.client.post("/scenario/reset")
        state = self.client.get("/state").json()
        self.assertEqual((state["events"], state["tasks"], state["forecast"]), ([], [], []))


if __name__ == "__main__":
    unittest.main()
