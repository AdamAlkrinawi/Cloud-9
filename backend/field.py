"""Units in the field: radio messages in; where each unit is, and whether it is there, out.

`FieldDesk.receive(text)`: the AI classifies the message (ai/field.py: which unit, on its way or arrived; the
rules alone without a model), and the store applies it. "On its way" moves the unit on the map at once.
"Arrived" waits for the commander to confirm it (POST /tasks/{id}/arrival). A message the classifier is not
sure about waits for the commander to classify it (POST /field-reports/{id}/classify).

`RadioSim` is part of the simulated world, like the scenario replay, not of the product: in the demo nobody
drives and nobody is on the radio, so a unit the commander sends behaves like a real one. A moment after the
dispatch it says on the radio that it is on its way, then drives its route and its tracking device reports its
position about once a second, like a GPS tracker (POST /units/{id}/position does the same for a real feed); at
the end it says it arrived. The product only gets those messages and positions: the radio text goes through the
same classifier as a message typed by hand, and the map moves the unit only between positions it reported.
CLOUD9_RADIO_SIM=off turns it off.
"""
from __future__ import annotations

import asyncio
import os
from typing import Awaitable, Callable, Dict, Optional

from . import routing
from .store import Store, now_ms
from .world import WorldClock

# The waits are in the world's time, so they follow its pace (world.speed: the simulator's speed)
DEPART_AFTER_WORLD_S = 60.0  # from the dispatch to "on our way": a minute in the world
ANSWER_AFTER_WORLD_S = 45.0  # from forwarding a report to the answer of the body that got it
LONGEST_WAIT_S = 6.0         # however slow the world runs, a wait takes at most this many real seconds
SHORTEST_DRIVE_S = 5.0       # the shortest drive on screen, in real seconds (a unit around the corner still moves)
PING_EVERY_S = 1.0           # how often a driving unit's tracking device reports, in real seconds (GPS: about 1 Hz)


class FieldDesk:
    def __init__(self, store: Store, classify: Callable[..., Awaitable[dict]],
                 announce: Callable[[str], Awaitable[None]]):
        self.store, self.classify, self.announce = store, classify, announce

    async def receive(self, text: str, source: Optional[str] = None, unit_id: Optional[str] = None,
                      simulated: bool = False, at: Optional[str] = None) -> dict:
        classification = await self.classify(text, unit_id)
        report = self.store.add_field_report(text, source, classification, simulated=simulated, at=at)
        await self.announce("field:{}".format(report["id"]))
        return report


