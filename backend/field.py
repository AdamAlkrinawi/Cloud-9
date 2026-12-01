"""Units in the field: radio messages in; where each unit is, and whether it is there, out.

`FieldDesk.receive(text)`: the AI classifies the message (ai/field.py: which unit, on its way or arrived; the
rules alone without a model), and the store applies it. "On its way" moves the unit on the map at once.
"Arrived" waits for the commander to confirm it (POST /tasks/{id}/arrival). A message the classifier is not
sure about waits for the commander to classify it (POST /field-reports/{id}/classify).

`RadioSim` is part of the simulated world, like the scenario replay, not of the product: in the demo nobody is
on the radio, so a unit the commander sends reports like a real one would. A moment after the dispatch it says
it is on its way; when its drive is over it says it arrived. The messages are plain text and go through the
same classifier as a message typed by hand. CLOUD9_RADIO_SIM=off turns it off.
"""
from __future__ import annotations

import asyncio
import os
from typing import Awaitable, Callable, Dict, Optional

from .store import Store, now_ms

DEPART_AFTER_S = 3.0        # from the dispatch to "on our way", in real seconds


class FieldDesk:
    def __init__(self, store: Store, classify: Callable[..., Awaitable[dict]],
                 announce: Callable[[str], Awaitable[None]]):
        self.store, self.classify, self.announce = store, classify, announce

    async def receive(self, text: str, source: Optional[str] = None, unit_id: Optional[str] = None,
                      simulated: bool = False) -> dict:
        classification = await self.classify(text, unit_id)
        report = self.store.add_field_report(text, source, classification, simulated=simulated)
        await self.announce("field:{}".format(report["id"]))
        return report


class RadioSim:
    def __init__(self, store: Store, desk: FieldDesk, enabled: Optional[bool] = None):
        self.store, self.desk = store, desk
        if enabled is None:
            enabled = os.environ.get("CLOUD9_RADIO_SIM", "on").strip().lower() not in ("0", "off", "false", "no")
        self.enabled = enabled
        self.timers: Dict[tuple, asyncio.Task] = {}

    def reset(self) -> None:
        for timer in self.timers.values():
            timer.cancel()
        self.timers.clear()

    def sync(self) -> None:
        """Call after every change: schedules the next message of every unit on a task, once."""
        if not self.enabled:
            return
        live = set()
        for task in list(self.store.tasks.values()):
            field = task.get("field")
            if not field or task["status"] in ("done", "cancelled"):
                continue
            key = (task["id"], field["unit_id"])
            if field["phase"] == "dispatched":
                live.add(key + ("go",))
                self._once(key + ("go",), DEPART_AFTER_S, self._went, task["id"], field["unit_id"])
            elif field["phase"] == "en_route" and field.get("trip"):
                trip = field["trip"]
                left = max(0.5, (trip["started_ms"] + trip["duration_ms"] - now_ms()) / 1000)
                live.add(key + ("there", trip["started_ms"]))
                self._once(key + ("there", trip["started_ms"]), left, self._there, task["id"], field["unit_id"])
        for key in [k for k in self.timers if k not in live]:
            self.timers.pop(key).cancel()

    def _once(self, key, delay, fn, task_id, unit_id):
        if key in self.timers:
            return

        async def later():
            await asyncio.sleep(delay)
            task = self.store.tasks.get(task_id)
            field = (task or {}).get("field") or {}
            if not task or field.get("unit_id") != unit_id or task["status"] in ("done", "cancelled"):
                return
            text = fn(task, field)
            if text:
                await self.desk.receive(text, source="radio", simulated=True)
        self.timers[key] = asyncio.get_running_loop().create_task(later())

    def _name(self, field: dict) -> str:
        return self.store.resources.get(field["unit_id"], {}).get("name", field["unit_id"])

    def _went(self, task: dict, field: dict) -> Optional[str]:
        if field["phase"] != "dispatched":
            return None
        start = (field.get("from") or {}).get("name")
        to = (field.get("to") or {}).get("name") or task["title"]
        eta = field.get("eta_minutes")
        return "{}: קיבלנו. יוצאים{} אל {}{}.".format(
            self._name(field), " מ" + start if start else "", to,
            ", זמן הגעה משוער {} דקות".format(eta) if eta else "")

    def _there(self, task: dict, field: dict) -> Optional[str]:
        if field["phase"] != "en_route":
            return None
        to = (field.get("to") or {}).get("name") or task["title"]
        return "{}: הגענו ל{}, מתחילים לטפל.".format(self._name(field), to)
