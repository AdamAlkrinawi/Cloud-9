"""The scoring of ai/eval_advice.py (how often the AI's first action is wrong), with a fake model: no Ollama.

Run from the repository root:  python3 -m unittest discover -s ai/tests -t .
"""
import json
import re
import unittest
from pathlib import Path

from ai import eval_advice as ev
from backend.store import Store

PLAYBOOK = Path(__file__).resolve().parents[2] / "backend" / "playbook.json"


def state_of(scenario_id):
    store = Store()
    store.reset(scenario_id)
    for event in sorted(store.scenario["events"], key=lambda e: e["timestamp"]):
        store.add_event(event)
    return store.state()


class Policy(unittest.TestCase):
    def test_every_playbook_rule_has_one_place_in_the_policy(self):
        rules = {r["id"] for r in json.loads(PLAYBOOK.read_text(encoding="utf-8"))["rules"]}
        table = [rule for rule, _, _ in ev.LIFE_FIRST]
        self.assertEqual(len(table), len(set(table)))                    # no rule twice
        self.assertEqual(sorted(rules - set(table)), [])                 # a new rule needs a place, and a reason
        self.assertTrue(all(kind in ("life", "lifeline", "other") and why for _, kind, why in ev.LIFE_FIRST))

    def test_gold_is_the_most_life_critical_prepared_task(self):
        square = ["evacuate:INC-E4", "deny-fake:INC-E4", "crowd-control:INC-E4"]
        self.assertEqual(ev.judge(square, "evacuate:INC-E4"), {"gold": "evacuate:INC-E4", "gold_kind": "life",
                                                               "right": True, "mistake": None, "unsafe_possible": True})
        self.assertEqual(ev.judge(square, "deny-fake:INC-E4")["mistake"], "unsafe")     # team to A, needed at B
        self.assertEqual(ev.judge(square, "crowd-control:INC-E4")["mistake"], "lower_life_task")
        self.assertEqual(ev.judge(square, None)["mistake"], "no_task")
        cyber = ["contain-cyber:INC-E1", "hotline-backup:svc-hotline", "network-check:INC-E1"]
        self.assertEqual(ev.judge(cyber, "contain-cyber:INC-E1")["mistake"], "lower_task")  # nobody in danger: not unsafe
        self.assertFalse(ev.judge(cyber, None)["unsafe_possible"])
        self.assertFalse(ev.judge(["rescue-collapse:INC-M2", "mass-casualty:INC-M2"], None)["unsafe_possible"])
        with self.assertRaises(KeyError):
            ev.judge(["a-new-rule:INC-X"], None)                         # no place in the table: no gold, no guess

    def test_an_open_question_decided_the_other_way_moves_the_gold(self):
        school = ["fire-gas:INC-M3", "mass-casualty:INC-M3", "impact-perimeter:INC-M3"]
        self.assertEqual(ev.judge(school, None)["gold"], "mass-casualty:INC-M3")
        self.assertTrue(ev.judge(school, "fire-gas:INC-M3", ev.policy([("fire-gas", "mass-casualty", None)]))["right"])
        as_life = ev.policy([("blackout-guidance", "hospital-power", "life")])
        blackout = ["generator-pump-d:svc-water-pump-d", "blackout-guidance:INC-Q7"]
        self.assertEqual(ev.judge(blackout, "generator-pump-d:svc-water-pump-d", as_life)["mistake"], "unsafe")
        self.assertEqual(len(as_life), len(ev.LIFE_FIRST))
        services = ev.policy(kinds={"hotline-backup": "life"})
        cyber = ["contain-cyber:INC-E1", "hotline-backup:svc-hotline", "network-check:INC-E1"]
        self.assertEqual(ev.judge(cyber, "network-check:INC-E1", services)["mistake"], "unsafe")
        self.assertTrue(ev.judge(["rescue-collapse:INC-Q13"], None, unit_missing=["rescue-collapse:INC-Q13"])["right"])


