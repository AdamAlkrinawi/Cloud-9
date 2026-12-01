"""Cloud-9 backend API.

Run from the repository root:
    uvicorn backend.main:app --reload --port 8000

Interactive docs: http://localhost:8000/docs
"""
from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import Body, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from jsonschema import Draft202012Validator
from pydantic import BaseModel, Field

from .store import TASK_PRIORITIES, TASK_STATUSES, Store, load_event_schema

app = FastAPI(title="Cloud-9 Unified Crisis Command Center", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

store = Store()
EVENT_SCHEMA = load_event_schema()
_validator = Draft202012Validator(EVENT_SCHEMA)
_OPENAPI_EVENT = {k: v for k, v in EVENT_SCHEMA.items() if not k.startswith("$")}


# --- live updates ---------------------------------------------------------------------

class Live:
    """Every change pushes the full state to all connected dashboards."""

    def __init__(self):
        self.clients: List[WebSocket] = []

    async def broadcast(self, reason: str) -> None:
        message = {"type": "state", "reason": reason, "state": store.state()}
        for client in list(self.clients):
            try:
                await client.send_json(message)
            except Exception:
                if client in self.clients:
                    self.clients.remove(client)


live = Live()


@app.websocket("/live")
async def live_socket(websocket: WebSocket):
    await websocket.accept()
    live.clients.append(websocket)
    try:
        await websocket.send_json({"type": "state", "reason": "connected", "state": store.state()})
        while True:
            await websocket.receive_text()      # keep the connection open; input is ignored
    except WebSocketDisconnect:
        pass
    finally:
        if websocket in live.clients:
            live.clients.remove(websocket)


# --- events ---------------------------------------------------------------------------

def _validate_event(event: Dict[str, Any]) -> None:
    errors = sorted(_validator.iter_errors(event), key=lambda e: list(e.path))
    if errors:
        raise HTTPException(status_code=422, detail=[
            {"field": "/".join(str(p) for p in e.path) or "(event)", "error": e.message} for e in errors])
    try:
        datetime.fromisoformat(event["timestamp"])
    except ValueError:
        raise HTTPException(status_code=422, detail=[
            {"field": "timestamp", "error": "must be ISO 8601, e.g. 2026-12-03T10:19:00+02:00"}])


@app.post("/events", status_code=201, summary="Ingest one event",
          openapi_extra={"requestBody": {"content": {"application/json": {"schema": _OPENAPI_EVENT}}}})
async def post_event(event: Dict[str, Any] = Body(...)):
    """Accepts an event that follows `data/schema/event.schema.json`.

    Posting an id that already exists replaces that event (use it for status changes).
    Returns the event with what the ML layer added: `related_event_ids`, `incident_id`,
    `confidence`, `risk`.
    """
    _validate_event(event)
    enriched = store.add_event(event)
    await live.broadcast("event:{}".format(event["id"]))
    return enriched


@app.get("/events", summary="All events, highest risk first")
def get_events():
    return store.enriched_events()


@app.get("/clusters", summary="Incidents: groups of related events, with the reasons")
def get_clusters():
    return store.state()["incidents"]


@app.get("/forecast", summary="Services expected to be hit in the next hour")
def get_forecast():
    return store.state()["forecast"]


@app.get("/services", summary="Services with live status and dependencies")
def get_services():
    return store.services()


@app.get("/resources", summary="Resources and availability")
def get_resources():
    return list(store.resources.values())


@app.get("/state", summary="Everything in one object (dashboard and AI briefing read this)")
def get_state():
    return store.state()


@app.get("/briefing", summary="AI briefing for the commander (built by ai/briefing.py)")
def get_briefing():
    """Calls `build_briefing(state)` from `ai/briefing.py` with the same object `/state` returns.

    The AI team owns that function; the backend only serves its result, so there is one server.
    Returns 503 until the function exists.
    """
    try:
        from ai.briefing import build_briefing
    except ModuleNotFoundError as error:
        if error.name not in ("ai", "ai.briefing"):
            raise
        raise HTTPException(503, "ai/briefing.py with build_briefing(state) is not implemented yet")
    return build_briefing(store.state())


# --- alternatives -----------------------------------------------------------------------

class Action(BaseModel):
    type: str = Field(..., description="'backup' (keep a service running) or 'restore' (service fixed)")
    service_id: str
    minutes: Optional[float] = Field(None, description="How long the backup lasts. Empty = the whole hour.")


class WhatIf(BaseModel):
    actions: List[Action]


@app.post("/what-if", summary="Compare the next hour with and without commander actions")
def post_what_if(body: WhatIf):
    known = {s["id"] for s in store.scenario["services"]}
    for action in body.actions:
        if action.type not in ("backup", "restore"):
            raise HTTPException(422, "action type must be 'backup' or 'restore'")
        if action.service_id not in known:
            raise HTTPException(404, "unknown service: {}".format(action.service_id))
    if not store.events:
        raise HTTPException(409, "no events yet")
    return store.engine.what_if([a.model_dump(exclude_none=True) for a in body.actions])


# --- tasks ------------------------------------------------------------------------------

class TaskCreate(BaseModel):
    title: str
    priority: str = "normal"
    event_ids: List[str] = []
    resource_id: Optional[str] = None
    deadline: Optional[str] = None


class TaskUpdate(BaseModel):
    title: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    event_ids: Optional[List[str]] = None
    resource_id: Optional[str] = None
    deadline: Optional[str] = None


def _check_task(priority: Optional[str], status: Optional[str]) -> None:
    if priority is not None and priority not in TASK_PRIORITIES:
        raise HTTPException(422, "priority must be one of {}".format(list(TASK_PRIORITIES)))
    if status is not None and status not in TASK_STATUSES:
        raise HTTPException(422, "status must be one of {}".format(list(TASK_STATUSES)))


@app.get("/tasks", summary="All tasks")
def get_tasks():
    return list(store.tasks.values())


@app.post("/tasks", status_code=201, summary="Create a task (the commander approved an action)")
async def post_task(body: TaskCreate):
    _check_task(body.priority, None)
    try:
        task = store.create_task(body.model_dump())
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    await live.broadcast("task:{}".format(task["id"]))
    return task


@app.patch("/tasks/{task_id}", summary="Assign a resource or change status")
async def patch_task(task_id: str, body: TaskUpdate):
    """Send only the fields that change. `"resource_id": null` un-assigns the resource."""
    if task_id not in store.tasks:
        raise HTTPException(404, "unknown task: {}".format(task_id))
    _check_task(body.priority, body.status)
    try:
        task = store.update_task(task_id, body.model_dump(exclude_unset=True))
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    await live.broadcast("task:{}".format(task_id))
    return task


# --- demo scenario ------------------------------------------------------------------------

class Replay:
    def __init__(self):
        self.task: Optional[asyncio.Task] = None
        self.sent = 0
        self.total = 0

    def running(self) -> bool:
        return self.task is not None and not self.task.done()

    def stop(self) -> None:
        if self.running():
            self.task.cancel()
        self.task = None

    async def run(self, speed: float) -> None:
        events = sorted(store.scenario["events"], key=lambda e: e["timestamp"])
        self.sent, self.total = 0, len(events)
        previous = None
        for event in events:
            moment = datetime.fromisoformat(event["timestamp"])
            if previous is not None:
                await asyncio.sleep(max(0.0, (moment - previous).total_seconds() / speed))
            previous = moment
            store.add_event(event)
            self.sent += 1
            await live.broadcast("event:{}".format(event["id"]))


replay = Replay()


@app.post("/scenario/start", summary="Reset, then replay the demo scenario in time order")
async def scenario_start(speed: float = 20.0):
    """`speed` = how many times faster than real time. 20 plays the 5-minute scenario in 15 seconds.
    `speed=0` loads every event at once."""
    replay.stop()
    store.reset()
    await live.broadcast("reset")
    if speed <= 0:
        for event in sorted(store.scenario["events"], key=lambda e: e["timestamp"]):
            store.add_event(event)
        replay.sent = replay.total = len(store.events)
        await live.broadcast("scenario:loaded")
    else:
        replay.task = asyncio.create_task(replay.run(speed))
    return {"scenario_id": store.scenario["scenario_id"], "speed": speed,
            "events": len(store.scenario["events"])}


@app.post("/scenario/reset", summary="Clear all events and tasks")
async def scenario_reset():
    replay.stop()
    store.reset()
    replay.sent = replay.total = 0
    await live.broadcast("reset")
    return {"ok": True}


@app.get("/scenario/status")
def scenario_status():
    return {"scenario_id": store.scenario["scenario_id"], "running": replay.running(),
            "sent": replay.sent, "total": replay.total}


@app.get("/health")
def health():
    return {"ok": True, "events": len(store.events)}
