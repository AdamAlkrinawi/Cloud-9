"""Units in the field: radio messages in; where each unit is, and whether it is there, out.

`FieldDesk.receive(text)`: the AI classifies the message (ai/field.py: which unit, on its way or arrived; the
rules alone without a model), and the store applies it. "On its way" moves the unit on the map at once.
"Arrived" waits for the commander to confirm it (POST /tasks/{id}/arrival). A message the classifier is not
sure about waits for the commander to classify it (POST /field-reports/{id}/classify).

`RadioSim` is part of the simulated world, like the scenario replay, not of the product: in the demo nobody
drives and nobody is on the radio, so a unit the commander sends behaves like a real one. A moment after the
dispatch it says on the radio that it is on its way, then drives its route and its tracking device reports its
position every couple of seconds (POST /units/{id}/position does the same for a real feed); at the end it says
it arrived. The product only gets those messages and positions: the radio text goes through the same classifier
as a message typed by hand, and the map shows the last position reported. CLOUD9_RADIO_SIM=off turns it off.
"""
from __future__ import annotations

import asyncio
import os
from typing import Awaitable, Callable, Dict, Optional

from . import routing
from .store import Store, now_ms

DEPART_AFTER_S = 3.0        # from the dispatch to "on our way", in real seconds
PING_EVERY_S = 1.5          # how often a driving unit's tracking device reports, in real seconds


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
        """Call after every change: a unit that was just sent starts its drive, once."""
        if not self.enabled:
            return
        live = set()
        for task in list(self.store.tasks.values()):
            field = task.get("field")
            if not field or task["status"] in ("done", "cancelled") or not field.get("route"):
                continue
            key = (task["id"], field["unit_id"])
            live.add(key)
            if key not in self.timers:
                self.timers[key] = asyncio.get_running_loop().create_task(self._drive(task["id"], field["unit_id"]))
        for key in [k for k in self.timers if k not in live]:
            self.timers.pop(key).cancel()

    def _still(self, task_id: str, unit_id: str) -> Optional[dict]:
        task = self.store.tasks.get(task_id)
        field = (task or {}).get("field") or {}
        if not task or field.get("unit_id") != unit_id or task["status"] in ("done", "cancelled"):
            return None
        return task

    async def _drive(self, task_id: str, unit_id: str) -> None:
        """The unit in the world: answers on the radio, drives its route reporting its position, arrives."""
        await asyncio.sleep(DEPART_AFTER_S)
        task = self._still(task_id, unit_id)
        if not task:
            return
        field = task["field"]
        name = self.store.resources.get(unit_id, {}).get("name", unit_id)
        start, to, eta = (field.get("from") or {}).get("name"), (field.get("to") or {}).get("name"), field.get("eta_minutes")
        await self.desk.receive("{}: קיבלנו. יוצאים{} אל {}{}.".format(
            name, " מ" + start if start else "", to or task["title"],
            ", זמן הגעה משוער {} דקות".format(eta) if eta else ""), source="radio", simulated=True)
        route = list(field["route"])
        seconds = max(6.0, (eta or 1) * 60 / max(self.store.speed, 0.1))     # the drive, in real seconds
        started = asyncio.get_running_loop().time()
        while True:
            await asyncio.sleep(PING_EVERY_S)
            if not self._still(task_id, unit_id):
                return
            done = min(1.0, (asyncio.get_running_loop().time() - started) / seconds)
            lat, lng = routing.point_at(route, done)
            self.store.report_position(unit_id, lat, lng)
            await self.desk.announce("position:{}".format(unit_id))
            if done >= 1.0:
                break
        if self._still(task_id, unit_id):
            await self.desk.receive("{}: הגענו ל{}, מתחילים לטפל.".format(name, to or "אתר"), source="radio", simulated=True)
