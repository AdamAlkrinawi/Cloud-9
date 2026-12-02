"""The debrief (תחקיר) of a run: what happened when, and how fast the command center responded.

Computed from the state alone (the timeline, the reports, the tasks), with no AI, so every number in it can be
checked: for each serious incident, minutes from its first report to forwarding, to the body's answer and to the
unit's arrival; for each service the forecast warned about, how long before a report confirmed it; what was never
forwarded; how often the commander took the recommendation (life first, explained by the AI), and where the AI's
own blind pick differed. GET /debrief, or GET /debrief?incident_id=...
for one incident (one attack).
"""
from __future__ import annotations

from datetime import datetime
from typing import Dict, List, Optional

SLOW_FORWARD_MIN = 3        # a serious incident that waited longer than this before forwarding is called out


def _t(value: Optional[str]) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None


def _minutes(a: Optional[datetime], b: Optional[datetime]) -> Optional[float]:
    if a is None or b is None:
        return None
    return round((b - a).total_seconds() / 60, 1)


def build_debrief(state: dict, incident_id: Optional[str] = None) -> dict:
    events = {e["id"]: e for e in state.get("events", [])}
    incidents = [i for i in state.get("incidents", []) if incident_id in (None, i["id"])]
    tasks = state.get("tasks", [])
    level = lambda inc: (events.get(inc["lead_event_id"], {}).get("risk") or {}).get("level", "low")

    rows: List[dict] = []
    decided: List[dict] = []                 # the tasks of these incidents (one task can serve two incidents)
    for inc in incidents:
        ids = set(inc["event_ids"])
        first = min((_t(events[i]["timestamp"]) for i in ids if i in events), default=None)
        mine = [t for t in tasks if ids & set(t.get("event_ids") or [])]
        decided += [t for t in mine if t not in decided]
        sent = min((_t((t.get("forward") or {}).get("sent_at") or t.get("created_at")) for t in mine), default=None)
        acks = [t["forward"]["ack"] for t in mine if (t.get("forward") or {}).get("ack")]
        ack = min((_t(a.get("time")) for a in acks if a.get("time")), default=None)
        arrived = min((_t(u.get("time")) for t in mine for u in ((t.get("field") or {}).get("updates") or [])
                       if u.get("phase") == "arrived" and u.get("time")), default=None)
        picks = [t["ai_pick"] for t in mine if t.get("ai_pick")]
        rows.append({
            "incident_id": inc["id"], "label": inc["label"], "level": level(inc), "score": inc["score"],
            "reports": len(ids), "first_report": first.isoformat() if first else None,
            "forwarded_to": sorted({(t.get("forward") or {}).get("agency") for t in mine if t.get("forward")}),
            "minutes_to_forward": _minutes(first, sent), "minutes_to_answer": _minutes(first, ack),
            "minutes_to_arrival": _minutes(first, arrived),
            "followed_ai": (sum(1 for p in picks if p["followed"]), len(picks)),
            "open": not mine,
        })
    rows.sort(key=lambda r: (r["first_report"] or "", -r["score"]))
    serious = [r for r in rows if r["level"] in ("critical", "high")]

    # the forecast against what happened: when a service was first forecast, and when a report confirmed it
    warned: Dict[str, dict] = {}
    for entry in state.get("timeline", []):
        if entry.get("type") == "forecast" and entry.get("service_id") and entry["service_id"] not in warned:
            warned[entry["service_id"]] = {"at": _t(entry.get("time")), "text": entry.get("text", "")}
    names = {s["id"]: s.get("name") for s in state.get("services", [])}
    forecast = []
    for sid, w in warned.items():
        confirmed = min((_t(e["timestamp"]) for e in events.values() if sid in (e.get("affected_services") or [])
                         and _t(e["timestamp"]) and w["at"] and _t(e["timestamp"]) >= w["at"]), default=None)
        forecast.append({"service_id": sid, "name": names.get(sid, sid), "warned_at": w["at"].isoformat() if w["at"] else None,
                         "confirmed_at": confirmed.isoformat() if confirmed else None,
                         "lead_minutes": _minutes(w["at"], confirmed)})
    forecast.sort(key=lambda f: f["warned_at"] or "")

    # plain conclusions, each from the numbers above
    lessons: List[str] = []
    fwd = [r for r in serious if r["minutes_to_forward"] is not None]
    if fwd:
        slow = [r for r in fwd if r["minutes_to_forward"] > SLOW_FORWARD_MIN]
        worst = max(fwd, key=lambda r: r["minutes_to_forward"])
        lessons.append("{} מתוך {} אירועים חמורים הועברו תוך {} דק׳ מהדיווח הראשון; הכי איטי: {} ({} דק׳).".format(
            len(fwd) - len(slow), len(fwd), SLOW_FORWARD_MIN, worst["label"], worst["minutes_to_forward"]))
    never = [r for r in serious if r["open"]]
    if never:
        lessons.append("{} אירועים חמורים לא הועברו לאף גורם: {}.".format(len(never), ", ".join(r["label"] for r in never[:3])))
    hits = [f for f in forecast if f["lead_minutes"] is not None]
    if hits:
        avg = round(sum(f["lead_minutes"] for f in hits) / len(hits), 1)
        lessons.append("התחזית הזהירה על {} שירותים לפני שדווחו, בממוצע {} דק׳ מראש.".format(len(hits), avg))
    unconfirmed = [f for f in forecast if f["lead_minutes"] is None]
    if unconfirmed:
        lessons.append("{} שירותים היו בתחזית ולא דווחו (נמנע, עוד לא קרה, או לא נבדק): {}.".format(
            len(unconfirmed), ", ".join(f["name"] for f in unconfirmed[:3])))
    taken = [r["followed_ai"] for r in rows if r["followed_ai"][1]]
    if taken:
        lessons.append("ההחלטות שלך לפי ההמלצה (חיי אדם קודם): {} מתוך {}.".format(
            sum(a for a, _ in taken), sum(b for _, b in taken)))
    split = [t["ai_pick"] for t in decided
             if (t.get("ai_pick") or {}).get("ai_own") and t["ai_pick"]["ai_own"] != t["ai_pick"]["suggestion_id"]]
    if split:
        lessons.append("ה-AI היה מתחיל אחרת ב-{} מההחלטות; בחרת בדרך שלו ב-{}.".format(
            len(split), sum(1 for p in split if p.get("took_ai_own"))))

    reports = [events[i] for inc in incidents for i in inc["event_ids"] if i in events]
    times = sorted(_t(e["timestamp"]) for e in reports if _t(e["timestamp"]))
    return {
        "incident_id": incident_id,
        "from": times[0].isoformat() if times else None, "to": state.get("clock", {}).get("latest") or (times[-1].isoformat() if times else None),
        "counts": {"reports": len(reports), "incidents": len(incidents), "serious": len(serious),
                   "duplicates": sum(1 for e in reports if e.get("duplicate_of")),
                   "flagged": sum(1 for e in reports if set((e.get("confidence") or {}).get("flags") or []) - {"unverified"})},
        "incidents": rows, "forecast": forecast, "lessons": lessons,
    }
