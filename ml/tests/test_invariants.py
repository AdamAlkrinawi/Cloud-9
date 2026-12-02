"""Properties that must hold whatever the parameters are.

Run with:  python3 -m unittest discover -s ml/tests -t .
"""
import copy
import random
import unittest

from ml import Engine, scoring
from ml.eval.generator import generate
from ml.eval.metrics import run
from ml.run_scenario import replay


def scores(state):
    return {e["id"]: e["risk"]["score"] for e in state["events"]}


def groups(state):
    return sorted(sorted(i["event_ids"]) for i in state["incidents"])


class ScoreInvariants(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scenario, _, cls.base = replay()
        cls.base_scores = scores(cls.base)

    def changed(self, event_id, **changes):
        events = copy.deepcopy(self.scenario["events"])
        next(e for e in events if e["id"] == event_id).update(changes)
        return scores(run(self.scenario, events))[event_id]

    def test_higher_severity_never_lowers_the_score(self):
        for event in self.scenario["events"]:
            if event.get("severity_reported", 3) < 5:
                new = self.changed(event["id"], severity_reported=event.get("severity_reported", 3) + 1)
                self.assertGreaterEqual(new, self.base_scores[event["id"]], event["id"])

    def test_more_people_never_lowers_the_score(self):
        services = {s["id"]: s for s in self.scenario["services"]}
        for event in self.scenario["events"]:
            # a report without a number counts the residents of the services it hits
            people = scoring.people(event, services) or 500
            new = self.changed(event["id"], affected_population=people * 10)
            self.assertGreaterEqual(new, self.base_scores[event["id"]], event["id"])

    def test_verifying_a_report_never_lowers_its_score(self):
        for event in self.scenario["events"]:
            if not event["verified"]:
                new = self.changed(event["id"], verified=True)
                self.assertGreaterEqual(new, self.base_scores[event["id"]], event["id"])

    def test_scores_stay_between_0_and_100(self):
        for seed in range(40):
            for event in run(generate(seed))["events"]:
                self.assertTrue(0 <= event["risk"]["score"] <= 100)
                self.assertTrue(0 <= event["confidence"]["value"] <= 1)


class OrderInvariants(unittest.TestCase):
    def test_arrival_order_does_not_change_the_result(self):
        rng = random.Random(3)
        for seed in list(range(15)) + ["1020"]:
            scenario = replay()[0] if seed == "1020" else generate(seed)
            base = run(scenario)
            for _ in range(5):
                shuffled = scenario["events"][:]
                rng.shuffle(shuffled)
                other = run(scenario, shuffled)
                self.assertEqual(groups(other), groups(base), seed)
                for event_id, value in scores(base).items():
                    self.assertAlmostEqual(scores(other)[event_id], value, places=6, msg=str(seed))
                self.assertEqual(sorted(f["service_id"] for f in other["forecast"]),
                                 sorted(f["service_id"] for f in base["forecast"]), seed)


class GroupingRules(unittest.TestCase):
    def setUp(self):
        self.scenario = replay()[0]
        self.engine = Engine.from_scenario(self.scenario)

    def event(self, event_id, title, category, lat, lng, minute=20, **extra):
        return dict({"id": event_id, "timestamp": "2026-12-03T10:%02d:00+02:00" % minute,
                     "source": "field_team", "source_reliability": 0.8, "category": category,
                     "title": title, "location": {"lat": lat, "lng": lng},
                     "severity_reported": 4, "verified": True, "status": "new"}, **extra)

    def test_two_fires_across_town_are_two_incidents(self):
        self.engine.add_event(self.event("F1", "שריפה בבניין מגורים", "emergency", 31.271, 34.792))
        state = self.engine.add_event(self.event("F2", "שריפה בבניין מגורים", "emergency", 31.232, 34.785, 22,
                                                 source="police"))
        self.assertEqual(len(state["incidents"]), 2)

    def test_two_reports_of_one_fire_are_one_incident_and_duplicates(self):
        self.engine.add_event(self.event("F1", "שריפה בבניין מגורים", "emergency", 31.2710, 34.7920))
        state = self.engine.add_event(self.event("F2", "אש ועשן סמיך מבניין", "emergency", 31.2712, 34.7921, 21,
                                                 source="police"))
        self.assertEqual(len(state["incidents"]), 1)
        self.assertEqual(next(e for e in state["events"] if e["id"] == "F2")["duplicate_of"], ["F1"])

    def test_telecom_faults_across_town_are_one_incident(self):
        self.engine.add_event(self.event("N1", "תקלה ברשת התקשורת באזור", "communications", 31.271, 34.792))
        state = self.engine.add_event(self.event("N2", "נפילת רשת התקשורת במשרדי העירייה", "communications",
                                                 31.232, 34.785, 22, source="communications"))
        self.assertEqual(len(state["incidents"]), 1)

    def test_an_unrelated_report_far_away_changes_nothing(self):
        _, engine, before = replay()
        after = engine.add_event(self.event("X1", "עץ שנפל חוסם מדרכה", "infrastructure", 31.20, 34.70, 23,
                                            severity_reported=1))
        self.assertEqual([g for g in groups(after) if g != ["X1"]], groups(before))
        for event_id, value in scores(before).items():
            self.assertAlmostEqual(scores(after)[event_id], value, places=6)


if __name__ == "__main__":
    unittest.main()
