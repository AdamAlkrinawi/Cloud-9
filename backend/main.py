"""Cloud-9 backend API.

Run from the repository root:
    uvicorn backend.main:app --reload --port 8000

Interactive docs: http://localhost:8000/docs
"""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import Body, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from jsonschema import Draft202012Validator
from pydantic import BaseModel, Field

from .assistant import Assistant
from .briefing import build_fallback
from .debrief import build_debrief
from .field import FieldDesk, RadioSim
from .inference import TICK_S, InferenceLoop
from .store import ROOT, TASK_PRIORITIES, TASK_STATUSES, Store, list_scenarios, load_event_schema
from .world import DEFAULT_SPEED, WorldClock

@asynccontextmanager
async def lifespan(_app):
    if assistant.available():          # load the local model now, not when the first report arrives
        from ai.briefing import warm_up
        asyncio.get_running_loop().run_in_executor(None, warm_up)
    clock = asyncio.create_task(_inference_clock())
    yield
    clock.cancel()


async def _inference_clock():
    """The inference loop's clock: the pace is measured again as the latest information moves on."""
    while True:
        await asyncio.sleep(TICK_S)
        try:
            await inference.tick()
        except Exception:                  # a bad tick must not stop the loop
            pass


app = FastAPI(title="Cloud-9 Unified Crisis Command Center", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

store = Store()
EVENT_SCHEMA = load_event_schema()
_validator = Draft202012Validator(EVENT_SCHEMA)
_OPENAPI_EVENT = {k: v for k, v in EVENT_SCHEMA.items() if not k.startswith("$")}


# --- live updates ---------------------------------------------------------------------

def current_state() -> dict:
    """The state object, plus what the AI assistant is doing right now (`assistant`)."""
    state = store.state()
    # the inference loop: how many times the ML ran, why, and what each run changed (backend/inference.py)
    state["inference"] = inference.status()
    state["assistant"] = assistant.status(state)
    # how far to trust each model: what it is, how it was tested, and what it got wrong since the start
    state["models"] = dict(state.get("models") or {}, llm=dict(assistant.quality(), evaluation=_evaluation()))
    return state


class Live:
    """Every change pushes the full state to all connected dashboards."""

    def __init__(self):
        self.clients: List[WebSocket] = []

    async def broadcast(self, reason: str) -> None:
        # the commander's "שליחה אוטומטית" switch: what is suggested now goes out before the state is pushed
        if store.auto_forward and reason != "briefing" and not reason.startswith("position:"):
            store.auto_send()
        message = {"type": "state", "reason": reason, "state": current_state()}
        for client in list(self.clients):
            try:
                await client.send_json(message)
            except Exception:
                if client in self.clients:
                    self.clients.remove(client)
        if reason != "briefing" and not reason.startswith(("position:", "inference")):
            assistant.changed()             # the picture changed: the briefing must be rewritten
            radio.sync()                    # a unit that was just sent starts driving (demo world)


live = Live()
inference = InferenceLoop(store, lambda reason: live.broadcast(reason))
assistant = Assistant(store.state, live.broadcast)
desk = FieldDesk(store, assistant.classify_field, live.broadcast)
world = WorldClock()                    # the simulated world's clock (backend/world.py), not the product's
radio = RadioSim(store, desk, world)


@app.websocket("/live")
async def live_socket(websocket: WebSocket):
    await websocket.accept()
    live.clients.append(websocket)
    try:
        await websocket.send_json({"type": "state", "reason": "connected", "state": current_state()})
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
    world.follow(event["timestamp"])      # simulation bookkeeping: the world is at least at its latest report
    # the fresh report wakes the inference loop: linked, the ML runs again on everything, the run says what changed
    return await inference.report(event)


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
    return current_state()


@app.get("/timeline", summary="What happened, in order: reports, links, forecasts, tasks")
def get_timeline():
    return store.timeline


@app.get("/briefing", summary="AI briefing for the commander")
def get_briefing():
    """The briefing `build_briefing(state)` from `ai/briefing.py` wrote for exactly the current
    state (a local language model; see backend/assistant.py). It never waits for the model:
    while the model is still writing, this returns the fallback briefing, built from the state
    without a model, with `"pending": true`; /live then pushes reason "briefing" when the AI
    version is ready. `source` says which one you got: "ai" or "fallback". If the model failed
    for this state, `error` says why.
    """
    state = store.state()
    if not state["events"]:
        raise HTTPException(409, "no events yet")
    written = assistant.briefing_for(state)
    if written:
        return written
    fallback = build_fallback(state)
    error = assistant.failure_for(state)
    if error:
        fallback["error"] = error
    elif assistant.available():
        fallback["pending"] = True
    return fallback


@app.get("/incidents/{incident_id}/advice", summary="What to do about one incident (procedures + AI)")
async def get_advice(incident_id: str):
    """Options for one incident: the procedures database (`ai/knowledge.py`, SQLite full-text
    search over the playbooks) finds the playbooks that fit the incident's reports, and the
    local model proposes 2-3 options, each following one of them (`source: "ai"`). Without the
    model the options are the playbooks' own steps (`source: "procedures"`). First call for an
    incident can take 15-30 s; then it is cached until that incident changes.
    Options are only options: a task exists after the commander approves it (`POST /tasks`).
    """
    if not store.events:
        raise HTTPException(409, "no events yet")
    try:
        return await assistant.advise(incident_id)
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))


