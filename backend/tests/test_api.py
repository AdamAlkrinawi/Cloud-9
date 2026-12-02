"""Run from the repository root:  python -m unittest discover -s backend/tests -t ."""
import asyncio
import json
import os
import unittest
from pathlib import Path

os.environ["CLOUD9_AI"] = "off"     # no language model in tests: the fallback paths are tested here
os.environ["CLOUD9_RADIO_SIM"] = "off"   # no simulated radio: the tests send the messages themselves

from fastapi.testclient import TestClient

from backend.assistant import Assistant, state_key
from backend.main import app, store

EVENTS = {e["id"]: e for e in store.scenario["events"]}
SALVO_FILE = Path(__file__).parents[2] / "ml" / "tests" / "missile_salvo.json"


class Api(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        # every test starts from the 10:20 city, even if a test before it switched city and failed
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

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
        # 5 critical suggestions nobody approved yet + this task, which has no resource
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 6)

        assigned = self.client.patch("/tasks/" + task["id"], json={"resource_id": "res-generator-d"}).json()
        self.assertEqual(assigned["status"], "assigned")
        resources = {r["id"]: r for r in self.client.get("/resources").json()}
        self.assertEqual(resources["res-generator-d"]["status"], "assigned")
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 5)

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
        self.assertEqual(self.client.get("/state").json()["summary"]["unassigned_critical_tasks"], 5)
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
        self.assertEqual(state["summary"]["unassigned_critical_tasks"], 4)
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
        self.assertEqual(briefing["source"], "fallback")
        self.assertNotIn("pending", briefing)          # the model is off, nothing is being written
        self.assertEqual([c["event_ids"] for c in briefing["top_critical"]], [["E5"], ["E2"], ["E3"]])
        self.assertEqual(briefing["unassigned_critical_tasks"], 5)
        self.assertEqual(briefing["unverified"][0]["suspected_deepfake"], True)
        self.assertIn("svc-water-supply-d", [i["service_id"] for i in briefing["expected_impacts"]])
        self.assertTrue(briefing["decision_options"])
        # the challenge's own sentence: critical events now, services hit within the hour, tasks
        self.assertEqual(briefing["headline"], "3 אירועים קריטיים כרגע (E5, E2, E3). 2 שירותים צפויים "
                         "להיפגע בשעה הקרובה (אספקת מים — שכונה ד׳, מערכת הודעות לתושבים). "
                         "5 משימות קריטיות עדיין ללא גורם מטפל.")

    def test_every_link_says_why_in_the_models_own_numbers(self):
        self.load_all()
        state = self.client.get("/state").json()
        self.assertEqual(state["models"]["link"]["model"], "logistic regression")
        incident = next(i for i in state["incidents"] if "E2" in i["event_ids"])
        link = next(l for l in incident["links"] if {l["a"], l["b"]} == {"E2", "E3"})
        self.assertEqual(link["scorer"], "model")
        self.assertGreaterEqual(link["score"], link["threshold"])
        self.assertTrue(link["why"] and link["evidence"]["services"])
        self.assertTrue(all(k["score"] < k["threshold"] for k in incident["kept_apart"]))

    def test_a_report_is_forwarded_to_the_body_that_handles_it_which_picks_its_unit(self):
        self.load_all()
        state = self.client.get("/state").json()
        self.assertIn("police", [a["id"] for a in state["agencies"]])
        suggestion = next(s for s in state["suggested_tasks"] if s["id"].startswith("evacuate:"))
        self.assertEqual(suggestion["agency"], {"id": "police", "name": "משטרה"})
        task = self.client.post("/tasks", json={"suggestion_id": suggestion["id"], "forward": True}).json()
        self.assertEqual((task["forward"]["agency"], task["forward"]["ack"], task["resource_id"]), ("משטרה", None, None))
        self.assertNotIn(suggestion["id"], [s["id"] for s in self.client.get("/state").json()["suggested_tasks"]])
        # the police answers (its dispatch system; in the demo the simulated world): which unit goes
        answer = self.client.post("/tasks/{}/acknowledge".format(task["id"]), json={
            "unit_id": "res-security-1", "text": "מוקד המשטרה: קיבלנו. סיור יוצא.", "timestamp": "2026-12-03T10:30:00+02:00"})
        self.assertEqual(answer.status_code, 200)
        task = answer.json()
        self.assertEqual((task["resource_id"], task["status"]), ("res-security-1", "assigned"))
        self.assertEqual(task["forward"]["ack"]["unit_id"], "res-security-1")
        # a task the commander did not forward has nobody to answer for it
        own = self.client.post("/tasks", json={"title": "בדיקה"}).json()
        self.assertEqual(self.client.post("/tasks/{}/acknowledge".format(own["id"]), json={}).status_code, 409)

    def test_a_power_attack_goes_to_the_bodies_in_charge_and_the_ml_forecasts_what_fails_next(self):
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-missiles"})
        def report(i, minute, source, category, title, severity, area=None, lat=None, lng=None, services=None):
            event = {"id": "P{}".format(i), "timestamp": "2026-12-02T21:{}:00+02:00".format(minute), "source": source,
                     "source_reliability": 0.85, "category": category, "title": title, "verified": source != "municipal_hotline",
                     "status": "new", "severity_reported": severity}
            if area:
                event["location"] = {"lat": lat, "lng": lng, "area": area}
            if services:
                event["affected_services"] = services
            return event
        for event in (       # in the words of the 3D simulator's reports (frontend/src/simulator/missilereports.js)
            report(1, 33, "gsoc", "cyber", "חשד למתקפת סייבר על מערכת הבקרה של חברת החשמל: פקודות ניתוק לא מורשות לתחנות המשנה", 5,
                   services=["svc-power-scada"]),
            report(2, 34, "infrastructure", "infrastructure", "הפסקת חשמל רחבה במזרח העיר: תחנות המשנה מנותקות, כ-100 אלף תושבים בלי חשמל", 5,
                   "רמות", 31.25904, 34.81286, ["svc-power-sub-d", "svc-power-sub-n"]),
            report(3, 35, "municipal_hotline", "emergency", "אין חשמל בשכונה ב, אנשים תקועים במעליות", 3, "שכונה ב", 31.2553, 34.7921),
            report(4, 36, "municipal_hotline", "infrastructure", "אין חשמל ברמות, הרמזורים כבויים", 3, "רמות", 31.2710, 34.8115),
            report(5, 37, "infrastructure", "infrastructure", "סורוקה עברה לגנרטורים: פעילות חירום בלבד", 4, "סורוקה", 31.25822, 34.80207,
                   ["svc-soroka"]),
        ):
            self.assertEqual(self.client.post("/events", json=event).status_code, 201)
        state = self.client.get("/state").json()
        to = {s["id"].split(":")[0]: (s["agency"] or {}).get("id") for s in state["suggested_tasks"]}
        self.assertEqual(to["cyber-power"], "cyber")          # the national cyber directorate, not the city's IT team
        self.assertNotIn("contain-cyber", to)
        self.assertEqual(to["hospital-power"], "iec")
        self.assertEqual((to["elevator-rescue"], to["dark-junctions"]), ("fire", "police"))
        self.assertEqual(to["blackout-guidance"], "spokesperson")
        # what is expected next, from the dependencies (nobody reported it)
        soon = {f["service_id"]: f["within_minutes"] for f in state["forecast"]}
        for service_id in ("svc-water-supply-d", "svc-public-alerts", "svc-cellular"):
            self.assertLessEqual(soon[service_id], 60, service_id)
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_the_debrief_times_the_response_from_the_timeline(self):
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-missiles"})
        for event in json.loads(SALVO_FILE.read_text(encoding="utf-8"))["events"]:
            self.client.post("/events", json=event)
        state = self.client.get("/state").json()
        collapse = next(s for s in state["suggested_tasks"] if s["id"].startswith("rescue-collapse:"))
        task = self.client.post("/tasks", json={"suggestion_id": collapse["id"], "forward": True}).json()
        self.client.post("/tasks/{}/acknowledge".format(task["id"]), json={
            "unit_id": "res-rescue-hfc", "text": "פיקוד העורף: יוצאים", "timestamp": "2026-12-02T21:40:00+02:00"})
        debrief = self.client.get("/debrief").json()
        row = next(r for r in debrief["incidents"] if r["incident_id"] == collapse["id"].split(":")[1])
        self.assertEqual(row["forwarded_to"], ["פיקוד העורף"])
        self.assertEqual(row["minutes_to_answer"], 8.0)        # first call 21:32, the answer 21:40
        self.assertGreater(debrief["counts"]["reports"], 10)
        self.assertTrue(any("לא הועברו" in x for x in debrief["lessons"]))     # the other sites were never forwarded
        one = self.client.get("/debrief", params={"incident_id": row["incident_id"]}).json()
        self.assertEqual([r["incident_id"] for r in one["incidents"]], [row["incident_id"]])
        self.assertEqual(self.client.get("/debrief", params={"incident_id": "nope"}).status_code, 404)
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_scenarios_can_be_listed_and_chosen(self):
        scenarios = self.client.get("/scenarios").json()
        self.assertIn("scenario-1020", [s["scenario_id"] for s in scenarios])
        self.assertTrue(next(s for s in scenarios if s["scenario_id"] == "scenario-1020")["active"])
        missiles = next(s for s in scenarios if s["scenario_id"] == "scenario-missiles")
        self.assertEqual((missiles["driven_by"], missiles["events"]), ("simulator", 0))   # the console opens the simulator
        ok = self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-1020"})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(self.client.post("/scenario/start", params={"scenario_id": "nope"}).status_code, 404)

    def test_the_simulator_sets_the_pace_of_the_simulated_world(self):
        from backend.main import world
        before = world.speed
        try:
            reset = self.client.post("/scenario/reset", params={"scenario_id": "scenario-missiles", "speed": 30}).json()
            self.assertEqual(reset["speed"], 30)
            self.assertEqual(self.client.get("/scenario/status").json()["speed"], 30)
            # the simulator's HUD changed the speed: units, radio and the bodies' answers follow
            self.assertEqual(self.client.post("/scenario/speed", params={"speed": 10}).json(), {"speed": 10})
            self.assertEqual(self.client.get("/scenario/status").json()["speed"], 10)
            # a reset without a pace keeps the one the world has
            self.assertEqual(self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"}).json()["speed"], 10)
            for bad in (0, -5, 500):
                self.assertEqual(self.client.post("/scenario/speed", params={"speed": bad}).status_code, 422)
            self.assertEqual(self.client.post("/scenario/speed").status_code, 422)
        finally:
            world.speed = before

    def test_advice_without_a_model_gives_the_procedures(self):
        self.assertEqual(self.client.get("/incidents/INC-E1/advice").status_code, 409)
        self.load_all()
        incident = next(i for i in self.client.get("/clusters").json() if "E2" in i["event_ids"])
        advice = self.client.get("/incidents/{}/advice".format(incident["id"])).json()
        self.assertEqual(advice["source"], "procedures")
        self.assertIn("PB-01", [p["doc_id"] for p in advice["procedures"]])
        first = advice["options"][0]                    # what to do now: the system's own task, by the procedure
        self.assertTrue(first["procedure"] and first["steps"])
        self.assertIn(first["suggestion_id"], [s["id"] for s in self.client.get("/tasks/suggested").json()])
        self.assertEqual(advice["summary"], first["title"])
        self.assertEqual(self.client.get("/incidents/nope/advice").status_code, 404)

    def test_ask_without_a_model_says_so(self):
        self.assertEqual(self.client.post("/ask", json={"question": "מה דחוף?"}).status_code, 409)
        self.load_all()
        result = self.client.post("/ask", json={"question": "מה דחוף?"}).json()
        self.assertEqual(result["source"], "none")
        self.assertEqual(self.client.post("/ask", json={"question": ""}).status_code, 422)

    def test_quake_city_can_be_loaded_without_its_events(self):
        scenario = self.client.get("/scenarios/scenario-quake").json()
        self.assertEqual(scenario["city"]["name"], "באר שבע")
        self.assertEqual(self.client.get("/scenarios/nope").status_code, 404)
        reset = self.client.post("/scenario/reset", params={"scenario_id": "scenario-quake"}).json()
        self.assertEqual(reset["scenario_id"], "scenario-quake")
        state = self.client.get("/state").json()
        self.assertEqual(state["events"], [])
        self.assertIn("svc-soroka", [s["id"] for s in state["services"]])
        self.assertEqual(state["city"]["map"], "maps/beersheva.json")   # draw the real map
        for event in scenario["events"]:                       # as the 3D simulator sends them
            self.assertEqual(self.client.post("/events", json=event).status_code, 201)
        state = self.client.get("/state").json()
        self.assertEqual((state["summary"]["events"], state["summary"]["incidents"]), (13, 9))
        rules = {s["id"]: s["suggested_resource_id"] for s in state["suggested_tasks"]}
        self.assertEqual(rules["rescue-collapse:INC-Q2"], "res-rescue-hfc")
        # one rescue unit, two collapsed buildings: Sami Shamoon waits for the commander's decision
        self.assertIsNone(rules["rescue-collapse:INC-Q13"])
        self.assertEqual(rules["fire-gas:INC-Q5"], "res-fire-1")
        self.assertEqual(rules["mass-casualty:INC-Q9"], "res-mda-2")      # the team next to Soroka
        self.assertEqual(rules["generator-pump-d:svc-water-pump-d"], "res-generator-d")   # forecast only
        self.assertEqual(rules["hotline-backup:svc-hotline"], "res-backup-hotline")
        # life first: the one spokesperson gives the aftershock guidance (people's safety); the fake post waits
        self.assertEqual(rules["quake-public-guidance:INC-Q1"], "res-spokesperson")
        self.assertIsNone(next(v for k, v in rules.items() if k.startswith("deny-fake:")))
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_missile_city_turns_a_salvo_into_tasks_per_site(self):
        scenario = self.client.get("/scenarios/scenario-missiles").json()
        self.assertEqual((scenario["driven_by"], scenario["events"]), ("simulator", []))   # the simulator writes them
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-missiles"})
        salvo = json.loads(SALVO_FILE.read_text(encoding="utf-8"))["events"]
        for event in salvo:                                     # as the 3D simulator sends them
            self.assertEqual(self.client.post("/events", json=event).status_code, 201)
        state = self.client.get("/state").json()
        incident = {e["id"]: e["incident_id"] for e in state["events"]}
        rules = {s["id"]: s["suggested_resource_id"] for s in state["suggested_tasks"]}
        # the alert: people go into the protected space; nobody is sent to evacuate the city
        self.assertEqual(rules["shelter-guidance:" + incident["M1"]], "res-spokesperson")
        self.assertNotIn("evacuate:" + incident["M1"], rules)
        # a submunition that did not explode: close the street and call the sapper, not a general evacuation
        self.assertIn(rules["uxo-sapper:" + incident["M8"]], ("res-police-1", "res-police-2", "res-mgb-1"))
        self.assertNotIn("evacuate:" + incident["M8"], rules)
        # each impact site gets its own forces
        self.assertEqual(rules["rescue-collapse:" + incident["M4"]], "res-rescue-hfc")
        self.assertEqual(rules["fire-gas:" + incident["M5"]], "res-fire-1")
        for site in ("M4", "M5"):
            self.assertIn("impact-perimeter:" + incident[site], rules)
            self.assertIn("mass-casualty:" + incident[site], rules)
        self.assertEqual(rules["debris-check:" + incident["M7"]][:9], "res-field")
        # a fall in open ground with nobody hurt: no rescue, no MDA ("אין נפגעים" is not a casualty report); it fell
        # 385 m from Ramot's water facility, so the water utility is asked to check it (distance, not AI)
        self.assertEqual([r.split(":")[0] for r in rules if r.endswith(":" + incident["M10"])], ["site-check-water"])
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_a_sent_unit_drives_reports_and_waits_for_the_commander_at_the_scene(self):
        self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-quake"})
        task = self.client.post("/tasks", json={"suggestion_id": "rescue-collapse:INC-Q2",
                                                "resource_id": "res-rescue-hfc"}).json()
        field = task["field"]
        self.assertEqual((field["unit_id"], field["phase"]), ("res-rescue-hfc", "dispatched"))
        self.assertTrue(field["on_streets"])                     # along real Beer Sheva streets
        self.assertGreater(len(field["route"]), 2)
        self.assertEqual(field["route"][0], [field["from"]["lat"], field["from"]["lng"]])
        self.assertIn(field["to"]["event_id"], ["Q2", "Q3", "Q4"])
        self.assertGreaterEqual(field["eta_minutes"], 1)

        # "on the way" over the radio: classified (rules, no model in tests) and applied at once
        report = self.client.post("/field-reports", json={
            "text": "פלוגת חילוץ — פיקוד העורף: קיבלנו, יוצאים, זמן הגעה משוער 4 דקות"}).json()
        self.assertEqual(report["status"], "applied")
        self.assertEqual((report["classification"]["task_id"], report["classification"]["phase"]),
                         (task["id"], "en_route"))
        state = self.client.get("/state").json()
        moving = next(t for t in state["tasks"] if t["id"] == task["id"])["field"]
        self.assertEqual(moving["phase"], "en_route")
        self.assertEqual(moving["eta_reported"], 4)
        self.assertNotIn("trip", moving)                         # no timer of our own: it moves when it reports
        self.assertEqual(state["summary"]["units_en_route"], ["res-rescue-hfc"])

        # its tracking device reports a position halfway along its route: the minutes left follow from it
        mid = field["route"][len(field["route"]) // 2]
        unit = self.client.post("/units/res-rescue-hfc/position", json={"lat": mid[0], "lng": mid[1]}).json()
        self.assertEqual((unit["position"]["lat"], unit["position"]["lng"]), tuple(mid))
        halfway = next(t for t in self.client.get("/state").json()["tasks"] if t["id"] == task["id"])["field"]
        self.assertLess(halfway["remaining_km"], field["distance_km"])
        self.assertLess(halfway["eta_left_minutes"], field["eta_minutes"])
        self.assertEqual(self.client.post("/units/nope/position", json={"lat": 31.2, "lng": 34.8}).status_code, 404)
        # the latest time known is the latest stamp received; a position stamped later moves it forward
        before = self.client.get("/state").json()["clock"]["latest"]
        self.assertEqual(before, max(e["timestamp"] for e in self.client.get("/events").json()))
        self.client.post("/units/res-rescue-hfc/position", json={"lat": mid[0], "lng": mid[1], "timestamp": "2026-12-03T11:50:00+02:00"})
        self.assertEqual(self.client.get("/state").json()["clock"]["latest"], "2026-12-03T11:50:00+02:00")
        self.assertEqual(self.client.post("/units/res-rescue-hfc/position", json={"lat": 1, "lng": 1, "timestamp": "yesterday"}).status_code, 422)

        # "arrived": not applied to the task until the commander confirms
        self.client.post("/field-reports", json={"text": "פיקוד העורף: הגענו לשכונה ב׳"})
        state = self.client.get("/state").json()
        self.assertEqual(state["summary"]["arrivals_to_confirm"], [task["id"]])
        self.assertEqual(next(t for t in state["tasks"] if t["id"] == task["id"])["status"], "assigned")

        self.assertEqual(self.client.post("/tasks/{}/arrival".format(task["id"]), json={"confirmed": False}).json()
                         ["field"]["phase"], "en_route")             # not there yet: still on its way
        self.client.post("/field-reports", json={"text": "פלוגת החילוץ הגיעה לאתר"})
        done = self.client.post("/tasks/{}/arrival".format(task["id"]), json={"confirmed": True}).json()
        self.assertEqual((done["field"]["phase"], done["status"]), ("on_scene", "in_progress"))
        unit = next(r for r in self.client.get("/state").json()["resources"] if r["id"] == "res-rescue-hfc")
        self.assertEqual(unit["status"], "in_use")
        self.assertEqual(self.client.post("/tasks/{}/arrival".format(task["id"]), json={}).status_code, 409)
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_the_nearest_unit_is_where_it_last_reported_not_its_base(self):
        self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-quake"})
        pick = lambda: next(s for s in self.client.get("/tasks/suggested").json() if s["id"] == "mass-casualty:INC-Q9")["suggested_resource_id"]
        self.assertEqual(pick(), "res-mda-2")                       # based next to Soroka
        self.client.post("/units/res-mda-2/position", json={"lat": 31.2368, "lng": 34.7672})   # now across town
        self.assertNotEqual(pick(), "res-mda-2")
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_a_unit_that_does_not_drive_gets_no_trip(self):
        self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-quake"})
        task = self.client.post("/tasks", json={"suggestion_id": "quake-public-guidance:INC-Q1",
                                                "resource_id": "res-spokesperson"}).json()
        self.assertEqual(task["status"], "assigned")
        self.assertNotIn("field", task)                 # the spokesperson has no place to drive from
        engineer = self.client.post("/tasks", json={"suggestion_id": "engineer-check:INC-Q12",
                                                    "resource_id": "res-engineer"}).json()
        self.assertEqual(engineer["field"]["phase"], "dispatched")   # the engineer drives to the school
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_a_radio_message_nobody_can_place_waits_for_the_commander(self):
        self.client.post("/scenario/start", params={"speed": 0, "scenario_id": "scenario-quake"})
        first = self.client.post("/tasks", json={"suggestion_id": "rescue-collapse:INC-Q2",
                                                 "resource_id": "res-rescue-hfc"}).json()
        second = self.client.post("/tasks", json={"suggestion_id": "mass-casualty:INC-Q9",
                                                  "resource_id": "res-mda-2"}).json()
        report = self.client.post("/field-reports", json={"text": "הגענו, יש פה הרבה עשן"}).json()
        self.assertEqual(report["status"], "needs_review")      # which of the two units? not said
        self.assertEqual(self.client.get("/state").json()["summary"]["reports_to_classify"], [report["id"]])
        classified = self.client.post("/field-reports/{}/classify".format(report["id"]),
                                      json={"task_id": second["id"], "phase": "arrived"}).json()
        self.assertEqual(classified["status"], "classified")
        state = self.client.get("/state").json()
        self.assertEqual(state["summary"]["arrivals_to_confirm"], [second["id"]])
        self.assertEqual(state["summary"]["reports_to_classify"], [])
        self.assertEqual(next(t for t in state["tasks"] if t["id"] == first["id"])["field"]["phase"], "dispatched")
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_reset_clears_everything(self):
        self.load_all()
        self.client.post("/tasks", json={"title": "x"})
        self.client.post("/scenario/reset")
        state = self.client.get("/state").json()
        self.assertEqual((state["events"], state["tasks"], state["forecast"]), ([], [], []))
        self.assertEqual((state["timeline"], state["suggested_tasks"]), ([], []))


class TwoFutures(unittest.TestCase):
    """POST /plan: the next hour as things stand and with the backup units placed by the ML (ml/plan.py)."""

    def setUp(self):
        self.client = TestClient(app)
        self.client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})

    def test_no_plan_before_any_report(self):
        self.assertEqual(self.client.post("/plan", json={}).status_code, 409)

    def test_the_plan_and_both_futures(self):
        self.client.post("/scenario/start", params={"speed": 0})
        body = self.client.post("/plan", json={}).json()
        without, with_plan = body["futures"]["without"], body["futures"]["with"]
        self.assertEqual(len(without["curve"]), body["horizon_minutes"] + 1)
        self.assertLess(with_plan["harm"], without["harm"])
        placed = {a["unit_id"]: a for a in body["plan"]["assignments"]}
        self.assertEqual(placed["res-generator-d"]["service_id"], "svc-water-pump-d")
        self.assertIn("act_within_minutes", placed["res-generator-d"])
        self.assertIsNotNone(body["playbook"])          # the playbook's own placement, judged the same way
        self.assertEqual(body["summary"]["source"], "rule")   # the plan in one plain sentence, at once
        # computes only: nothing was sent
        self.assertEqual(self.client.get("/tasks").json(), [])

    def test_a_unit_left_out(self):
        self.client.post("/scenario/start", params={"speed": 0})
        full = self.client.post("/plan", json={}).json()
        body = self.client.post("/plan", json={"exclude": ["res-generator-d"]}).json()
        self.assertNotIn("res-generator-d", [a["unit_id"] for a in body["plan"]["assignments"]])
        self.assertGreaterEqual(body["plan"]["harm"], full["plan"]["harm"])
        self.assertEqual(self.client.post("/plan", json={"exclude": ["res-nope"]}).status_code, 404)

    def test_the_sentence_without_the_model_says_the_numbers(self):
        self.client.post("/scenario/start", params={"speed": 0})
        body = self.client.post("/plan/explain", json={"exclude": ["res-generator-d"]}).json()
        self.assertEqual(body["source"], "rule")
        self.assertIn("גנרטור", body["sentence"])


