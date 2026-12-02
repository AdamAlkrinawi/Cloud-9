"""How often is the radio classifier right? A test on messages where the right answer is known.

    python3 -m ai.eval_field            (with Ollama running: the model and the rules, as in the product)
    python3 -m ai.eval_field --rules    (the rules alone, as without a model)

What it is, honestly: the messages are written by us from templates (many phrasings, short and full unit
names, numbers of minutes, messages that name no unit, messages that are about something else), for six
units that were sent in the earthquake scenario. They are not real radio traffic. So the numbers say how
the method behaves on varied Hebrew phrasing, not how it would do in a real control room.

For every agreement level (ai/field.py: both = the model and the rules say the same, ai_only, rules_only,
disagree, unsure) it reports how many messages got it and how many of the applied ones were right. A message
that names no unit must not be applied at all: it should wait for the commander.
"""
from __future__ import annotations

import json
import random
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.store import AUTO_APPLY, Store  # noqa: E402

from .field import classify  # noqa: E402

# the units that are sent, how people call them on the radio, and where they go
SENT = [
    ("rescue-collapse:INC-Q2", "res-rescue-hfc", ["פלוגת חילוץ — פיקוד העורף", "פיקוד העורף", "פלוגת החילוץ"], "שכונה ב׳"),
    ("mass-casualty:INC-Q9", "res-mda-2", ["צוות מד״א 2", "מד״א 2", "צוות מדא 2"], "סורוקה"),
    ("fire-gas:INC-Q5", "res-fire-1", ["צוות כבאות — תחנה מרכזית", "הכבאים מהתחנה המרכזית", "כבאות מרכזית"], "העיר העתיקה"),
]
MANUAL = [
    ("res-police-1", ["ניידת 21", "ניידת 21 — משטרת באר שבע"], "Q13", "שכונה א׳"),
    ("res-police-2", ["ניידת 22", "ניידת 22 — משטרת באר שבע"], "Q12", "שכונה ד׳"),
    ("res-mgb-1", ["פלוגת מג״ב", "מג״ב מחוז דרום"], "Q10", "מרכז העיר"),
]
ON_THE_WAY = ["{u}: קיבלנו, יוצאים אל {to}.", "{u} בדרך ל{to}, {n} דקות.", "כאן {u}, נוסעים, נגיע בעוד {n} דקות.",
              "{u}: יצאנו מהבסיס.", "{u}, זמן הגעה משוער {n} דקות.", "{u}: עוד לא הגענו, יש עומס בכביש.",
              "{u} יוצאת עכשיו ל{to}."]
THERE = ["{u}: הגענו ל{to}.", "כאן {u}, אנחנו כבר ב{to}.", "{u} במקום, מתחילים לטפל.", "{u}: הגענו לזירה.",
         "{u} הגיעה ל{to}, מתחילים לעבוד."]
OTHER = ["{u}: צריך עוד אמבולנס.", "{u}, יש פה הרבה עשן ואנשים ברחוב.", "{u}: מבקשים אישור לנתק את החשמל.",
         "{u}: הכביש חסום בהריסות."]
NO_UNIT = ["הגענו.", "בדרך, חמש דקות.", "יש פה הרבה עשן, הגענו.", "יוצאים עכשיו.", "אנחנו במקום."]

# phrasings the rules were NOT written for (no "בדרך", "הגענו", ... in them), typos, and vague unit names
HARD = [
    ("res-rescue-hfc", "en_route", "פיקוד העורף: אנחנו 4 דקות מכם."),
    ("res-rescue-hfc", "arrived", "פלוגת החילוץ: פרקנו את הציוד ליד הבניין, מתחילים לחלץ."),
    ("res-rescue-hfc", "en_route", "החילוץ עובר עכשיו את צומת רגר."),
    ("res-mda-2", "arrived", "מד״א 2 עומדים מול חדר המיון."),
    ("res-mda-2", "en_route", "מדא 2 על הקו, מגיעים."),
    ("res-mda-2", "arrived", "מד״א 2: הגעאנו."),
    ("res-fire-1", "arrived", "הכבאים: אנחנו פה, מתחילים לכבות."),
    ("res-fire-1", "en_route", "כבאות מרכזית: סיימנו להתארגן, משם ישר לעיר העתיקה."),
    ("res-fire-1", "arrived", "כבאות מרכזית כבר מכבה את האש בעיר העתיקה."),
    ("res-police-1", "en_route", "21 בתנועה לכיוון שכונה א׳."),
    ("res-police-1", "arrived", "ניידת 21 עצרה מול המכללה."),
    ("res-police-2", "arrived", "ניידת 22: נמצאים ליד בית הספר."),
    ("res-mgb-1", "en_route", "מג״ב: ETA 6."),
    ("res-mgb-1", "arrived", "מג״ב פרסו מחסום בשדרות רגר."),
    (None, "vague", "הניידת הגיעה."),
    ("res-mda-2", "en_route", "האמבולנס בדרך."),          # only one ambulance was sent
    (None, "vague", "כוח הגיע לשטח."),
]