class Question(BaseModel):
    question: str = Field(..., min_length=1, max_length=300)


@app.post("/ask", summary="Ask the assistant about the current situation (local model)")
async def post_ask(body: Question):
    """Free-text question from the commander, answered by the local model from the state and
    the procedures database (`ai/ask.py`). The answer cites event ids; every number and id in
    it is checked against the state, and an answer that fails the check is not shown.
    Takes 5-20 s. Nothing is executed: the answer is advice."""
    if not store.events:
        raise HTTPException(409, "no events yet")
    return await assistant.ask(body.question)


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
    title: Optional[str] = Field(None, description="Required unless suggestion_id is given")
    suggestion_id: Optional[str] = Field(None, description="Approve this suggested task")
    priority: Optional[str] = None
    event_ids: List[str] = []
    resource_id: Optional[str] = None
    deadline: Optional[str] = None
    forward: bool = Field(False, description="Forward the report to the body responsible (police, MDA, ...) "
                                             "instead of sending a unit: that body picks its unit")
    agency_id: Optional[str] = Field(None, description="Who to forward to (state.agencies); default: the suggestion's")
    note: Optional[str] = Field(None, max_length=400, description="The message sent with the forwarded report "
                                                                  "(the AI's draft, edited by the commander, or their own)")


class AutoForward(BaseModel):
    on: bool = Field(..., description="true: every suggestion that can go out in one step goes out by itself")


class ForwardAck(BaseModel):
    unit_id: Optional[str] = Field(None, description="The unit the body sends, or null if none is free")
    text: str = ""
    timestamp: Optional[str] = Field(None, description="When the body answered (ISO 8601)")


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


@app.get("/tasks/suggested", summary="Tasks the system suggests; nothing happens until one is approved")
def get_suggested_tasks():
    return store.suggestions()


@app.post("/tasks", status_code=201, summary="Create a task, or approve a suggested one")
async def post_task(body: TaskCreate):
    """Two ways to use it:

    - approve a suggestion: `{"suggestion_id": "...", "resource_id": "..."}` (title, priority and
      events are taken from the suggestion)
    - a task of your own: `{"title": "...", "priority": "critical", "event_ids": ["E6"]}`

    When a task that came from a suggestion with an `action` is marked `done`, the action takes
    effect: the service counts as protected and the forecast is recomputed.
    """
    if not body.title and not body.suggestion_id:
        raise HTTPException(422, "give a title or a suggestion_id")
    _check_task(body.priority, None)
    data = body.model_dump()
    if body.suggestion_id:
        # what the console recommended for this incident when the commander decided (the life-first rule, explained
        # by the AI), and what the AI picked by itself: measured, never enforced
        state = store.state()
        status = assistant.status(state)
        picks, choices = status.get("picks", {}), status.get("ai_choices", {})
        suggestion = next((s for s in state["suggested_tasks"] if s["id"] == body.suggestion_id), None)
        incident = next((e["incident_id"] for e in state["events"] if suggestion and e["id"] in suggestion["event_ids"]), None)
        if incident in picks:
            own = (choices.get(incident) or {}).get("suggestion_id")
            data["ai_pick"] = {"suggestion_id": picks[incident], "followed": picks[incident] == body.suggestion_id,
                               "ai_own": own, "took_ai_own": own is not None and own == body.suggestion_id}
    try:
        task = store.create_task(data)
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    await live.broadcast("task:{}".format(task["id"]))
    return task