class AgencyAnswers(unittest.TestCase):
    """The simulated world answers a forwarded report as the body's dispatch system would (backend/field.py)."""

    def test_the_body_sends_its_free_unit_or_queues_the_report_until_one_is_free(self):
        from backend import field
        from backend.store import Store
        from backend.world import WorldClock
        store = Store()
        for event in store.scenario["events"]:
            store.add_event(event)
        evacuate = next(s for s in store.suggestions() if s["id"].startswith("evacuate:"))
        first = store.create_task({"suggestion_id": evacuate["id"], "forward": True})
        second = store.create_task({"title": "סיור נוסף בכיכר", "event_ids": evacuate["event_ids"], "forward": True,
                                    "agency_id": "police"})

        async def run(steps):
            async def announce(reason):
                pass
            radio = field.RadioSim(store, field.FieldDesk(store, None, announce), WorldClock(), enabled=True)
            wait, field.ANSWER_AFTER_WORLD_S = field.ANSWER_AFTER_WORLD_S, 0
            try:
                for step in steps:
                    step()
                    radio.sync()
                    await asyncio.sleep(0.05)
            finally:
                field.ANSWER_AFTER_WORLD_S = wait
                radio.reset()

        asyncio.run(run([lambda: None]))
        # one patrol in the city: the first report gets it, the second waits in the police queue
        self.assertEqual(store.tasks[first["id"]]["resource_id"], "res-security-1")
        self.assertIn("מוקד המשטרה", store.tasks[first["id"]]["forward"]["ack"]["text"])
        self.assertIsNone(store.tasks[second["id"]]["resource_id"])
        self.assertIn("אין כרגע יחידה פנויה", store.tasks[second["id"]]["forward"]["ack"]["text"])
        # the patrol finishes: the police sends it to the report in its queue
        asyncio.run(run([lambda: store.update_task(first["id"], {"status": "done"})]))
        self.assertEqual(store.tasks[second["id"]]["resource_id"], "res-security-1")


