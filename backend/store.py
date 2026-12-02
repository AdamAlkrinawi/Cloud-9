"""Everything the backend knows, in memory.

One process, no database: enough for the hackathon and trivially reset between demo runs.
The ML layer (`ml.Engine`) owns grouping, scoring and the forecast; this store adds the
things the ML layer does not own: the raw events, tasks, resources and the timeline.
"""
from __future__ import annotations

import json
import os
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from ml import Engine

from . import playbook, routing

ROOT = Path(__file__).resolve().parent.parent
SCENARIO_DIR = ROOT / "data" / "scenarios"
# Set CLOUD9_SCENARIO to another file to start with a different scenario.
SCENARIO_FILE = Path(os.environ.get("CLOUD9_SCENARIO") or SCENARIO_DIR / "scenario-1020.json")
EVENT_SCHEMA_FILE = ROOT / "data" / "schema" / "event.schema.json"
AGENCIES_FILE = Path(__file__).with_name("agencies.json")

TASK_STATUSES = ("open", "assigned", "in_progress", "done", "cancelled")
TASK_PRIORITIES = ("critical", "high", "normal")
STATUS_TEXT = {"open": "פתוחה", "assigned": "שויכה", "in_progress": "בביצוע",
               "done": "הושלמה", "cancelled": "בוטלה"}

# Where the unit of a task is (tasks[].field.phase). Units report "on the way" and "arrived" over the radio;
# "on the way" is applied as soon as the AI classifies the message, "arrived" waits for the commander.
FIELD_PHASES = ("dispatched", "en_route", "arrived", "on_scene")
PHASE_TEXT = {"dispatched": "נשלחה, עוד לא אישרה בקשר", "en_route": "בדרך", "arrived": "דיווחה שהגיעה",
              "on_scene": "במקום"}
AUTO_APPLY = 0.7            # a radio message classified with less confidence waits for the commander



def now_ms() -> int:
    return int(time.time() * 1000)


def load_agencies(path: Path = AGENCIES_FILE) -> List[dict]:
    """The bodies a report can be forwarded to (backend/agencies.json)."""
    return json.loads(Path(path).read_text(encoding="utf-8"))["agencies"]


def list_scenarios() -> List[dict]:
    """Every scenario file in data/scenarios (plus the CLOUD9_SCENARIO file, if elsewhere)."""
    files = sorted(SCENARIO_DIR.glob("*.json"))
    if SCENARIO_FILE not in files and SCENARIO_FILE.exists():
        files.append(SCENARIO_FILE)
    out = []
    for path in files:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            out.append({"scenario_id": data["scenario_id"], "title": data.get("title"),
                        "events": len(data.get("events", [])), "driven_by": data.get("driven_by"),
                        "file": str(path), "_data": data})
        except (ValueError, KeyError):
            continue        # not a scenario file; ignore it
    return out


