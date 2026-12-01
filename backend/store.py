"""Everything the backend knows, in memory.

One process, no database: enough for the hackathon and trivially reset between demo runs.
The ML layer (`ml.Engine`) owns grouping, scoring and the forecast; this store adds the
things the ML layer does not own: the raw events, tasks, resources and the timeline.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Dict, List, Optional

from ml import Engine

from . import playbook

ROOT = Path(__file__).resolve().parent.parent
SCENARIO_DIR = ROOT / "data" / "scenarios"
# Set CLOUD9_SCENARIO to another file to start with a different scenario.
SCENARIO_FILE = Path(os.environ.get("CLOUD9_SCENARIO") or SCENARIO_DIR / "scenario-1020.json")
EVENT_SCHEMA_FILE = ROOT / "data" / "schema" / "event.schema.json"

TASK_STATUSES = ("open", "assigned", "in_progress", "done", "cancelled")
TASK_PRIORITIES = ("critical", "high", "normal")
STATUS_TEXT = {"open": "פתוחה", "assigned": "שויכה", "in_progress": "בביצוע",
               "done": "הושלמה", "cancelled": "בוטלה"}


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
                        "events": len(data.get("events", [])), "file": str(path), "_data": data})
        except (ValueError, KeyError):
            continue        # not a scenario file; ignore it
    return out


class Store:
    def __init__(self, scenario_file: Path = SCENARIO_FILE):
        self.scenario = json.loads(Path(scenario_file).read_text(encoding="utf-8"))
        self.reset()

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
        self._ml_state: dict = self.engine.state()
        self._task_counter = 0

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
        self._log_forecast_changes(forecast_before)
        return self.enriched_event(event["id"])

    def enriched_event(self, event_id: str) -> dict:
        ml = next(e for e in self._ml_state["events"] if e["id"] == event_id)
        return {
            **self.events[event_id],
            "related_event_ids": ml["related_event_ids"],
            "incident_id": ml["incident_id"],
            "duplicate_of": ml["duplicate_of"],
            "confidence": ml["confidence"],
            "risk": ml["risk"],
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
            })
        return out

    # --- tasks -----------------------------------------------------------------------

    def suggestions(self) -> List[dict]:
        if not self.events:
            return []
        base = {"events": self.enriched_events(), "incidents": self._ml_state["incidents"],
                "services": self.services(), "forecast": self._ml_state["forecast"]}
        return playbook.suggest(base, self.resources, list(self.tasks.values()),
                                what_if=self.engine.what_if)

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
        }
        self.tasks[task["id"]] = task
        self._log("task", "נוצרה משימה: {}".format(task["title"]), task_id=task["id"],
                  event_ids=task["event_ids"])
        if data.get("resource_id"):
            self.update_task(task["id"], {"resource_id": data["resource_id"]})
        return task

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
            elif task["status"] == "assigned":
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
            "suggested_tasks": suggestions,
            "tasks": tasks,
            "resources": list(self.resources.values()),
            "timeline": self.timeline,
            "summary": {
                "events": len(self.events),
                "incidents": len(self._ml_state["incidents"]),
                "unassigned_critical_tasks": len(open_critical) + len(critical_suggestions),
                "pending_suggestions": len(suggestions),
                "unverified_event_ids": [e["id"] for e in self._ml_state["events"]
                                         if "needs_verification" in e["confidence"]["flags"]],
            },
        }


def load_event_schema() -> dict:
    return json.loads(EVENT_SCHEMA_FILE.read_text(encoding="utf-8"))