class WorldPace(unittest.TestCase):
    """The simulated world's waits are in its own time: they follow the pace the simulator set (backend/field.py)."""

    def test_the_radio_and_the_bodies_wait_in_the_worlds_time(self):
        from backend import field
        from backend.store import Store
        from backend.world import WorldClock
        store = Store()
        radio = field.RadioSim(store, field.FieldDesk(store, None, None), WorldClock(speed=30), enabled=False)
        self.assertAlmostEqual(radio._real_s(field.DEPART_AFTER_WORLD_S), 2.0)    # a world minute at x30
        self.assertAlmostEqual(radio._real_s(field.ANSWER_AFTER_WORLD_S), 1.5)
        radio.world.speed = 5                                                       # a slow world still moves
        self.assertEqual(radio._real_s(field.DEPART_AFTER_WORLD_S), field.LONGEST_WAIT_S)


class BackgroundAssistant(unittest.TestCase):
    """The worker writes the briefing in the background and only serves it for its own state."""

    def test_briefing_is_written_once_per_state_and_announced(self):
        state = {"events": [{"id": "E1"}], "incidents": [], "timeline": [], "n": 1}
        calls, announced = [], []

        async def announce(reason):
            announced.append(reason)

        async def scenario():
            assistant = Assistant(lambda: state, announce, enabled=True)
            assistant._load = lambda module, name: (lambda s: calls.append(s) or {"source": "ai", "n": s["n"]}) \
                if module == "ai.briefing" else None
            assistant.available = lambda: True
            for _ in range(3):                      # a burst of changes = one briefing
                assistant.changed()
            await asyncio.sleep(0.4)
            self.assertEqual(len(calls), 1)
            self.assertEqual(assistant.briefing_for(state), {"source": "ai", "n": 1})
            state["n"] = 2                          # the picture changed: the old text is not served
            self.assertIsNone(assistant.briefing_for(state))
            state["timeline"] = ["more"]            # the timeline alone does not count as a change
            self.assertEqual(state_key(state), state_key(dict(state, timeline=[])))
            assistant._worker.cancel()

        import backend.assistant as module
        module.DEBOUNCE_S = 0.05
        asyncio.run(scenario())
        self.assertEqual(announced, ["briefing"])

    def test_the_ais_blind_pick_is_kept_when_its_explanation_failed(self):
        from backend.store import Store
        store = Store()
        store.reset("scenario-1020")
        for event in sorted(store.scenario["events"], key=lambda e: e["timestamp"]):
            store.add_event(event)
        state = store.state()
        choice = {"suggestion_id": "contain-cyber:INC-E1", "title": "בידוד", "agrees": False, "reason": ""}

        async def announce(reason):
            pass

        async def scenario():
            assistant = Assistant(lambda: state, announce, enabled=True)
            failed = {"source": "procedures", "error": "the recommendation failed the checks: number not in the state",
                      "options": [{"suggestion_id": "hotline-backup:svc-hotline"}], "ai_choice": choice}
            assistant._load = lambda module, name: (lambda s, i, **kw: failed) if module == "ai.advice" else None
            await assistant.advise("INC-E1", state)
            status = assistant.status(state)
            self.assertEqual(status["ai_choices"], {"INC-E1": choice})      # the inbox can say "the AI disagrees"
            self.assertEqual(status["picks"], {})                           # a fallback is not cached as advice
            self.assertEqual(assistant.quality()["own_choice"], {"agree": 0, "disagree": 1})
        asyncio.run(scenario())

    def test_the_ais_own_pick_comes_after_the_explanation_and_reaches_the_card(self):
        from backend.store import Store
        store = Store()
        store.reset("scenario-1020")
        for event in sorted(store.scenario["events"], key=lambda e: e["timestamp"]):
            store.add_event(event)
        state = store.state()
        explained = {"source": "ai", "options": [{"suggestion_id": "hotline-backup:svc-hotline", "why": "המוקד מושבת (E3)."}],
                     "ai_choice": None}
        own = {"suggestion_id": "hotline-backup:svc-hotline", "title": "מוקד", "agrees": True, "reason": "התושבים לא מגיעים למוקד (E3)."}
        asked, announced = [], []

        async def announce(reason):
            announced.append(reason)

        def build(s, i, **kw):
            asked.append(kw)
            return explained

        def pick(s, i):
            return {"incident_id": i, "ai_choice": own, "checks": {"sentences": 2, "replaced_or_dropped": ["generic: בעיה קריטית"]}}

        async def scenario():
            assistant = Assistant(lambda: state, announce, enabled=True)
            assistant._load = lambda module, name: {"build_advice": build, "blind_pick": pick}.get(name) if module == "ai.advice" else None
            first = await assistant.advise("INC-E1", state)
            self.assertEqual(asked, [{"blind": False}])          # the explanation the commander waits for: no slow pick
            self.assertIsNone(first["ai_choice"])
            self.assertEqual(await assistant.second_opinion("INC-E1", state), own)
            self.assertEqual(announced, ["choice"])
            self.assertEqual(assistant.status(state)["ai_choices"], {"INC-E1": own})          # the inbox and the card
            self.assertEqual((await assistant.advise("INC-E1", state))["ai_choice"], own)     # and the advice served now
            q = assistant.quality()
            self.assertEqual((q["own_choice"], q["sentences_checked"], q["sentences_rejected"]), ({"agree": 1, "disagree": 0}, 2, 1))
            self.assertEqual(await assistant.second_opinion("INC-E1", state), own)            # once per version of the facts
            self.assertEqual(announced, ["choice"])
        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()