@app.post("/auto-forward", summary="The commander's auto-send switch: suggestions go out without waiting")
async def post_auto_forward(body: AutoForward):
    """Off at the start. While on, every suggested task that can go out in one step goes out by itself, life first:
    forwarded to its body (MDA, fire, police, ...) or sent to the unit it names; such a task says `auto: true`.
    The commander turning the switch on is the approval (AGENTS.md rule 7). State: `auto_forward`."""
    store.set_auto_forward(body.on)
    await live.broadcast("auto_forward:{}".format("on" if body.on else "off"))
    return {"auto_forward": store.auto_forward, "tasks": [t for t in store.tasks.values() if t.get("auto")]}


class ModelSwitch(BaseModel):
    on: bool = Field(..., description="false: no language model until it is turned on again")


@app.post("/assistant", summary="Turn the local language model on or off while the server runs")
async def post_assistant(body: ModelSwitch):
    """The same as starting the server with CLOUD9_AI=off, without a restart: with the model off the briefing is the
    fallback, advice is the procedures' own steps, and radio messages from units are read by the rules alone (at
    once, instead of waiting for the model). The judges' demo tour (frontend DemoTour.jsx) turns it off while it
    runs, so its timing does not depend on the model, and back on when it ends. State: `assistant.enabled`."""
    assistant.enabled = body.on
    if body.on:
        assistant.changed()
    await live.broadcast("assistant:{}".format("on" if body.on else "off"))
    return {"enabled": assistant.available()}


@app.get("/debrief", summary="The debrief of the run (or of one incident): what happened when, how fast we responded")
def get_debrief(incident_id: Optional[str] = None):
    """From the timeline, the reports and the tasks only, no AI: every number can be checked (backend/debrief.py)."""
    state = current_state()
    if incident_id and incident_id not in {i["id"] for i in state["incidents"]}:
        raise HTTPException(404, "unknown incident: {}".format(incident_id))
    return build_debrief(state, incident_id)


@app.post("/tasks/{task_id}/acknowledge", summary="The body a report was forwarded to answers (which unit goes)")
async def acknowledge_task(task_id: str, body: ForwardAck):
    """From the dispatch system of the body the report was forwarded to (in the demo: the simulated world)."""
    if task_id not in store.tasks:
        raise HTTPException(404, "unknown task: {}".format(task_id))
    try:
        task = store.acknowledge_forward(task_id, body.unit_id, body.text, _stamp(body.timestamp))
    except KeyError as error:
        raise HTTPException(409, str(error.args[0]))
    await live.broadcast("ack:{}".format(task_id))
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


class Arrival(BaseModel):
    confirmed: bool = Field(True, description="true: the unit is there. false: not yet, it is still on its way.")


@app.post("/tasks/{task_id}/arrival", summary="Confirm that the unit of a task really arrived")
async def post_arrival(task_id: str, body: Arrival):
    """When a unit reports over the radio that it arrived, its task waits for this
    (`tasks[].field.phase == "arrived"`, listed in `summary.arrivals_to_confirm`). Confirmed: the unit is
    on scene and the task is in progress. Not confirmed: the unit is still on its way."""
    if task_id not in store.tasks:
        raise HTTPException(404, "unknown task: {}".format(task_id))
    try:
        task = store.confirm_arrival(task_id, body.confirmed)
    except ValueError as error:
        raise HTTPException(409, str(error))
    await live.broadcast("arrival:{}".format(task_id))
    return task


# --- where the units are -----------------------------------------------------------------

_EVAL_FILE = ROOT / "ai" / "eval_results.json"


_EVAL_CACHE: Dict[str, Any] = {"mtime": None, "summary": None}