class Store:
    def __init__(self, scenario_file: Path = SCENARIO_FILE):
        self.scenario = json.loads(Path(scenario_file).read_text(encoding="utf-8"))
        self.agencies: List[dict] = load_agencies()
        # the commander's switch "שליחה אוטומטית": off at the start; a reset of the scenario keeps it (auto_send)
        self.auto_forward = False
        self.reset()

    def agency(self, agency_id: Optional[str] = None, resource_type: Optional[str] = None) -> Optional[dict]:
        """The body by its id, else the body whose units are of this type."""
        for a in self.agencies:
            if (agency_id and a["id"] == agency_id) or (not agency_id and resource_type in a["resource_types"]):
                return a
        return None

    def reset(self, scenario_id: Optional[str] = None) -> None:
        """Clear everything. With scenario_id, also switch to that scenario."""
        if scenario_id and scenario_id != self.scenario["scenario_id"]:
            match = [s for s in list_scenarios() if s["scenario_id"] == scenario_id]
            if not match:
                raise KeyError("unknown scenario: {}".format(scenario_id))
            self.scenario = match[0]["_data"]
        self.engine = Engine.from_scenario(self.scenario)
        self.events: Dict[str, dict] = {}
        self.tasks: Dict[str, dict] = {}
        self.resources: Dict[str, dict] = {r["id"]: dict(r) for r in self.scenario.get("resources", [])}
        self.timeline: List[dict] = []
        self.field_reports: List[dict] = []
        self._ml_state: dict = self.engine.state()
        self._task_counter = 0
        self._report_counter = 0
        self.latest: Optional[str] = None   # the time of the latest information received (reports, radio, positions)

    # --- timeline --------------------------------------------------------------------

    def _log(self, kind: str, text: str, **extra) -> None:
        self.timeline.append({"seq": len(self.timeline) + 1, "time": self._ml_state.get("generated_at"),
                              "type": kind, "text": text, **extra})

    def _recompute(self, event: Optional[dict] = None) -> dict:
        """Re-run the ML layer. Returns the previous forecast, for `_log_forecast_changes`."""
        before = {f["service_id"]: f for f in self._ml_state.get("forecast", [])}
        self._ml_state = self.engine.add_event(event) if event else self.engine.state()
        return before

    def _log_forecast_changes(self, before: dict) -> None:
        after = {f["service_id"]: f for f in self._ml_state["forecast"]}
        reported = {s["id"] for s in self._ml_state["services"] if s["degradation_now"] > 0}
        for service_id, item in after.items():
            if service_id not in before:
                self._log("forecast", "תחזית: " + item["text"], service_id=service_id,
                          event_ids=item["event_ids"])
        for service_id, item in before.items():
            if service_id not in after and service_id not in reported:
                self._log("forecast_cleared", "ירד מהתחזית: {}".format(item["service_name"]),
                          service_id=service_id, event_ids=item["event_ids"])

    # --- events ----------------------------------------------------------------------

    def add_event(self, event: dict) -> dict:
        """Store a validated event and recompute the ML state. Returns the enriched event."""
        previous = self.events.get(event["id"])
        self.events[event["id"]] = event
        forecast_before = self._recompute(event)
        self._seen(event["timestamp"])
        self._log_arrival(event, previous)
        self._log_forecast_changes(forecast_before)
        return self.enriched_event(event["id"])

    def ml_state(self) -> dict:
        """The ML layer's latest output: incidents, scores, forecast (what the inference loop compares)."""
        return self._ml_state

    def pace(self) -> dict:
        """How fast reports are coming in, at the time of the latest information received (ml/pace.py): the
        live average time between reports, against a normal hour for a city this size, learned from real calls."""
        from ml.grouping import parse_time
        from ml.pace import measure_pace
        stamps = [t for t in (self.latest, self._ml_state.get("generated_at")) if t]
        now = max(parse_time(t) for t in stamps) if stamps else None
        return measure_pace(list(self.events.values()), self._ml_state.get("incidents", []), now,
                            self.engine.city_population)

    def _log_arrival(self, event: dict, previous: Optional[dict]) -> None:
        ml = next(e for e in self._ml_state["events"] if e["id"] == event["id"])
        if previous is None:
            self._log("event", "התקבל דיווח ({}): {}".format(event["source"], event["title"]),
                      event_ids=[event["id"]])
            if ml["related_event_ids"]:
                incident = next(i for i in self._ml_state["incidents"] if i["id"] == ml["incident_id"])
                self._log("incident", "{} קושר ל-{}: {}".format(
                    event["id"], ", ".join(ml["related_event_ids"]), incident["explanation"]),
                    event_ids=[event["id"]] + ml["related_event_ids"], incident_id=ml["incident_id"])
        elif previous.get("status") != event.get("status"):
            self._log("event_status", "{}: הסטטוס עודכן ל-{}".format(event["title"], event["status"]),
                      event_ids=[event["id"]])

    def enriched_event(self, event_id: str) -> dict:
        ml = next(e for e in self._ml_state["events"] if e["id"] == event_id)
        return {
            **self.events[event_id],
            "related_event_ids": ml["related_event_ids"],
            "incident_id": ml["incident_id"],
            "duplicate_of": ml["duplicate_of"],
            "confidence": ml["confidence"],
            "risk": ml["risk"],
            # critical sites close to it (a power, water, health or communications site), and what each carries
            "near_sites": ml.get("near_sites", []),
        }

    def enriched_events(self) -> List[dict]:
        """All events, highest risk first."""
        return [self.enriched_event(event_id) for event_id in self._ml_state["priority"]]

    # --- services and resources ------------------------------------------------------

    def services(self) -> List[dict]:
        live = {s["id"]: s for s in self._ml_state["services"]}
        out = []
        for service in self.scenario["services"]:
            status = live.get(service["id"], {})
            out.append({
                **service,
                "status": status.get("status", "ok"),
                "protected": status.get("protected", False),
                "degradation_now": status.get("degradation_now", 0.0),
                "degradation_expected": status.get("degradation_expected", 0.0),
                "event_ids": status.get("event_ids", []),
                "depends_on": [d["from"] for d in self.scenario["dependencies"] if d["to"] == service["id"]],
                # a critical site: what fails in the next hour if it goes down (scope city / half / areas)
                "if_down": status.get("if_down"),
                "zone_m": status.get("zone_m"),          # its sensitive zone: a physical report inside it counts it
            })
        return out

    # --- tasks -----------------------------------------------------------------------

    def suggestions(self) -> List[dict]:
        if not self.events:
            return []
        base = {"events": self.enriched_events(), "incidents": self._ml_state["incidents"],
                "services": self.services(), "forecast": self._ml_state["forecast"]}
        out = playbook.suggest(base, self.resources, list(self.tasks.values()), what_if=self.engine.what_if)
        for s in out:
            # who the report goes to: the body named by the rule, else the one whose units do this
            a = self.agency(s.pop("agency_id", None), s.get("resource_type"))
            s["agency"] = {"id": a["id"], "name": a["name"]} if a else None
            # other bodies that can do the same job: the console offers them as alternatives (POST /tasks agency_id)
            alts = [self.agency(x) for x in s.pop("alt_agency_ids", [])]
            s["alternatives"] = [{"id": x["id"], "name": x["name"]} for x in alts if x and (not a or x["id"] != a["id"])]
        return out

    def create_task(self, data: dict) -> dict:
        """Create a task. With `suggestion_id`, missing fields come from that suggestion."""
        suggestion = None
        if data.get("suggestion_id"):
            suggestion = next((s for s in self.suggestions() if s["id"] == data["suggestion_id"]), None)
            if suggestion is None:
                raise KeyError("unknown or already handled suggestion: {}".format(data["suggestion_id"]))
        if data.get("resource_id") and data["resource_id"] not in self.resources:
            raise KeyError("unknown resource: {}".format(data["resource_id"]))
        source = suggestion or {}
        forward = None
        if data.get("forward"):
            # forwarded, not dispatched: the body that gets the report decides which of its units goes
            a = self.agency(data.get("agency_id") or (source.get("agency") or {}).get("id"),
                            None if data.get("agency_id") else source.get("resource_type"))
            if a is None:
                raise KeyError("no body to forward to: give agency_id")
            forward = {"agency_id": a["id"], "agency": a["name"], "sent_at": self.latest, "ack": None,
                       "note": (data.get("note") or "").strip() or None}     # what the commander sent with it
        auto = bool(data.get("auto"))
        self._task_counter += 1
        task = {
            "id": "T{}".format(self._task_counter),
            "title": data.get("title") or source.get("title"),
            "priority": data.get("priority") or source.get("priority") or "normal",
            "status": "open",
            "event_ids": data.get("event_ids") or source.get("event_ids") or [],
            "resource_id": None,
            "deadline": data.get("deadline"),
            "suggestion_id": source.get("id"),
            "action": source.get("action"),
            "created_at": self._ml_state.get("generated_at"),
            "forward": forward,
            # the AI's pick for this incident when the commander decided, and whether the commander took it
            "ai_pick": data.get("ai_pick"),
            # sent by the commander's "שליחה אוטומטית" switch, not by a click on this task
            "auto": auto,
        }
        self.tasks[task["id"]] = task
        if forward:
            self._log("task", "הדיווח הועבר ל{}{}: {}".format(forward["agency"], " (שליחה אוטומטית)" if auto else "", task["title"]),
                      task_id=task["id"], event_ids=task["event_ids"], agency_id=forward["agency_id"])
            return task
        self._log("task", "נוצרה משימה{}: {}".format(" (שליחה אוטומטית)" if auto else "", task["title"]), task_id=task["id"],
                  event_ids=task["event_ids"])
        if data.get("resource_id"):
            self.update_task(task["id"], {"resource_id": data["resource_id"]})
        return task

    def set_auto_forward(self, on: bool) -> None:
        if bool(on) == self.auto_forward:
            return
        self.auto_forward = bool(on)
        self._log("task", "שליחה אוטומטית הופעלה: הצעות יוצאות בלי לחכות לאישור" if on
                  else "שליחה אוטומטית כובתה: הצעות מחכות לאישור המפקד")

    def auto_send(self) -> List[dict]:
        """The commander's switch "שליחה אוטומטית" (auto_forward). While it is on, every suggestion that can go out in one
        step goes out by itself, life first: forwarded to its body (MDA, fire, police, ...), or sent to the unit it names.
        A suggestion with neither waits for the commander. Turning the switch on is the commander's approval (AGENTS.md
        rule 7); each task it sends says `auto: true`."""
        if not self.auto_forward:
            return []
        rank = {"critical": 0, "high": 1, "normal": 2}
        made, taken, skip = [], set(), set()
        for _ in range(60):
            pending = sorted((x for x in self.suggestions() if x["id"] not in skip), key=lambda x: rank.get(x.get("priority"), 3))
            pick = next((x for x in pending if x.get("agency")
                         or (x.get("suggested_resource_id") and x["suggested_resource_id"] not in taken)), None)
            if pick is None:
                break
            data = {"suggestion_id": pick["id"], "auto": True}
            if pick.get("agency"):
                data["forward"] = True
            else:
                data["resource_id"] = pick["suggested_resource_id"]
                taken.add(pick["suggested_resource_id"])
            try:
                made.append(self.create_task(data))
            except KeyError:
                skip.add(pick["id"])
        return made

    def update_task(self, task_id: str, changes: dict) -> dict:
        task = self.tasks[task_id]
        if "resource_id" in changes:
            new = changes["resource_id"]
            if new is not None and new not in self.resources:
                raise KeyError("unknown resource: {}".format(new))
            self._release(task)
            task["resource_id"] = new
            if new is not None:
                self.resources[new]["status"] = "assigned"
                self.resources[new]["task_id"] = task_id
                if task["status"] == "open":
                    task["status"] = "assigned"
                self._log("task", "{} שויך למשימה: {}".format(self.resources[new]["name"], task["title"]),
                          task_id=task_id, resource_id=new, event_ids=task["event_ids"])
                self._plan_trip(task)
            else:
                task.pop("field", None)
                if task["status"] == "assigned":
                    task["status"] = "open"
        old_status = task["status"]
        for key in ("title", "priority", "status", "deadline", "event_ids"):
            if key in changes and changes[key] is not None:
                task[key] = changes[key]
        if task["status"] != old_status and "status" in changes:
            self._log("task", "המשימה {}: {}".format(STATUS_TEXT[task["status"]], task["title"]),
                      task_id=task_id, event_ids=task["event_ids"])
        if task["status"] == "done" and task.get("action") and task.get("resource_id"):
            # the resource is what keeps the service running (a generator in place): it stays there
            self.resources[task["resource_id"]]["status"] = "in_use"
        elif task["status"] in ("done", "cancelled"):
            self._release(task)
        # a finished task with an action changes the picture: the generator is now in place
        in_effect = [t["action"] for t in self.tasks.values() if t.get("action") and t["status"] == "done"]
        if in_effect != self.engine.actions:
            self.engine.set_actions(in_effect)
            self._log_forecast_changes(self._recompute())
        return task

    def _release(self, task: dict) -> None:
        resource = self.resources.get(task.get("resource_id") or "")
        if resource and resource.get("task_id") == task["id"]:
            original = next(r for r in self.scenario["resources"] if r["id"] == resource["id"])
            resource["status"] = original.get("status", "available")
            resource.pop("task_id", None)

    # --- units in the field ----------------------------------------------------------

    def _destination(self, task: dict) -> Optional[dict]:
        """Where the unit of this task drives: the service it protects, else the task's most serious report."""
        service_id = (task.get("action") or {}).get("service_id")
        service = next((s for s in self.scenario["services"] if s["id"] == service_id), None)
        if service and service.get("location"):
            return {"lat": service["location"]["lat"], "lng": service["location"]["lng"], "name": service["name"]}
        risk = {e["id"]: e["risk"]["score"] for e in self._ml_state.get("events", [])}
        located = [self.events[i] for i in task["event_ids"] if i in self.events and self.events[i].get("location")]
        if not located:
            return None
        lead = max(located, key=lambda e: risk.get(e["id"], 0))
        where = lead["location"]
        return {"lat": where["lat"], "lng": where["lng"], "name": where.get("area") or lead["title"],
                "event_id": lead["id"]}

    def _plan_trip(self, task: dict) -> None:
        """The unit was just given this task: where it starts, the way there on real streets, the drive time.
        Only a unit that drives somewhere is tracked: one with a place of its own, sent to a place. The
        spokesperson or the backup phone lines get no trip and no radio reports; their task is just a task."""
        unit = self.resources[task["resource_id"]]
        start, end = unit.get("location"), self._destination(task)
        if not (start and end):
            task.pop("field", None)
            return
        way = routing.route(self.scenario.get("map"), start, end)
        task["field"] = {
            "unit_id": unit["id"], "phase": "dispatched", "phase_text": PHASE_TEXT["dispatched"],
            "from": {"lat": start["lat"], "lng": start["lng"], "name": unit.get("base") or unit["name"]},
            "to": end, "route": way["points"], "on_streets": way["on_streets"],
            "distance_km": round(way["metres"] / 1000, 1), "eta_minutes": routing.eta_minutes(way["metres"]),
            "remaining_km": round(way["metres"] / 1000, 1), "eta_left_minutes": routing.eta_minutes(way["metres"]),
            "updates": []}

    def acknowledge_forward(self, task_id: str, unit_id: Optional[str] = None, text: str = "",
                            at: Optional[str] = None) -> dict:
        """The body a report was forwarded to answers: it got it, and which of its units goes (or none is free).
        Comes from that body (its dispatch system); in the demo the simulated world answers (backend/field.py)."""
        task = self.tasks[task_id]
        forward = task.get("forward")
        if not forward:
            raise KeyError("task {} was not forwarded".format(task_id))
        if unit_id is not None and unit_id not in self.resources:
            raise KeyError("unknown resource: {}".format(unit_id))
        forward["ack"] = {"time": self._seen(at), "unit_id": unit_id, "text": text}
        unit = self.resources[unit_id]["name"] if unit_id else None
        self._log("task", "{} אישר/ה קבלה{}".format(forward["agency"], ": {} יוצא/ת".format(unit) if unit else ""),
                  task_id=task_id, event_ids=task["event_ids"], agency_id=forward["agency_id"])
        if unit_id and task["resource_id"] != unit_id and task["status"] not in ("done", "cancelled"):
            self.update_task(task_id, {"resource_id": unit_id})
        return task

    def report_phase(self, task_id: str, phase: str, text: str = "", by: str = "commander",
                     confidence: Optional[float] = None, eta_minutes: Optional[float] = None,
                     report_id: Optional[str] = None, agreement: Optional[str] = None,
                     at: Optional[str] = None) -> dict:
        """A unit says it is on its way, or that it arrived. Where it is comes only from its own position
        reports (report_position); arrived waits for the commander to confirm (confirm_arrival).
        Raises KeyError if the task has no unit in the field."""
        task = self.tasks[task_id]
        field = task.get("field")
        if not field or task["status"] in ("done", "cancelled"):
            raise KeyError("task {} has no unit in the field".format(task_id))
        unit = self.resources.get(field["unit_id"], {}).get("name", field["unit_id"])
        to = (field.get("to") or {}).get("name") or task["title"]
        changed = False
        if phase == "en_route" and field["phase"] in ("dispatched", "en_route"):
            changed = field["phase"] != "en_route"
            field["phase"] = "en_route"
        elif phase == "arrived" and field["phase"] in ("dispatched", "en_route"):
            field["phase"] = "arrived"
            field["arrived_ms"] = now_ms()
            changed = True
        if eta_minutes:
            field["eta_reported"] = eta_minutes
        field["phase_text"] = PHASE_TEXT[field["phase"]]
        field["updates"].append({"ms": now_ms(), "time": self._seen(at), "phase": phase, "text": text, "by": by,
                                 "confidence": confidence, "agreement": agreement, "report_id": report_id})
        if changed:
            what = "בדרך אל {}".format(to) if phase == "en_route" else "דיווחה שהגיעה אל {}, ממתין לאישור".format(to)
            self._log("field", "{} {}{}".format(unit, what, " (סווג על ידי AI)" if by == "ai" else ""),
                      task_id=task_id, resource_id=field["unit_id"], event_ids=task["event_ids"])
        return task

    def confirm_arrival(self, task_id: str, confirmed: bool = True) -> dict:
        """The commander confirms that the unit is really there (or says it is not there yet)."""
        task = self.tasks[task_id]
        field = task.get("field")
        if not field or field["phase"] != "arrived":
            raise ValueError("task {} has no arrival waiting for confirmation".format(task_id))
        unit = self.resources.get(field["unit_id"], {})
        if confirmed:
            field.update(phase="on_scene", phase_text=PHASE_TEXT["on_scene"], confirmed_ms=now_ms())
            if unit:
                unit["status"] = "in_use"
            self._log("field", "המפקד אישר: {} במקום".format(unit.get("name", field["unit_id"])),
                      task_id=task_id, resource_id=field["unit_id"], event_ids=task["event_ids"])
            if task["status"] in ("open", "assigned"):
                self.update_task(task_id, {"status": "in_progress"})
        else:
            # not there yet: it is still on its way; where exactly, its next position report will tell
            field.update(phase="en_route", phase_text=PHASE_TEXT["en_route"])
            self._log("field", "המפקד: {} עוד לא במקום".format(unit.get("name", field["unit_id"])),
                      task_id=task_id, resource_id=field["unit_id"], event_ids=task["event_ids"])
        field["updates"].append({"ms": now_ms(), "time": self.latest, "phase": field["phase"], "by": "commander",
                                 "text": "אישור הגעה" if confirmed else "עוד לא במקום"})
        return task

    def report_position(self, unit_id: str, lat: float, lng: float, at: Optional[str] = None) -> dict:
        """A unit's position, as its tracking device reports it. The map shows the last reported position;
        for a unit on its way, what is left of its route and the minutes left are worked out from it."""
        unit = self.resources[unit_id]                     # KeyError for an unknown unit
        unit["position"] = {"lat": lat, "lng": lng, "ms": now_ms(), "time": self._seen(at)}
        task = next((t for t in self.tasks.values() if t.get("resource_id") == unit_id
                     and t["status"] not in ("done", "cancelled") and t.get("field")), None)
        if task and task["field"].get("route") and task["field"]["phase"] in ("dispatched", "en_route"):
            metres, _ = routing.remaining(task["field"]["route"], lat, lng)
            task["field"]["remaining_km"] = round(metres / 1000, 1)
            task["field"]["eta_left_minutes"] = max(0, round(metres / 1000 / routing.SPEED_KMH * 60))
        return unit

    def _seen(self, at: Optional[str]) -> Optional[str]:
        """Information stamped `at` arrived: the latest time known moves forward to it. Without a stamp, the
        information is as recent as the latest known."""
        if at:
            if self.latest is None or datetime.fromisoformat(at) > datetime.fromisoformat(self.latest):
                self.latest = at
            return at
        return self.latest

    def add_field_report(self, text: str, source: Optional[str], classification: dict,
                         simulated: bool = False, at: Optional[str] = None) -> dict:
        """A radio message from the field, with what the classifier made of it. Applied at once when the
        classifier is sure; otherwise it waits for the commander (classify_report)."""
        self._report_counter += 1
        report = {"id": "R{}".format(self._report_counter), "ms": now_ms(), "time": self._seen(at), "source": source or "radio",
                  "text": text, "simulated": simulated, "classification": classification,
                  "status": "needs_review"}
        c = classification or {}
        if c.get("phase") in ("en_route", "arrived") and c.get("task_id") in self.tasks \
                and (c.get("confidence") or 0) >= AUTO_APPLY:
            try:
                self.report_phase(c["task_id"], c["phase"], text, c.get("by") or "ai", c.get("confidence"),
                                  c.get("eta_minutes"), report["id"], c.get("agreement"), at=report["time"])
                report["status"] = "applied"
            except KeyError:
                pass
        # anything else waits for the commander, chatter included: "we need another ambulance" or "the road is
        # blocked" matters, and a status update the classifier missed must not disappear
        self.field_reports.append(report)
        if report["status"] == "needs_review":
            self._log("field", "הודעת קשר מחכה למפקד: {}".format(text), report_id=report["id"])
        return report

    def classify_report(self, report_id: str, task_id: Optional[str], phase: str) -> dict:
        """The commander classifies a radio message the classifier was not sure about."""
        report = next((r for r in self.field_reports if r["id"] == report_id), None)
        if report is None:
            raise KeyError("unknown field report: {}".format(report_id))
        if phase == "ignore":
            report["status"] = "ignored"
        else:
            if task_id not in self.tasks:
                raise KeyError("unknown task: {}".format(task_id))
            ai = report.get("classification") or {}
            self.report_phase(task_id, phase, report["text"], "commander", None, None, report_id,
                              "commander_agreed_with_ai" if ai.get("task_id") == task_id and ai.get("phase") == phase
                              else "commander")
            report["status"] = "classified"
        report["classified_by_commander"] = {"task_id": task_id, "phase": phase}
        return report

    # --- how far to trust the models, measured live ---------------------------------------

    def quality(self) -> dict:
        """The radio classifier and the commander vs the AI, since the scenario started. Counted, not estimated."""
        reports = self.field_reports
        agreement: Dict[str, int] = {}
        for r in reports:
            level = (r.get("classification") or {}).get("agreement") or "none"
            agreement[level] = agreement.get(level, 0) + 1
        checked = [r for r in reports if r.get("classified_by_commander") and (r.get("classification") or {}).get("task_id")]
        corrected = [r for r in checked if r["classified_by_commander"]["task_id"] != r["classification"]["task_id"]
                     or r["classified_by_commander"]["phase"] != r["classification"].get("phase")]
        picks = [t["ai_pick"] for t in self.tasks.values() if t.get("ai_pick")]
        return {
            "radio": {"messages": len(reports), "agreement": agreement,
                      "auto_applied": sum(1 for r in reports if r.get("status") == "applied"),
                      "to_commander": sum(1 for r in reports if r.get("status") in ("needs_review", "classified", "ignored")),
                      "commander_checked_ai_guess": len(checked), "commander_corrected_ai": len(corrected)},
            # followed_ai: took the console's recommendation (the life-first task, explained by the AI)
            "commander": {"decisions": len(picks), "followed_ai": sum(1 for p in picks if p["followed"]),
                          "chose_other": sum(1 for p in picks if not p["followed"]),
                          # where the AI's own blind pick differed from the recommendation, and the commander took it
                          "ai_disagreed": sum(1 for p in picks if p.get("ai_own") and p["ai_own"] != p["suggestion_id"]),
                          "took_ai_own": sum(1 for p in picks if p.get("took_ai_own")
                                             and p.get("ai_own") != p["suggestion_id"])},
        }

    # --- the whole picture -----------------------------------------------------------

    def state(self) -> dict:
        """One object with everything. The dashboard and the AI briefing both read this."""
        tasks = list(self.tasks.values())
        suggestions = self.suggestions()
        open_critical = [t for t in tasks if t["priority"] == "critical"
                         and t["resource_id"] is None and t["status"] not in ("done", "cancelled")]
        critical_suggestions = [s for s in suggestions if s["priority"] == "critical"]
        return {
            "generated_at": self._ml_state.get("generated_at"),
            "scenario_id": self.scenario["scenario_id"],
            # the city on screen; `map` = a real map to draw under it (frontend/public/<map>), or null
            "city": dict(self.scenario.get("city") or {}, map=self.scenario.get("map")),
            "priority": self._ml_state["priority"],
            "events": self.enriched_events(),
            "incidents": self._ml_state["incidents"],
            "services": self.services(),
            "forecast": self._ml_state["forecast"],
            # the models behind the links and the danger, with how they were tested (from their files)
            "models": self._ml_state.get("models"),
            # the dependencies between services as the scenario gives them (impact, delay_min, backup_min, note):
            # why the chain reaction takes the minutes it takes
            "dependencies": self.scenario.get("dependencies", []),
            # functional continuity: what still works, who is without power or water, what fails next
            "continuity": self._ml_state.get("continuity"),
            # how fast reports are coming in now, against a normal hour for a city this size (learned from real
            # 911 calls), a surge when it is more than chance, and the incidents that may still draw repeat calls
            "pace": self.pace(),
            "quality": self.quality(),
            "suggested_tasks": suggestions,
            "tasks": tasks,
            # the commander's switch: true = suggestions go out by themselves (store.auto_send), false = they wait
            "auto_forward": self.auto_forward,
            "resources": list(self.resources.values()),
            # who a report can be forwarded to (backend/agencies.json)
            "agencies": self.agencies,
            "timeline": self.timeline,
            # radio messages from units, newest last, with what the classifier made of them
            "field_reports": self.field_reports[-40:],
            "server_ms": now_ms(),          # to tell how old a reported position is
            # the time of the latest information received, as its sender stamped it: the product does not
            # compute a clock of its own
            "clock": {"latest": self.latest, "server_ms": now_ms()},
            "summary": {
                "events": len(self.events),
                "incidents": len(self._ml_state["incidents"]),
                "unassigned_critical_tasks": len(open_critical) + len(critical_suggestions),
                "pending_suggestions": len(suggestions),
                "unverified_event_ids": [e["id"] for e in self._ml_state["events"]
                                         if "needs_verification" in e["confidence"]["flags"]],
                "arrivals_to_confirm": [t["id"] for t in tasks if (t.get("field") or {}).get("phase") == "arrived"
                                        and t["status"] not in ("done", "cancelled")],
                "reports_to_classify": [r["id"] for r in self.field_reports if r["status"] == "needs_review"],
                "units_en_route": [t["resource_id"] for t in tasks if (t.get("field") or {}).get("phase") == "en_route"
                                   and t["status"] not in ("done", "cancelled")],
            },
        }


def load_event_schema() -> dict:
    return json.loads(EVENT_SCHEMA_FILE.read_text(encoding="utf-8"))