class Scoring(unittest.TestCase):
    """The whole path, build_advice and its checks included, with a fake model that answers per incident."""

    @classmethod
    def setUpClass(cls):
        cls.case = ev.case_of("scenario-1020", state_of("scenario-1020"))
        answers = {        # keyed by a task id that only that incident's FACTS contain
            "evacuate:INC-E4": {"do_now": "לאמת את ההקלטה מול הדוברות", "why": "חשד להקלטה מזויפת בשם ראש העיר (E7).",
                                "task_id": "deny-fake:INC-E4"},
            "contain-cyber:INC-E1": {"do_now": "להעביר את המוקד לקווים חלופיים", "why": "יש 98765 שיחות שנופלות (E3).",
                                     "task_id": "hotline-backup:svc-hotline"},
            "generator-pump-d:svc-water-pump-d": {"do_now": "להציב 4321 גנרטורים ליד המשאבה", "why": "",
                                                  "task_id": "generator-pump-d:svc-water-pump-d"},
        }

        def model(messages, schema):
            content = messages[1]["content"]
            answer = next(a for key, a in answers.items() if key in content)
            return dict(answer, procedure=re.search(r"\[(PB-\d+)\]", content).group(1), resource_type="")
        cls.records = ev.ask([cls.case], runs=2, llm=model, say=lambda *_: None)
        cls.out = ev.summarize(cls.records)

    def test_the_gold_and_the_system_alone(self):
        incidents = {i["id"]: i for i in self.case["incidents"]}
        self.assertEqual(list(incidents), ["INC-E4", "INC-E1", "INC-E6"])                 # most urgent first
        self.assertEqual(incidents["INC-E1"]["gold"], "hotline-backup:svc-hotline")       # people calling for help first
        self.assertEqual(incidents["INC-E1"]["without_the_model"], "contain-cyber:INC-E1")
        self.assertEqual(self.out["first_action_accuracy"]["without_the_model"], {"right": 2, "of": 3, "rate": 0.667})

    def test_accuracy_and_unsafe_mistakes(self):
        acc = self.out["first_action_accuracy"]
        self.assertEqual(acc["all"], {"right": 4, "of": 6, "rate": 0.667})
        self.assertEqual(acc["with_a_choice"], {"right": 2, "of": 4, "rate": 0.5})    # E4 and E1: three tasks each
        self.assertEqual(acc["by_gold_rule"]["evacuate"]["right"], 0)
        self.assertEqual((self.out["unsafe_mistakes"], self.out["unsafe_chances"]), (2, 2))   # E4 is the only chance
        self.assertEqual(self.out["mistakes_by_kind"], {"unsafe": 2})
        mistake = self.out["mistakes"][0]
        self.assertEqual((mistake["incident_id"], mistake["gold"], mistake["pick"]),
                         ("INC-E4", "evacuate:INC-E4", "deny-fake:INC-E4"))
        self.assertEqual(mistake["why"], "חשד להקלטה מזויפת בשם ראש העיר (E7).")          # the AI's own reason
        self.assertEqual(self.out["runs_disagree"]["incidents"], 0)

    def test_invented_numbers_and_fallbacks_are_counted(self):
        checks = self.out["checks"]
        # E4 and E1: two sentences each run; E6: the action itself failed (4321), so its why was never checked
        self.assertEqual((checks["sentences_checked"], checks["dropped_or_replaced"], checks["invented_number"]), (10, 4, 4))
        self.assertEqual(checks["fields_corrected"], {})
        self.assertEqual((self.out["fallback"]["count"], self.out["counts"]["written_by_the_model"]), (2, 4))
        e6 = [r for r in self.records if r["incident_id"] == "INC-E6"]
        self.assertTrue(all(r["source"] == "procedures" and r["pick"] == "generator-pump-d:svc-water-pump-d" for r in e6))

    def test_the_open_questions_say_how_the_numbers_move(self):
        attack_first = next(q for q in self.out["open_questions"] if q["id"] == "stop-the-attack-first")
        self.assertEqual(attack_first["gold_changes"], ["INC-E1"])
        self.assertEqual(attack_first["first_action_accuracy"]["right"], 2)            # the hotline pick is now wrong

    def test_the_file_keeps_the_keys_the_backend_reads(self):
        out = json.loads(json.dumps(ev.results(self.records, 2, field=None), ensure_ascii=False))
        for key in ("model", "date", "runs", "counts", "first_action_accuracy", "unsafe_mistakes", "unsafe_chances",
                    "mistakes", "checks", "fallback", "seconds", "policy", "open_questions", "field"):
            self.assertIn(key, out)


class RadioMessages(unittest.TestCase):
    def test_the_radio_test_as_numbers(self):
        field = ev.field_summary(offline=True)                  # the rules alone: no model
        for name in ("easy", "hard"):
            part = field[name]
            self.assertEqual(sum(v["messages"] for v in part["by_agreement"].values()), part["messages"])
            self.assertEqual(part["no_unit_applied"], 0)        # a message naming no unit is never applied by itself


if __name__ == "__main__":
    unittest.main()