def _evaluation() -> Optional[dict]:
    """The offline test of the language model (python3 -m ai.eval_advice writes ai/eval_results.json), summarised
    for the screen: the console's first action against "life first" (chosen by that rule: a regression check),
    `ai_own`: how often the model's own blind pick was the life-first task, its would-be unsafe picks, its invented
    numbers or ids, the distinct mistakes and the policy questions a person has to decide. None if never run."""
    try:
        mtime = _EVAL_FILE.stat().st_mtime
    except OSError:
        return None
    if _EVAL_CACHE["mtime"] == mtime:
        return _EVAL_CACHE["summary"]
    try:
        d = json.loads(_EVAL_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    acc = d.get("first_action_accuracy") or {}
    checks = d.get("checks") or {}
    own = d.get("ai_own_choice") or {}
    own_seen, own_mistakes = set(), []
    for m in own.get("mistakes") or []:
        key = (m.get("scenario"), m.get("incident_id"), m.get("pick"))
        if key not in own_seen:
            own_seen.add(key)
            own_mistakes.append(dict({k: m.get(k) for k in ("scenario", "incident", "kind", "gold_task", "pick_task")},
                                     reason=(m.get("reason") or "")[:160]))
    seen, mistakes = set(), []
    for m in d.get("mistakes") or []:
        key = (m.get("scenario"), m.get("incident_id"), m.get("pick"))
        if key not in seen:
            seen.add(key)
            mistakes.append(dict({k: m.get(k) for k in ("scenario", "incident", "kind", "gold_task", "pick_task")},
                                 said=(m.get("said") or "")[:160]))
    field = d.get("field") or {}
    summary = {
        "model": d.get("model"), "date": d.get("date"), "runs": d.get("runs"),
        "incidents": (d.get("counts") or {}).get("incidents"), "recommendations": (d.get("counts") or {}).get("recommendations"),
        "accuracy": acc.get("all"), "with_a_choice": acc.get("with_a_choice"), "by_scenario": acc.get("by_scenario"),
        "unsafe_mistakes": d.get("unsafe_mistakes"), "unsafe_chances": d.get("unsafe_chances"),
        "invented_rate": checks.get("invented_number_or_id_rate"), "dropped_rate": checks.get("dropped_or_replaced_rate"),
        "sentences_checked": checks.get("sentences_checked"),
        "runs_disagree": (d.get("runs_disagree") or {}).get("incidents"), "seconds": d.get("seconds"),
        "mistakes": mistakes[:6], "open_questions": [q.get("question") for q in d.get("open_questions") or []],
        # the model's own blind pick where there was a real choice (shown as agreement or disagreement, never applied)
        "ai_own": {"with_a_choice": own.get("with_a_choice"), "unsafe": own.get("unsafe"),
                   "unsafe_chances": own.get("unsafe_chances"), "agrees": own.get("agrees_with_the_rule"),
                   "named_none": own.get("named_none"), "mistakes": own_mistakes[:6]} if own else None,
        "field": {k: {x: (field.get(k) or {}).get(x) for x in ("messages", "applied", "applied_right", "applied_wrong", "by_agreement")}
                  for k in ("easy", "hard") if field.get(k)},
    }
    _EVAL_CACHE.update(mtime=mtime, summary=summary)
    return summary


def _stamp(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    try:
        datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(422, "timestamp must be ISO 8601, e.g. 2026-12-03T11:47:00+02:00")
    return value

class Position(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    timestamp: Optional[str] = Field(None, description="When the device took the position (ISO 8601)")


@app.post("/units/{unit_id}/position", summary="A unit's position from its tracking device")
async def post_position(unit_id: str, body: Position):
    """The map shows each unit at its last reported position (`resources[].position`). For a unit on its way,
    `tasks[].field.remaining_km` and `eta_left_minutes` are worked out from it along the unit's route."""
    try:
        unit = store.report_position(unit_id, body.lat, body.lng, at=_stamp(body.timestamp))
    except KeyError:
        raise HTTPException(404, "unknown unit: {}".format(unit_id))
    await live.broadcast("position:{}".format(unit_id))
    return unit


# --- radio messages from units in the field ----------------------------------------------

class FieldReport(BaseModel):
    text: str = Field(..., min_length=1, max_length=400, description="The message, as said on the radio")
    source: Optional[str] = Field(None, description="Where it came from, e.g. 'radio'")
    unit_id: Optional[str] = Field(None, description="The unit that sent it, if the channel says so")
    timestamp: Optional[str] = Field(None, description="When it was said (ISO 8601)")


@app.post("/field-reports", status_code=201, summary="A radio message from a unit in the field")
async def post_field_report(body: FieldReport):
    """The AI classifies the message (`ai/field.py`): which unit sent it (of the units the commander sent),
    and whether it is on its way or arrived. On its way is applied at once (the unit moves on the map);
    arrived waits for the commander's confirmation (`POST /tasks/{id}/arrival`). A message the classifier is
    not sure about is kept with `status: "needs_review"` for the commander to classify."""
    return await desk.receive(body.text, body.source, body.unit_id, at=_stamp(body.timestamp))


class FieldClassification(BaseModel):
    task_id: Optional[str] = Field(None, description="The task whose unit sent the message")
    phase: str = Field(..., description="'en_route', 'arrived' or 'ignore'")


@app.post("/field-reports/{report_id}/classify", summary="The commander classifies a radio message")
async def post_field_classify(report_id: str, body: FieldClassification):
    if body.phase not in ("en_route", "arrived", "ignore"):
        raise HTTPException(422, "phase must be 'en_route', 'arrived' or 'ignore'")
    try:
        report = store.classify_report(report_id, body.task_id, body.phase)
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    await live.broadcast("field:{}".format(report_id))
    return report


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
            world.follow(event["timestamp"])
            await inference.report(event, via="replay")
            self.sent += 1


replay = Replay()


@app.get("/scenarios", summary="Scenario files found in data/scenarios")
def get_scenarios():
    # driven_by "simulator": the scenario has no written reports, the 3D simulator writes them from what happens in it
    return [{"scenario_id": s["scenario_id"], "title": s["title"], "events": s["events"], "driven_by": s["driven_by"],
             "active": s["scenario_id"] == store.scenario["scenario_id"]} for s in list_scenarios()]


@app.get("/scenarios/{scenario_id}", summary="One scenario file: city, services, resources, events")
def get_scenario(scenario_id: str):
    """The whole file, for the 3D simulator: it places the services and sends the events itself."""
    match = [s for s in list_scenarios() if s["scenario_id"] == scenario_id]
    if not match:
        raise HTTPException(404, "unknown scenario: {}".format(scenario_id))
    return match[0]["_data"]


@app.post("/scenario/start", summary="Reset, then replay a scenario in time order")
async def scenario_start(speed: float = 20.0, scenario_id: Optional[str] = None):
    """`speed` = how many times faster than real time. 20 plays the 5-minute scenario in 15 seconds.
    `speed=0` loads every event at once. `scenario_id` switches to another file from `/scenarios`."""
    replay.stop()
    radio.reset()
    try:
        store.reset(scenario_id)
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    inference.reset()
    world.reset()
    world.speed = speed if speed > 0 else DEFAULT_SPEED      # the simulated world runs at this pace
    await live.broadcast("reset")
    if speed <= 0:
        events = sorted(store.scenario["events"], key=lambda e: e["timestamp"])
        for event in events:
            world.follow(event["timestamp"])
        await inference.reports(events, via="loaded")       # all at once: one run of the ML
        replay.sent = replay.total = len(store.events)
        await live.broadcast("scenario:loaded")
    else:
        replay.task = asyncio.create_task(replay.run(speed))
    return {"scenario_id": store.scenario["scenario_id"], "speed": speed,
            "events": len(store.scenario["events"])}


PACE = Query(None, gt=0, le=120, description="How many times faster than real time the simulated world runs "
                                              "(units driving, radio, the answers of the bodies)")


@app.post("/scenario/reset", summary="Clear all events and tasks")
async def scenario_reset(scenario_id: Optional[str] = None, speed: Optional[float] = PACE):
    """With `scenario_id`, also switch to that scenario's city (services, resources) without
    sending its events: the 3D simulator uses this and then posts the events itself. With `speed`, the
    simulated world runs at the simulator's pace (otherwise it keeps the pace it had)."""
    replay.stop()
    radio.reset()
    world.reset()
    try:
        store.reset(scenario_id)
    except KeyError as error:
        raise HTTPException(404, str(error.args[0]))
    inference.reset()
    if speed:
        world.speed = speed
    replay.sent = replay.total = 0
    await live.broadcast("reset")
    return {"ok": True, "scenario_id": store.scenario["scenario_id"], "speed": world.speed}


@app.post("/scenario/speed", summary="The pace of the simulated world")
async def scenario_speed(speed: float = Query(..., gt=0, le=120, description="How many times faster than real time")):
    """The 3D simulator's speed changed (its HUD): the simulated world in the server follows, so units drive, talk
    on the radio and the bodies answer at the same pace. Part of the simulation, not of the product."""
    world.speed = speed
    return {"speed": world.speed}


@app.get("/scenario/status")
def scenario_status():
    return {"scenario_id": store.scenario["scenario_id"], "running": replay.running(),
            "sent": replay.sent, "total": replay.total, "speed": world.speed}


@app.get("/health")
def health():
    return {"ok": True, "events": len(store.events), "ai": assistant.status()}


# --- static pages: attack simulations, and the built dashboard if there is one ---------------
# Registered last, so they never hide an API route.
app.mount("/simulations", StaticFiles(directory=str(ROOT / "data" / "simulations"), html=True),
          name="simulations")
if (ROOT / "frontend" / "dist" / "index.html").exists():          # cd frontend && npm run build
    app.mount("/", StaticFiles(directory=str(ROOT / "frontend" / "dist"), html=True), name="ui")
