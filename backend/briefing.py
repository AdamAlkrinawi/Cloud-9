"""Fallback briefing: built straight from the state object, with no language model.

`GET /briefing` returns this until `ai/briefing.py` exists, and whenever that function fails.
It has the same shape as the real briefing (see ai/README.md), so the frontend can be built
against it today and the demo never shows an empty panel.
"""
from __future__ import annotations

from typing import List


def distinct(state: dict, event_ids: List[str]) -> List[str]:
    """The ids in order, without copies: three calls about one collapsed building are one report
    (`duplicate_of`), so the briefing names it once, by its highest-ranked report."""
    events = {e["id"]: e for e in state["events"]}
    seen: set = set()
    out = []
    for event_id in event_ids:
        if event_id in seen:
            continue
        out.append(event_id)
        seen.add(event_id)
        seen.update(events[event_id].get("duplicate_of") or [])
    return out


def build_fallback(state: dict) -> dict:
    events = {e["id"]: e for e in state["events"]}

    top_critical = []
    for event_id in distinct(state, state["priority"])[:3]:
        event = events[event_id]
        if event["risk"]["score"] <= 0:
            continue
        top_critical.append({
            "text": "{} (ציון {:.0f}). {}".format(event["title"], event["risk"]["score"],
                                                  event["risk"]["explanation"].split(": ", 1)[-1]),
            "event_ids": [event_id],
        })

    expected_impacts = [{"text": f["text"], "service_id": f["service_id"],
                         "within_minutes": f["within_minutes"]} for f in state["forecast"]]

    unverified = []
    for event_id in state["summary"]["unverified_event_ids"]:
        event = events[event_id]
        fake = "suspected_disinformation" in event["confidence"]["flags"]
        unverified.append({
            "text": "{}: לא מאומת (ודאות {:.0f}%){}".format(
                event["title"], 100 * event["confidence"]["value"], ", חשד למידע מזויף" if fake else ""),
            "event_ids": [event_id],
            "suspected_deepfake": fake,
        })

    decision_options: List[dict] = []
    for suggestion in state.get("suggested_tasks", []):
        impact = suggestion.get("impact")
        if not impact or not impact["services_protected"]:
            continue
        names = {s["id"]: s["name"] for s in state["services"]}
        protected = ", ".join(names.get(s, s) for s in impact["services_protected"])
        resource = suggestion.get("suggested_resource_name") or "משאב שעדיין לא זמין"
        decision_options.append({
            "decision": suggestion["title"],
            "event_ids": suggestion["event_ids"],
            "suggestion_id": suggestion["id"],
            "options": [
                {"option": "לבצע עכשיו",
                 "upside": "מגן על: {} ({:,} תושבים)".format(protected, impact["residents_protected"]),
                 "cost": "מעסיק את {}".format(resource)},
                {"option": "להמתין",
                 "upside": "{} נשאר זמין למשימה אחרת".format(resource),
                 "cost": "הפגיעה נמשכת: {}".format(protected)},
            ],
        })

    return {
        "generated_at": state["generated_at"],
        "source": "fallback",
        "headline": headline(state),
        "top_critical": top_critical,
        "expected_impacts": expected_impacts,
        "unassigned_critical_tasks": state["summary"]["unassigned_critical_tasks"],
        "unverified": unverified,
        "decision_options": decision_options,
    }


def headline(state: dict) -> str:
    """The picture in one line, as the challenge puts it: critical events now, services expected
    to be hit within the hour, critical tasks that nobody handles yet."""
    events = {e["id"]: e for e in state["events"]}
    critical = [events[i] for i in distinct(state, state["priority"]) if events[i]["risk"].get("level") == "critical"]
    forecast = state["forecast"]
    tasks = state["summary"]["unassigned_critical_tasks"]
    if not critical:
        first = "אין אירועים קריטיים כרגע"
    elif len(critical) == 1:
        first = "אירוע קריטי אחד כרגע ({})".format(critical[0]["id"])
    else:
        first = "{} אירועים קריטיים כרגע ({})".format(len(critical), ", ".join(e["id"] for e in critical[:6]))
    names = ", ".join(f["service_name"] for f in forecast[:3])
    if len(forecast) > 3:
        names += " ועוד {}".format(len(forecast) - 3)
    if not forecast:
        second = "אין שירות שצפוי להיפגע בשעה הקרובה"
    elif len(forecast) == 1:
        second = "שירות אחד צפוי להיפגע בשעה הקרובה ({})".format(names)
    else:
        second = "{} שירותים צפויים להיפגע בשעה הקרובה ({})".format(len(forecast), names)
    if not tasks:
        third = "לכל המשימות הקריטיות יש גורם מטפל"
    elif tasks == 1:
        third = "משימה קריטית אחת עדיין ללא גורם מטפל"
    else:
        third = "{} משימות קריטיות עדיין ללא גורם מטפל".format(tasks)
    return "{}. {}. {}.".format(first, second, third)
