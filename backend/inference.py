"""The inference loop: fresh data wakes the ML, which runs again on everything it knows, and each run says what
changed.

What wakes it:
- a fresh report (POST /events, the scenario replay): it is linked to the reports before it, the whole picture is
  rebuilt once (incidents, scores, forecast, pace), compared with the previous run and pushed to the consoles;
- an alert or a threat (a security or cyber report of severity 4 or more, or a report the ML scores critical): the
  run is marked as such (`alerts`), so the console can say "a threat came in, the ML ran again at once";
- reports that come together (a scenario loaded at once): one run takes them all, in time order;
- the clock: the time of the latest information moves on (units' positions, radio) with no new report. The pace
  of reports is measured again (ml/pace.py): a surge that ended, an incident whose window for repeat calls closed.
  When that changes, it is a run too.

The pace is the "average time between calls" kept live: how fast reports are coming in, against a normal hour for
a city of this size, learned from real 911 calls (ml/calls). Nothing here decides anything: the ML's own output is
shown as it is, and tasks still wait for the commander.
"""
from __future__ import annotations

import time
from datetime import datetime
from typing import Callable, Dict, List, Optional

KEEP = 12                      # runs kept for the console
TICK_S = 1.0                   # how often the clock is checked (wall clock)
RISK_STEP = 5.0                # a score that moved at least this much is a change worth saying
THREAT_CATEGORIES = ("security", "cyber")


def is_threat(event: dict, enriched: Optional[dict] = None) -> bool:
    """An alert or a threat: a security or cyber report of severity 4+, or one the ML scores critical (75+)."""
    if event.get("category") in THREAT_CATEGORIES and (event.get("severity_reported") or 0) >= 4:
        return True
    return bool(enriched and (enriched.get("risk") or {}).get("score", 0) >= 75)


def _incident_of(state: dict) -> Dict[str, str]:
    return {e["id"]: e["incident_id"] for e in state.get("events", [])}


def _score_of(state: dict) -> Dict[str, float]:
    return {e["id"]: e["risk"]["score"] for e in state.get("events", [])}


def changes(before: dict, after: dict, fresh: List[str]) -> dict:
    """What a run changed: reports that joined an incident (with the link's probability), new incidents, incidents
    merged into one, scores that moved, the most urgent incident, new forecast items, and the pace."""
    was, now = _incident_of(before), _incident_of(after)
    incidents_before = {i["id"] for i in before.get("incidents", [])}
    links = {}
    for incident in after.get("incidents", []):
        for link in incident.get("links", []):
            links[(link["a"], link["b"])] = link
            links[(link["b"], link["a"])] = link

    joined, new = [], []
    for event_id in fresh:
        incident_id = now.get(event_id)
        if incident_id is None:
            continue
        members = [e for e, i in now.items() if i == incident_id and e != event_id and e not in fresh]
        if members:
            best = max((links[(event_id, m)] for m in members if (event_id, m) in links),
                       key=lambda l: l["score"], default=None)
            joined.append({"event_id": event_id, "incident_id": incident_id,
                           "with": (best["b"] if best and best["a"] == event_id else best["a"]) if best else members[0],
                           "score": best["score"] if best else None,
                           "real_calls": (best.get("evidence") or {}).get("real_calls") if best else None})
        elif incident_id not in incidents_before and incident_id not in new:
            new.append(incident_id)

    merged = []
    for incident in after.get("incidents", []):
        olds = sorted({was[e] for e in incident["event_ids"] if e in was})
        if len(olds) > 1:
            merged.append({"incident_id": incident["id"], "from": olds})

    old_scores, new_scores = _score_of(before), _score_of(after)
    moved = sorted(({"event_id": e, "incident_id": now.get(e), "from": old_scores[e], "to": s}
                    for e, s in new_scores.items() if e in old_scores and abs(s - old_scores[e]) >= RISK_STEP),
                   key=lambda m: -abs(m["to"] - m["from"]))[:3]

    def top(state):
        ranked = state.get("incidents") or []
        return ranked[0]["id"] if ranked else None

    forecast_before = {f["service_id"] for f in before.get("forecast", [])}
    forecast_new = [{"service_id": f["service_id"], "name": f.get("service_name"), "within_minutes": f.get("within_minutes")}
                    for f in after.get("forecast", []) if f["service_id"] not in forecast_before]
    return {"joined": joined, "new_incidents": new, "merged": merged, "scores": moved,
            "top": top(after), "top_changed": top(before) != top(after) and top(after) is not None,
            "forecast_new": forecast_new[:3]}


def _pace_brief(pace: Optional[dict]) -> Optional[dict]:
    if not pace:
        return None
    return {k: pace.get(k) for k in ("mean_gap_s", "normal_gap_s", "times_normal", "last_10_min", "surge",
                                     "p_value", "listening_count")}


