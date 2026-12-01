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
        # 4 critical suggestions nobody approved yet + this task, which has no resource
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 5)

        assigned = self.client.patch("/tasks/" + task["id"], json={"resource_id": "res-generator-d"}).json()
        self.assertEqual(assigned["status"], "assigned")
        resources = {r["id"]: r for r in self.client.get("/resources").json()}
        self.assertEqual(resources["res-generator-d"]["status"], "assigned")
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 4)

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
        for key in ("generated_at", "scenario_id", "priority", "events", "incidents", "services",
                    "forecast", "suggested_tasks", "tasks", "resources", "timeline", "summary"):
            self.assertIn(key, state)
        self.assertEqual(state["summary"]["unverified_event_ids"], ["E7"])
        json.dumps(state)

    def test_suggested_tasks_match_expected_critical_tasks(self):
        self.load_all()
        suggested = self.client.get("/tasks/suggested").json()
        critical = sorted(s["suggested_resource_id"] for s in suggested if s["priority"] == "critical")
        want = sorted(t["suggested_resource"] for t in store.scenario["expected"]["critical_tasks"])
        self.assertEqual(critical, want)
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 4)
        # no resource is suggested twice
        picked = [s["suggested_resource_id"] for s in suggested if s["suggested_resource_id"]]
        self.assertEqual(len(picked), len(set(picked)))

    def test_approving_a_suggestion_creates_the_task(self):
        self.load_all()
        suggestion = next(s for s in self.client.get("/tasks/suggested").json()
                          if s["id"].startswith("generator-pump-d"))
        self.assertIn("svc-water-supply-d", suggestion["impact"]["services_protected"])
        response = self.client.post("/tasks", json={
            "suggestion_id": suggestion["id"], "resource_id": suggestion["suggested_resource_id"]})
        self.assertEqual(response.status_code, 201)
        task = response.json()
        self.assertEqual(task["title"], suggestion["title"])
        self.assertEqual((task["priority"], task["status"], task["resource_id"]),
                         ("critical", "assigned", "res-generator-d"))
        state = self.client.get("/state").json()
        self.assertNotIn(suggestion["id"], [s["id"] for s in state["suggested_tasks"]])
        self.assertEqual(state["summary"]["unassigned_critical_tasks"], 3)
        again = self.client.post("/tasks", json={"suggestion_id": suggestion["id"]})
        self.assertEqual(again.status_code, 404)

    def test_finished_task_changes_the_forecast(self):
        self.load_all()
        suggestion = next(s for s in self.client.get("/tasks/suggested").json()
                          if s["id"].startswith("generator-pump-d"))
        task = self.client.post("/tasks", json={
            "suggestion_id": suggestion["id"], "resource_id": "res-generator-d"}).json()
        # assigned is not enough: the generator is not in place yet
        self.assertIn("svc-water-supply-d", [f["service_id"] for f in self.client.get("/forecast").json()])
        self.client.patch("/tasks/" + task["id"], json={"status": "done"})
        state = self.client.get("/state").json()
        self.assertNotIn("svc-water-supply-d", [f["service_id"] for f in state["forecast"]])
        pump = next(s for s in state["services"] if s["id"] == "svc-water-pump-d")
        self.assertEqual((pump["status"], pump["protected"]), ("ok", True))
        self.assertEqual(state["timeline"][-1]["type"], "forecast_cleared")
        # the generator stays at the pump: it is not free for another task
        generator = next(r for r in state["resources"] if r["id"] == "res-generator-d")
        self.assertEqual(generator["status"], "in_use")
        self.assertNotIn("res-generator-d", [s["suggested_resource_id"] for s in state["suggested_tasks"]])

    def test_task_needs_a_title_or_a_suggestion(self):
        self.assertEqual(self.client.post("/tasks", json={"priority": "high"}).status_code, 422)
        self.assertEqual(self.client.post("/tasks", json={"suggestion_id": "nope"}).status_code, 404)

    def test_timeline_records_reports_links_and_forecasts_in_order(self):
        self.load_all()
        timeline = self.client.get("/timeline").json()
        self.assertEqual([t["seq"] for t in timeline], list(range(1, len(timeline) + 1)))
        self.assertEqual(sum(1 for t in timeline if t["type"] == "event"), 7)
        self.assertEqual((timeline[0]["type"], timeline[0]["event_ids"]), ("event", ["E1"]))
        self.assertEqual((timeline[1]["type"], timeline[1]["event_ids"]), ("event", ["E2"]))
        # the hotline is forecast after the SOC report (E2) and before anyone reports it (E3)
        seq = {(t["type"], t.get("service_id") or t["event_ids"][0]): t["seq"] for t in timeline}
        self.assertLess(seq[("event", "E2")], seq[("forecast", "svc-hotline")])
        self.assertLess(seq[("forecast", "svc-hotline")], seq[("event", "E3")])
        self.assertTrue(any(t["type"] == "incident" and t["event_ids"][0] == "E3" for t in timeline))
        self.assertTrue(all(t["time"] for t in timeline))

    def test_briefing_has_the_agreed_shape(self):
        self.assertEqual(self.client.get("/briefing").status_code, 409)
        self.load_all()
        briefing = self.client.get("/briefing").json()
        for key in ("generated_at", "source", "top_critical", "expected_impacts",
                    "unassigned_critical_tasks", "unverified", "decision_options"):
            self.assertIn(key, briefing)
        if not (importlib.util.find_spec("ai") and importlib.util.find_spec("ai.briefing")):
            self.assertEqual(briefing["source"], "fallback")
            self.assertEqual([c["event_ids"] for c in briefing["top_critical"]], [["E5"], ["E3"], ["E7"]])
            self.assertEqual(briefing["unassigned_critical_tasks"], 4)
            self.assertEqual(briefing["unverified"][0]["suspected_deepfake"], True)
            self.assertIn("svc-water-supply-d", [i["service_id"] for i in briefing["expected_impacts"]])
            self.assertTrue(briefing["decision_options"])

    def test_scenarios_can_be_listed_and_chosen(self):
        scenarios = self.client.get("/scenarios").json()
        self.assertIn("scenario-1020", [s["scenario_id"] for s in scenarios])
        self.assertTrue(next(s for s in scenarios if s["scenario_id"] == "scenario-1020")["active"])
        ok = self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-1020"})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(self.client.post("/scenario/start", params={"scenario_id": "nope"}).status_code, 404)

    def test_reset_clears_everything(self):
        self.load_all()
        self.client.post("/tasks", json={"title": "x"})
        self.client.post("/scenario/reset")
        state = self.client.get("/state").json()
        self.assertEqual((state["events"], state["tasks"], state["forecast"]), ([], [], []))
        self.assertEqual((state["timeline"], state["suggested_tasks"]), ([], []))


if __name__ == "__main__":
    unittest.main()