class RadioSim:
    def __init__(self, store: Store, desk: FieldDesk, world: WorldClock, enabled: Optional[bool] = None):
        self.store, self.desk, self.world = store, desk, world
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
        # a report forwarded to a body (police, MDA, ...): that body answers, and sends its nearest free unit
        free = self._free_units()
        for task in list(self.store.tasks.values()):
            forward = task.get("forward")
            if not forward or task["status"] in ("done", "cancelled") or task.get("resource_id"):
                continue
            agency = self.store.agency(forward["agency_id"]) or {"resource_types": []}
            ack = forward.get("ack")
            if ack and (ack.get("unit_id") or not any(u["type"] in agency["resource_types"] for u in free)):
                continue          # answered; or waiting in its queue until one of its units is free
            key = ("answer", task["id"], 1 if ack else 0)      # the first answer, or a unit freed up for the queue
            if key in self.timers and self.timers[key].done():
                del self.timers[key]
            if key not in self.timers:
                self.timers[key] = asyncio.get_running_loop().create_task(self._answer(task["id"]))
        # a unit with no open task, away from its base (it finished, or its task was cancelled): it drives home
        busy = {t.get("resource_id") for t in self.store.tasks.values() if t["status"] not in ("done", "cancelled")}
        for unit in self.store.resources.values():
            pos, base = unit.get("position"), unit.get("location")
            if pos and base and unit["id"] not in busy and routing.straight_m(pos, base) > 30:
                key = ("home", unit["id"])
                live.add(key)
                if key not in self.timers:
                    self.timers[key] = asyncio.get_running_loop().create_task(self._home(unit["id"]))
        for key in [k for k in self.timers if k not in live and k[0] != "answer"]:
            self.timers.pop(key).cancel()
        for key in [k for k in self.timers if k[0] == "answer" and self.timers[k].done()]:
            del self.timers[key]             # an answer runs to its end (it announces itself, which syncs again)

    def _real_s(self, world_s: float) -> float:
        """World seconds -> real seconds at the world's pace, at most LONGEST_WAIT_S."""
        return min(LONGEST_WAIT_S, world_s / max(self.world.speed, 0.1))

    def _free_units(self) -> list:
        busy = {t.get("resource_id") for t in self.store.tasks.values() if t["status"] not in ("done", "cancelled")}
        return [u for u in self.store.resources.values() if u.get("status") in ("available", "standby") and u["id"] not in busy]

    async def _answer(self, task_id: str) -> None:
        """The body the report was forwarded to answers, as its dispatch system would: it got the report, and
        which unit goes (its free unit nearest to the place), or that none is free now (then it goes in its queue)."""
        await asyncio.sleep(self._real_s(ANSWER_AFTER_WORLD_S))
        task = self.store.tasks.get(task_id)
        if not task or not task.get("forward") or task["status"] in ("done", "cancelled") or task.get("resource_id"):
            return
        agency = self.store.agency(task["forward"]["agency_id"]) or {"name": task["forward"]["agency"], "resource_types": []}
        desk = agency.get("desk") or agency["name"]
        where = self.store._destination(task)
        units = [u for u in self._free_units() if u["type"] in agency["resource_types"]]
        if where:
            units.sort(key=lambda u: routing.straight_m(u.get("position") or u.get("location") or where, where))
        unit = units[0] if units else None
        if unit:
            text = "{}: קיבלנו את הדיווח. {} יוצא/ת.".format(desk, unit["name"].split(" — ")[0])
        elif agency["resource_types"]:
            text = "{}: קיבלנו את הדיווח. אין כרגע יחידה פנויה, הדיווח בתור.".format(desk)
        else:
            text = "{}: קיבלנו את הדיווח ומטפלים.".format(desk)
        self.store.acknowledge_forward(task_id, unit["id"] if unit else None, text, at=self.world.now_iso())
        await self.desk.announce("ack:{}".format(task_id))

    def _still(self, task_id: str, unit_id: str) -> Optional[dict]:
        task = self.store.tasks.get(task_id)
        field = (task or {}).get("field") or {}
        if not task or field.get("unit_id") != unit_id or task["status"] in ("done", "cancelled"):
            return None
        return task

    async def _drive(self, task_id: str, unit_id: str) -> None:
        """The unit in the world: answers on the radio, drives its route reporting its position, arrives."""
        await asyncio.sleep(self._real_s(DEPART_AFTER_WORLD_S))
        task = self._still(task_id, unit_id)
        if not task:
            return
        field = task["field"]
        name = self.store.resources.get(unit_id, {}).get("name", unit_id)
        start, to, eta = (field.get("from") or {}).get("name"), (field.get("to") or {}).get("name"), field.get("eta_minutes")
        await self.desk.receive("{}: קיבלנו. יוצאים{} אל {}{}.".format(
            name, " מ" + start if start else "", to or task["title"],
            ", זמן הגעה משוער {} דקות".format(eta) if eta else ""), source="radio", simulated=True, at=self.world.now_iso())
        route = list(field["route"])
        seconds = max(SHORTEST_DRIVE_S, (eta or 1) * 60 / max(self.world.speed, 0.1))     # the drive, in real seconds
        started = asyncio.get_running_loop().time()
        while True:
            await asyncio.sleep(PING_EVERY_S)
            if not self._still(task_id, unit_id):
                return
            done = min(1.0, (asyncio.get_running_loop().time() - started) / seconds)
            lat, lng = routing.point_at(route, done)
            self.store.report_position(unit_id, lat, lng, at=self.world.now_iso())
            await self.desk.announce("position:{}".format(unit_id))
            if done >= 1.0:
                break
        if self._still(task_id, unit_id):
            await self.desk.receive("{}: הגענו ל{}, מתחילים לטפל.".format(name, to or "אתר"), source="radio", simulated=True,
                                    at=self.world.now_iso())

    async def _home(self, unit_id: str) -> None:
        """Back to base along the streets, reporting its position on the way."""
        unit = self.store.resources[unit_id]
        start, base = unit["position"], unit["location"]
        way = routing.route(self.store.scenario.get("map"), start, base)
        seconds = max(SHORTEST_DRIVE_S, routing.eta_minutes(way["metres"]) * 60 / max(self.world.speed, 0.1))
        started = asyncio.get_running_loop().time()
        done = 0.0
        while done < 1.0:
            await asyncio.sleep(PING_EVERY_S)
            done = min(1.0, (asyncio.get_running_loop().time() - started) / seconds)
            lat, lng = routing.point_at(way["points"], done)
            self.store.report_position(unit_id, lat, lng, at=self.world.now_iso())
            await self.desk.announce("position:{}".format(unit_id))