class BriefingContract(unittest.TestCase):
    """The AI team's schema (ai/knowledge_base/templates/briefing.schema.json) holds for every briefing,
    on the fields it defines. The extra fields documented in docs/integration.md (headline, model, ...) are
    not part of that schema."""

    def test_fallback_and_ai_briefing_follow_the_ai_teams_schema(self):
        from pathlib import Path
        from jsonschema import Draft202012Validator
        from ai.briefing import build_briefing
        from backend.briefing import build_fallback
        root = Path(__file__).resolve().parents[2]
        schema = json.loads((root / "ai/knowledge_base/templates/briefing.schema.json").read_text(encoding="utf-8"))
        validator = Draft202012Validator(schema)
        for name in ("state.json", "state-after-task-done.json"):
            state = json.loads((root / "docs/examples" / name).read_text(encoding="utf-8"))
            fallback = build_fallback(state)

            def fake(messages, schema_):
                return {"headline": "3 אירועים קריטיים (E5, E2, E3). מומלץ לאשר את הבידוד (E2)."}
            written = build_briefing(state, llm=fake)
            for briefing in (fallback, written):
                contract = {k: v for k, v in briefing.items() if k in schema["properties"]}
                errors = [e.message for e in validator.iter_errors(dict(contract, source="ai"))]
                self.assertEqual(errors, [], name)
