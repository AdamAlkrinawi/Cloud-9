"""Everything the backend knows, in memory.

One process, no database: enough for the hackathon and trivially reset between demo runs.
The ML layer (`ml.Engine`) owns grouping, scoring and the forecast; this store adds the
things the ML layer does not own: the raw events, tasks and resources.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

from ml import Engine

ROOT = Path(__file__).resolve().parent.parent
# Set CLOUD9_SCENARIO to another file to run a different scenario.
SCENARIO_FILE = Path(os.environ.get("CLOUD9_SCENARIO") or ROOT / "data" / "scenarios" / "scenario-1020.json")
EVENT_SCHEMA_FILE = ROOT / "data" / "schema" / "event.schema.json"

TASK_STATUSES = ("open", "assigned", "in_progress", "done", "cancelled")
TASK_PRIORITIES = ("critical", "high", "normal")


class Store:
    def __init__(self, scenario_file: Path = SCENARIO_FILE):
        self.scenario = json.loads(Path(scenario_file).read_text(encoding="utf-8"))
        self.reset()

    def reset(self) -> None:
        self.engine = Engine.from_scenario(self.scenario)
        self.events: Dict[str, dict] = {}
        self.tasks: Dict[str, dict] = {}
        self.resources: Dict[str, dict] = {r["id"]: dict(r) for r in self.scenario.get("resources", [])}
        self._ml_state: dict = self.engine.state()
        self._task_counter = 0

    # --- events ----------------------------------------------------------------------

    def add_event(self, event: dict) -> dict:
        """Store a validated event and recompute the ML state. Returns the enriched event."""
        self.events[event["id"]] = event
        self._ml_state = self.engine.add_event(event)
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
                "degradation_now": status.get("degradation_now", 0.0),
                "degradation_expected": status.get("degradation_expected", 0.0),
                "event_ids": status.get("event_ids", []),
                "depends_on": [d["from"] for d in self.scenario["dependencies"] if d["to"] == service["id"]],
            })
        return out

    # --- tasks -----------------------------------------------------------------------

    def create_task(self, data: dict) -> dict:
        if data.get("resource_id") and data["resource_id"] not in self.resources:
            raise KeyError("unknown resource: {}".format(data["resource_id"]))
        self._task_counter += 1
        task = {
            "id": "T{}".format(self._task_counter),
            "title": data["title"],
            "priority": data.get("priority") or "normal",
            "status": "open",
            "event_ids": data.get("event_ids") or [],
            "resource_id": None,
            "deadline": data.get("deadline"),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        self.tasks[task["id"]] = task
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
            elif task["status"] == "assigned":
                task["status"] = "open"
        for key in ("title", "priority", "status", "deadline", "event_ids"):
            if key in changes and changes[key] is not None:
                task[key] = changes[key]
        if task["status"] in ("done", "cancelled"):
            self._release(task)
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
        open_critical = [t for t in tasks if t["priority"] == "critical"
                         and t["resource_id"] is None and t["status"] not in ("done", "cancelled")]
        return {
            "generated_at": self._ml_state.get("generated_at"),
            "priority": self._ml_state["priority"],
            "events": self.enriched_events(),
            "incidents": self._ml_state["incidents"],
            "services": self.services(),
            "forecast": self._ml_state["forecast"],
            "tasks": tasks,
            "resources": list(self.resources.values()),
            "summary": {
                "events": len(self.events),
                "incidents": len(self._ml_state["incidents"]),
                "unassigned_critical_tasks": len(open_critical),
                "unverified_event_ids": [e["id"] for e in self._ml_state["events"]
                                         if "needs_verification" in e["confidence"]["flags"]],
            },
        }


def load_event_schema() -> dict:
    return json.loads(EVENT_SCHEMA_FILE.read_text(encoding="utf-8"))