def _text(trigger: str, fresh: List[str], alerts: List[str], change: dict, surge_turn: Optional[str]) -> str:
    """One line in Hebrew: what woke the loop and what the run changed."""
    if len(fresh) > 1:
        parts = ["{} דיווחים יחד".format(len(fresh))]
        if alerts:
            parts.append("התרעה: {}".format(", ".join(alerts[:3])))
    elif fresh:
        head = {"alert": "התרעה או איום", "report": "דיווח חדש", "status": "עדכון לדיווח"}.get(trigger, "דיווח")
        parts = ["{} {}".format(head, fresh[0])]
    else:
        parts = ["הזמן התקדם"]
    for j in change.get("joined", [])[:2]:
        parts.append("{} הצטרף ל-{}{}".format(j["event_id"], j["incident_id"],
                                             " ({:.0%})".format(j["score"]) if j.get("score") is not None else ""))
    for incident_id in change.get("new_incidents", [])[:2]:
        parts.append("אירוע חדש {}".format(incident_id))
    for m in change.get("merged", [])[:1]:
        parts.append("אוחדו {}".format(" + ".join(m["from"])))
    for s in change.get("scores", [])[:1]:
        parts.append("ציון {} {:.0f}→{:.0f}".format(s["incident_id"] or s["event_id"], s["from"], s["to"]))
    if change.get("top_changed"):
        parts.append("בראש הרשימה עכשיו {}".format(change["top"]))
    if surge_turn == "on":
        parts.append("עומס דיווחים חריג")
    elif surge_turn == "off":
        parts.append("קצב הדיווחים חזר לרגיל")
    return " · ".join(parts)


class InferenceLoop:
    """Runs the ML again whenever fresh data comes in, and keeps what each run did."""

    def __init__(self, store, broadcast: Callable):
        self.store = store
        self.broadcast = broadcast
        self.reset()

    def reset(self) -> None:
        self.count = 0
        self.runs: List[dict] = []
        self._clock_key = None
        self._last_pace: Optional[dict] = None

    # --- what wakes it ----------------------------------------------------------------------------

    async def report(self, event: dict, via: str = "post") -> dict:
        """A fresh report: link it, run the ML again with it, say what changed. Returns the enriched report."""
        before = self.store.ml_state()
        is_update = event["id"] in self.store.events
        started = time.perf_counter()
        enriched = self.store.add_event(event)
        threat = is_threat(event, enriched)
        trigger = "status" if is_update else ("alert" if threat else "report")
        self._record(trigger, [event["id"]], before, started, via, alerts=[event["id"]] if threat else [])
        await self.broadcast("event:{}".format(event["id"]))
        return enriched

    async def reports(self, events: List[dict], via: str = "batch") -> None:
        """Reports that come together: one run for all of them. They are still taken in time order, so the
        timeline keeps what was known when (a forecast made before the report that confirmed it)."""
        if not events:
            return
        before = self.store.ml_state()
        started = time.perf_counter()
        alerts = []
        for event in events:
            enriched = self.store.add_event(event)
            if is_threat(event, enriched):
                alerts.append(event["id"])
        self._record("batch", [e["id"] for e in events], before, started, via, alerts=alerts)

    async def tick(self) -> None:
        """The clock: re-measure the pace at the time of the latest information. A change is a run."""
        if not self.store.events:
            return
        pace = self.store.pace()
        key = (pace.get("surge"), pace.get("listening_count"))
        if self._clock_key is None:
            self._clock_key = key
            return
        if key == self._clock_key:
            return
        self._clock_key = key
        started = time.perf_counter()
        state = self.store.ml_state()
        self._record("clock", [], state, started, "clock", pace=pace)
        await self.broadcast("inference")

    # --- what each run did -----------------------------------------------------------------------

    def _record(self, trigger: str, fresh: List[str], before: dict, started: float, via: str,
                pace: Optional[dict] = None, alerts: Optional[List[str]] = None) -> dict:
        after = self.store.ml_state()
        pace = pace or self.store.pace()
        change = changes(before, after, fresh) if fresh else {"joined": [], "new_incidents": [], "merged": [],
                                                              "scores": [], "top": None, "top_changed": False,
                                                              "forecast_new": []}
        was_surge = bool((self._last_pace or {}).get("surge"))
        surge_turn = "on" if pace.get("surge") and not was_surge else ("off" if was_surge and not pace.get("surge") else None)
        self._last_pace = pace
        self._clock_key = (pace.get("surge"), pace.get("listening_count"))
        self.count += 1
        run = {
            "n": self.count, "trigger": trigger, "via": via,
            "at": self.store.latest or after.get("generated_at"),
            "reports": fresh, "alerts": alerts or [], "ms": round((time.perf_counter() - started) * 1000, 1),
            "events_total": len(self.store.events), "incidents_total": len(after.get("incidents", [])),
            "changes": change, "pace": _pace_brief(pace), "surge_turn": surge_turn,
            "text": _text(trigger, fresh, alerts or [], change, surge_turn),
            "server_ms": int(time.time() * 1000),
        }
        self.runs.append(run)
        del self.runs[:-KEEP]
        return run

    def status(self) -> dict:
        """state.inference: how many times the ML ran, why the last runs ran and what they changed (newest first)."""
        last = self.runs[-1] if self.runs else None
        return {"runs": self.count, "last": last, "recent": list(reversed(self.runs)),
                "tick_s": TICK_S}
