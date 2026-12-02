"""The AI in the background, so the API never waits for the language model.

A local model needs several seconds for a briefing. Every change of the state (a report, a task) makes
the current briefing stale. After a short pause (reports come in bursts) the worker writes a
new one in a thread; when it is done, /live pushes a state message with reason "briefing" and
dashboards fetch GET /briefing again. GET /briefing returns the AI briefing written for exactly
the current state, otherwise the fallback with "pending": true while the model is writing. A
briefing is never served for a state it was not written for: after a task is approved the
numbers change, so the old text would be wrong.

Advice for one incident (GET /incidents/{id}/advice) is written on request and cached for that
incident's facts. The worker also writes it ahead: for the most urgent incident before the briefing,
for the other urgent ones after it, so opening them is instant.

Last, the model's own pick for each urgent incident with a real choice (ai/advice.py blind_pick): it thinks
before it answers (~10-20 s), so it runs after everything the commander waits for. It reaches the console in the
state (assistant.ai_choices) and in the advice served after it.

CLOUD9_AI=off turns the model off (tests, or a laptop without Ollama). Everything still works:
the fallback briefing, and advice made of the procedures' own steps.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import os
import time
from typing import Awaitable, Callable, Dict, Optional

DEBOUNCE_S = float(os.environ.get("CLOUD9_AI_DEBOUNCE", "2.0"))
PREFETCH_INCIDENTS = 8          # advice is written ahead for the urgent incidents, most urgent first
PREFETCH_MIN_SCORE = 30         # (its notes and formal titles too: the side bar's suggestions read them)
KEEP = 12


def fingerprint(value) -> str:
    text = json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


VOLATILE_FIELD = ("remaining_km", "eta_left_minutes")


def _steady_task(task: dict) -> dict:
    """A task without what changes with every position report."""
    field = task.get("field")
    if not field:
        return task
    return dict(task, field={k: v for k, v in field.items() if k not in VOLATILE_FIELD})


def _steady_resource(resource: dict) -> dict:
    return {k: v for k, v in resource.items() if k != "position"}


def state_key(state: dict) -> str:
    """Everything the briefing reads. The timeline only logs changes of the rest; the radio log and the
    server clock are not part of the picture the briefing describes."""
    steady = {k: v for k, v in state.items() if k not in ("timeline", "assistant", "field_reports", "server_ms", "clock")}
    steady["tasks"] = [_steady_task(t) for t in state.get("tasks", [])]
    steady["resources"] = [_steady_resource(r) for r in state.get("resources", [])]
    return fingerprint(steady)


def incident_key(state: dict, incident_id: str) -> str:
    incident = next((i for i in state["incidents"] if i["id"] == incident_id), None)
    if incident is None:
        raise KeyError("unknown incident: {}".format(incident_id))
    ids = set(incident["event_ids"])
    return fingerprint({
        "incident": incident,
        "events": [e for e in state["events"] if e["id"] in ids],
        "forecast": [f for f in state["forecast"] if ids & set(f["event_ids"])],
        "suggested": [s for s in state["suggested_tasks"] if ids & set(s["event_ids"])],
        "tasks": [_steady_task(t) for t in state["tasks"] if ids & set(t["event_ids"])],
        "free": sorted(r["id"] for r in state["resources"] if r.get("status") in ("available", "standby")),
    })


def _remember(cache: Dict[str, dict], key: str, value: dict) -> None:
    cache[key] = value
    while len(cache) > KEEP:
        cache.pop(next(iter(cache)))


class Assistant:
    def __init__(self, get_state: Callable[[], dict], announce: Callable[[str], Awaitable[None]],
                 enabled: Optional[bool] = None):
        self.get_state = get_state
        self.announce = announce
        if enabled is None:
            enabled = os.environ.get("CLOUD9_AI", "on").strip().lower() not in ("0", "off", "false", "no")
        self.enabled = enabled
        self.briefings: Dict[str, dict] = {}
        self.failed: Dict[str, str] = {}
        self.advice: Dict[str, dict] = {}
        # the model's blind pick per version of an incident's facts, kept even when its explanation then failed the
        # checks (that advice is not cached, so it is asked again; the pick is still what it would do first)
        self.choices: Dict[str, dict] = {}
        self.writing: Optional[str] = None          # what the worker is doing now, for the dashboard
        self.last_seconds: Optional[float] = None
        self._wake: Optional[asyncio.Event] = None
        self._worker: Optional[asyncio.Task] = None
        self._running: Dict[str, asyncio.Future] = {}
        # live measurement of the language model since the server started: every number and id it writes is
        # checked against the state; a sentence that fails is dropped or replaced, an answer that fails is not used
        self.metrics = {"briefings": 0, "advice": 0, "answers": 0, "sentences": 0, "rejected": 0,
                        "rejected_outputs": 0, "seconds": [], "own_agree": 0, "own_disagree": 0}

    # --- the ai package (owned by the AI team); missing = no model ---------------------

    def _load(self, module: str, name: str):
        if not self.enabled:
            return None
        try:
            mod = __import__(module, fromlist=[name])
        except ModuleNotFoundError as error:
            if error.name in ("ai", module):
                return None
            raise
        return getattr(mod, name, None)

    def available(self) -> bool:
        return self._load("ai.briefing", "build_briefing") is not None

    def model(self) -> Optional[str]:
        return getattr(__import__("ai.briefing", fromlist=["MODEL"]), "MODEL", None) if self.available() else None

    def _count(self, kind: str, result: dict) -> None:
        m = self.metrics
        m[kind] += 1
        checks = result.get("checks") or {}
        m["sentences"] += int(checks.get("sentences") or 0)
        m["rejected"] += len(checks.get("replaced") or checks.get("replaced_or_dropped") or []) + \
            len(result.get("dropped_sentences") or [])
        if result.get("source") not in (None, "ai"):
            m["rejected_outputs"] += 1                  # its answer was not used: the system's own fell back in
        if result.get("seconds") is not None:
            m["seconds"] = (m["seconds"] + [result["seconds"]])[-200:]
        own = result.get("ai_choice")
        if kind == "advice" and own:                    # its blind pick against the life-first rule's choice
            m["own_agree" if own.get("agrees") else "own_disagree"] += 1

    def quality(self) -> dict:
        """The language model, measured live (see `metrics`)."""
        m = self.metrics
        secs = sorted(m["seconds"])
        return {"model": self.model(), "local": True, "enabled": self.available(),
                "outputs": m["briefings"] + m["advice"] + m["answers"], "briefings": m["briefings"], "advice": m["advice"],
                "answers": m["answers"], "sentences_checked": m["sentences"], "sentences_rejected": m["rejected"],
                "outputs_rejected": m["rejected_outputs"],
                # where the incident had a real choice: the model's blind pick agreed with the life-first rule or not
                "own_choice": {"agree": m["own_agree"], "disagree": m["own_disagree"]},
                "median_seconds": secs[len(secs) // 2] if secs else None}

    def status(self, state: Optional[dict] = None) -> dict:
        """Shown in the state as `assistant`: is the model on, what is it doing now, and for each incident whose
        current facts it already advised on: `picks`, the recommended first task (advice options[0].suggestion_id,
        chosen by the life-first rule), and `ai_choices`, the task the model picked first by itself, blind
        (advice ai_choice: {suggestion_id, title, agrees, reason}; only where there was a real choice), and `notes`,
        the AI's checked sentence on why the first action comes first. The console uses them to say what to forward
        first, why, and where the AI would start elsewhere (shown, never applied)."""
        picks, choices, notes, titles = {}, {}, {}, {}
        for incident in (state or {}).get("incidents", []):
            try:
                key = incident_key(state, incident["id"])
            except KeyError:
                continue
            advice = self.advice.get(key)
            option = (advice or {}).get("options") or [{}]
            if option[0].get("suggestion_id"):
                picks[incident["id"]] = option[0]["suggestion_id"]
            choice = self.choices.get(key) or (advice or {}).get("ai_choice")
            if choice:
                choices[incident["id"]] = choice
            if (advice or {}).get("source") == "ai" and option[0].get("why"):
                notes[incident["id"]] = option[0]["why"]        # its checked sentence on why the first action comes first
            if (advice or {}).get("incident_title"):
                titles[incident["id"]] = advice["incident_title"]   # a formal title for the incident, checked
        return {"enabled": self.available(), "model": self.model(), "writing": self.writing,
                "last_seconds": self.last_seconds, "picks": picks, "ai_choices": choices, "notes": notes, "titles": titles}

    # --- the briefing ------------------------------------------------------------------

    def briefing_for(self, state: dict) -> Optional[dict]:
        return self.briefings.get(state_key(state))

    def failure_for(self, state: dict) -> Optional[str]:
        return self.failed.get(state_key(state))

    def changed(self) -> None:
        """Call (from async code) after every change of the state."""
        if not self.available():
            return
        if self._worker is None or self._worker.done():
            self._wake = asyncio.Event()
            self._worker = asyncio.get_running_loop().create_task(self._run())
        self._wake.set()

    async def _run(self) -> None:
        while True:
            await self._wake.wait()
            while self._wake.is_set():               # wait until the burst of changes is over
                self._wake.clear()
                await asyncio.sleep(DEBOUNCE_S)
            state = self.get_state()
            if not state["events"]:
                continue
            urgent = [i for i in sorted(state["incidents"], key=lambda i: -i["score"])
                      if i["score"] >= PREFETCH_MIN_SCORE][:PREFETCH_INCIDENTS]
            # first, what to do about the most urgent incident: the commander looks at it first,
            # and the briefing's headline recommends the same thing
            first = None
            if urgent:
                first = await self._prefetch(urgent[0]["id"], state)
                if self._wake.is_set():
                    continue
            key = state_key(state)
            if key not in self.briefings and key not in self.failed:
                build = self._load("ai.briefing", "build_briefing")
                self.writing = "briefing"
                started = time.time()
                try:
                    # a copy: the thread must not read lists the API keeps changing meanwhile
                    snapshot = copy.deepcopy(state)
                    briefing = await asyncio.to_thread(
                        lambda: build(snapshot, first=first) if first is not None else build(snapshot))
                    _remember(self.briefings, key, briefing)
                    self.last_seconds = round(time.time() - started, 1)
                    self._count("briefings", briefing)
                except Exception as error:      # the model is down or wrote nonsense: fallback
                    _remember(self.failed, key, "{}: {}".format(type(error).__name__, error))
                    if type(error).__name__ == "BriefingUnavailable":
                        self.metrics["rejected_outputs"] += 1      # most of its sentences failed the checks
                finally:
                    self.writing = None
                await self.announce("briefing")
            # then the other urgent incidents, unless the picture changed again
            for incident in urgent[1:]:
                if self._wake.is_set():
                    break
                await self._prefetch(incident["id"], state)
            # last, the model's own pick where there is a real choice (it thinks: slow), most urgent first
            for incident in urgent:
                if self._wake.is_set():
                    break
                await self._second(incident["id"], state)

    def _with_choice(self, key: str, advice: dict) -> dict:
        choice = self.choices.get(key)
        return dict(advice, ai_choice=choice) if choice and not advice.get("ai_choice") else advice

    async def second_opinion(self, incident_id: str, state: Optional[dict] = None) -> Optional[dict]:
        """The model's own pick for one incident (ai/advice.py blind_pick), once per version of its facts. Counted like
        the rest of its output: every sentence checked, and whether it agreed with the life-first rule."""
        state = state or self.get_state()
        key = incident_key(state, incident_id)
        if key in self.choices:
            return self.choices[key]
        pick = self._load("ai.advice", "blind_pick")
        if pick is None:
            return None
        self.writing = "choice:{}".format(incident_id)
        try:
            result = await asyncio.to_thread(pick, copy.deepcopy(state), incident_id)
        finally:
            if self.writing == "choice:{}".format(incident_id):
                self.writing = None
        if not result:                                   # no real choice there
            return None
        m = self.metrics
        checks = result.get("checks") or {}
        m["sentences"] += int(checks.get("sentences") or 0)
        m["rejected"] += len(checks.get("replaced_or_dropped") or [])
        own = result.get("ai_choice")
        if own:
            m["own_agree" if own.get("agrees") else "own_disagree"] += 1
            _remember(self.choices, key, own)
            await self.announce("choice")
        return own

    async def _second(self, incident_id: str, state: dict) -> None:
        try:
            await self.second_opinion(incident_id, state)
        except Exception:                               # the model is down: no second opinion this time
            pass

    async def _prefetch(self, incident_id: str, state: dict) -> Optional[dict]:
        try:
            return await self.advise(incident_id, state)
        except Exception:                               # the dashboard asks again, and sees the error
            return None

    # --- a radio message from a unit ---------------------------------------------------------

    async def classify_field(self, text: str, unit_id: Optional[str] = None) -> dict:
        """Which unit sent this radio message and what it says (ai/field.py). Without the model: the rules."""
        try:
            from ai.field import classify
        except ModuleNotFoundError:
            return {"task_id": None, "unit_id": None, "phase": "other", "eta_minutes": None, "by": "none",
                    "confidence": 0.0, "reason": "אין מסווג"}
        state = copy.deepcopy(self.get_state())
        return await asyncio.to_thread(classify, state, text, unit_id, None, not self.available())

    # --- a question from the commander ------------------------------------------------------

    async def explain_plan(self, plan: dict, full: Optional[dict] = None) -> dict:
        """One checked sentence on the plan for the two futures (ai/plan.py); without the model, the numbers said plainly."""
        try:
            from ai.plan import explain
        except ModuleNotFoundError:
            return {"sentence": "", "source": "none"}
        if not self.available():
            return explain(plan, full, offline=True)
        self.writing = "plan"
        try:
            return await asyncio.to_thread(explain, copy.deepcopy(plan), copy.deepcopy(full) if full else None)
        finally:
            if self.writing == "plan":
                self.writing = None

    async def ask(self, question: str) -> dict:
        """Answer one question about the current state (not cached: questions are free text)."""
        build = self._load("ai.ask", "answer")
        if build is None:
            return {"question": question, "answer": "מודל השפה כבוי, אז אין תשובה חופשית. התדריך והנהלים זמינים.",
                    "source": "none", "event_ids": [], "procedures": []}
        self.writing = "ask"
        try:
            result = await asyncio.to_thread(build, copy.deepcopy(self.get_state()), question)
            self._count("answers", result)
            return result
        finally:
            if self.writing == "ask":
                self.writing = None

    # --- advice for one incident -----------------------------------------------------------

    async def advise(self, incident_id: str, state: Optional[dict] = None) -> dict:
        """Options for one incident; written once per version of that incident's facts."""
        state = state or self.get_state()
        key = incident_key(state, incident_id)           # KeyError for an unknown incident
        if key in self.advice:
            return self._with_choice(key, self.advice[key])
        if key in self._running:
            return await asyncio.shield(self._running[key])
        build = self._load("ai.advice", "build_advice")
        if build is None:
            try:                                         # retrieval still works without a model
                from ai.advice import build_advice
            except ModuleNotFoundError:
                return {"incident_id": incident_id, "source": "none", "summary": "", "options": [],
                        "caution": "", "procedures": []}
            return build_advice(state, incident_id, offline=True)
        future = asyncio.get_running_loop().create_future()
        self._running[key] = future
        self.writing = "advice:{}".format(incident_id)
        try:
            # the explanation now; the model's own pick (slow: it thinks) later, in second_opinion
            result = await asyncio.to_thread(build, copy.deepcopy(state), incident_id, blind=False)
            self._count("advice", result)
            if result.get("ai_choice"):
                _remember(self.choices, key, result["ai_choice"])
            if result.get("source") == "ai":
                _remember(self.advice, key, result)
            future.set_result(result)
            return result
        except Exception as error:
            future.set_exception(error)
            future.exception()                           # retrieved here: nobody else may wait on it
            raise
        finally:
            self._running.pop(key, None)
            if self.writing == "advice:{}".format(incident_id):
                self.writing = None