def scene() -> tuple:
    store = Store()
    store.reset("scenario-quake")
    for event in sorted(store.scenario["events"], key=lambda e: e["timestamp"]):
        store.add_event(event)
    unit_task = {}
    for suggestion_id, unit, _, _ in SENT:
        unit_task[unit] = store.create_task({"suggestion_id": suggestion_id, "resource_id": unit})["id"]
    for unit, _, event_id, _ in MANUAL:
        unit_task[unit] = store.create_task({"title": "סגירת האזור", "event_ids": [event_id], "resource_id": unit})["id"]
    return store.state(), unit_task


def messages(unit_task: dict, rng: random.Random) -> list:
    out = []
    units = [(u, names, to) for _, u, names, to in SENT] + [(u, names, to) for u, names, _, to in MANUAL]
    for unit, names, to in units:
        for templates, phase in ((ON_THE_WAY, "en_route"), (THERE, "arrived"), (OTHER, "other")):
            for template in templates:
                text = template.format(u=rng.choice(names), to=to, n=rng.choice([2, 3, 4, 5, 7, 9]))
                out.append({"text": text, "task_id": unit_task[unit] if phase != "other" else None, "phase": phase})
    for text in NO_UNIT:
        out.append({"text": text, "task_id": None, "phase": "no_unit"})
    return out


def hard(unit_task: dict) -> list:
    return [{"text": text, "task_id": unit_task.get(unit) if unit else None, "phase": phase if unit else "no_unit"}
            for unit, phase, text in HARD]


def main() -> None:
    offline = "--rules" in sys.argv
    state, unit_task = scene()
    for label, tests in (("easy set: phrasings the rules know", messages(unit_task, random.Random(7))),
                         ("hard set: phrasings the rules were not written for, typos, vague names", hard(unit_task))):
        print("== " + label)
        report(state, tests, offline)


def report(state: dict, tests: list, offline: bool) -> None:
    by_level = defaultdict(lambda: {"messages": 0, "applied": 0, "applied_right": 0, "guess_right": 0})
    wrongly_applied_no_unit = 0
    for t in tests:
        c = classify(state, t["text"], offline=offline)
        level = by_level[c["agreement"]]
        level["messages"] += 1
        if t["phase"] == "other":                 # right = it saw that this is not a status update
            guess_ok = c["phase"] == "other"
        elif t["phase"] == "no_unit":             # right = it did not name a unit
            guess_ok = not c["task_id"]
        else:
            guess_ok = c["task_id"] == t["task_id"] and c["phase"] == t["phase"]
        level["guess_right"] += int(guess_ok)
        applied = c["phase"] in ("en_route", "arrived") and c["task_id"] and c["confidence"] >= AUTO_APPLY
        if len(tests) <= 30:                 # the hard set: show every message and what happened to it
            verdict = ("right" if c["task_id"] == t["task_id"] and c["phase"] == t["phase"] else "WRONG") if applied else "waits for the commander"
            print("    {:<24} {:<9} {}".format(verdict, c["agreement"], t["text"]))
        if applied:
            level["applied"] += 1
            right = c["task_id"] == t["task_id"] and c["phase"] == t["phase"]
            level["applied_right"] += int(right)
            if t["phase"] == "no_unit":
                wrongly_applied_no_unit += 1
    status_msgs = [t for t in tests if t["phase"] in ("en_route", "arrived")]
    applied_total = sum(v["applied"] for v in by_level.values())
    right_total = sum(v["applied_right"] for v in by_level.values())
    print("radio classifier, {} ({} test messages: {} on the way or arrived, {} about something else, {} naming no unit)".format(
        "rules only" if offline else "model + rules", len(tests), len(status_msgs),
        sum(t["phase"] == "other" for t in tests), sum(t["phase"] == "no_unit" for t in tests)))
    for name in ("both", "ai_only", "rules_only", "disagree", "unsure"):
        v = by_level.get(name)
        if not v:
            continue
        rate = "{}/{} right ({:.0%})".format(v["applied_right"], v["applied"], v["applied_right"] / v["applied"]) if v["applied"] else "none applied"
        print("  {:<10} {:>3} messages; the classifier's answer right: {}/{}; applied automatically: {}".format(
            name, v["messages"], v["guess_right"], v["messages"], rate))
    print("  applied automatically: {} of {} messages; right: {}/{} ({:.0%})".format(
        applied_total, len(tests), right_total, applied_total, right_total / applied_total if applied_total else 0))
    print("  status messages applied automatically: {:.0%}; messages naming no unit applied anyway: {}".format(
        applied_total / len(status_msgs) if status_msgs else 0, wrongly_applied_no_unit))


if __name__ == "__main__":
    main()
