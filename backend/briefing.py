"""Fallback briefing: built straight from the state object, with no language model.

`GET /briefing` returns this until `ai/briefing.py` exists, and whenever that function fails.
It has the same shape as the real briefing (see ai/README.md), so the frontend can be built
against it today and the demo never shows an empty panel.
"""
from __future__ import annotations

from typing import List


def build_fallback(state: dict) -> dict:
    events = {e["id"]: e for e in state["events"]}

    top_critical = []
    for event_id in state["priority"][:3]:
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
        "top_critical": top_critical,
        "expected_impacts": expected_impacts,
        "unassigned_critical_tasks": state["summary"]["unassigned_critical_tasks"],
        "unverified": unverified,
        "decision_options": decision_options,
    }
