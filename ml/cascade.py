"""Cascade forecast: what gets hit in the next hour.

This is a simulation on the dependency graph, not a learned model. A degraded service
pushes damage to the services that depend on it, after the edge's delay and backup time.

Each edge "B depends on A" has three numbers:
    impact      how hard B is hit when A is fully down (0..1)
    delay_min   minutes until the damage reaches B
    backup_min  minutes B can hold on its own (generator, battery, manual mode)
"""
from __future__ import annotations

import heapq
import math
from typing import Dict, List, Optional

from . import config as cfg
from .grouping import ServiceGraph


def edge_params(edge: dict, overrides: Optional[dict] = None) -> dict:
    """Numbers for one edge: from the edge itself, else the overrides file, else defaults."""
    params = dict(cfg.DEFAULT_EDGE)
    params.update((overrides or {}).get("{}>{}".format(edge["from"], edge["to"]), {}))
    params.update({k: edge[k] for k in ("impact", "delay_min", "backup_min") if k in edge})
    return params


def simulate(graph: ServiceGraph, direct: Dict[str, dict], overrides: Optional[dict] = None,
             horizon: int = cfg.HORIZON_MIN, forced_ok: Optional[Dict[str, Optional[float]]] = None,
             restored_at: Optional[Dict[str, float]] = None) -> Dict[str, dict]:
    """Propagate damage along the graph.

    direct     {service_id: {"level": 0..1, "at": minutes from now (<=0 = already), "event_ids": [...]}}
               damage that events report directly.
    forced_ok  {service_id: minutes | None} services kept healthy by a commander action,
               for that many minutes from now (None = for the whole horizon).
    restored_at {service_id: minutes} a unit gets there at that minute and keeps the service running from then on
               (a mobile generator at a pump): damage that would reach it later never arrives, and it passes on
               only what its dependents feel before that minute (ml/plan.py).

    Returns {service_id: {"level", "at", "chain", "event_ids", "hops"}} - the worst damage
    each service reaches inside the horizon, when it arrives, and through which chain.
    """
    forced_ok = forced_ok or {}
    restored_at = restored_at or {}
    best: Dict[str, dict] = {}
    queue: List[tuple] = []
    counter = 0

    def offer(service_id, level, at, chain, event_ids, hops):
        nonlocal counter
        if service_id in forced_ok:
            until = forced_ok[service_id]
            if until is None:
                return                      # protected for the whole horizon
            at = max(at, until)             # protection only postpones the damage
        back = restored_at.get(service_id)
        if back is not None and at >= back:
            return                          # the unit is there first: this damage never arrives
        if at > horizon or level <= 0:
            return
        current = best.get(service_id)
        if current and (level < current["level"] - 1e-9
                        or (abs(level - current["level"]) <= 1e-9 and at >= current["at"])):
            return
        best[service_id] = {"level": level, "at": at, "chain": chain,
                            "event_ids": event_ids, "hops": hops}
        counter += 1
        heapq.heappush(queue, (-level, at, counter, service_id))

    for service_id, damage in direct.items():
        offer(service_id, damage["level"], damage.get("at", 0.0), [service_id],
              list(damage.get("event_ids", [])), 0)

    while queue:
        neg_level, at, _, service_id = heapq.heappop(queue)
        state = best.get(service_id)
        if not state or abs(state["level"] + neg_level) > 1e-9 or state["at"] != at:
            continue                        # a better entry replaced this one
        back = restored_at.get(service_id)
        for edge in graph.dependents.get(service_id, []):
            target = edge["to"]
            if target in state["chain"]:
                continue                    # no loops
            p = edge_params(edge, overrides)
            reach = at + p["delay_min"] + p["backup_min"]
            if back is not None and reach >= back:
                continue                    # back up before its dependents feel the loss
            offer(target, state["level"] * p["impact"], reach,
                  state["chain"] + [target], state["event_ids"], state["hops"] + 1)
    return best


def if_down(graph: ServiceGraph, service_id: str, residents_of, overrides: Optional[dict] = None,
            horizon: int = cfg.HORIZON_MIN, city_population: Optional[int] = None) -> dict:
    """What happens in the next hour if this site goes fully down now: every service the failure reaches
    (when, how hard, through which chain), the residents who lose a service, the neighbourhoods, and the scope:
    "city", "half", "areas" or "none". The same simulation as the forecast, started from this one site.

    residents_of(service_ids) -> (residents, [area names]): who those services supply (the engine knows the map)."""
    result = simulate(graph, {service_id: {"level": 1.0, "at": 0.0, "event_ids": []}}, overrides, horizon)
    hit = []
    for sid, st in result.items():
        if st["level"] < cfg.MIN_NEW_DAMAGE:
            continue
        hit.append({"service_id": sid, "name": graph.name(sid), "within_minutes": max(0, int(math.ceil(st["at"]))),
                    "level": round(st["level"], 2), "chain": st["chain"]})
    hit.sort(key=lambda h: (h["within_minutes"], -h["level"]))
    # residents lose a service only where it actually goes down; a partial hit (a network on batteries) is in `services`
    down = [h["service_id"] for h in hit if h["level"] >= cfg.SITE_DOWN_LEVEL]
    residents, areas = residents_of(down)
    share = residents / city_population if city_population else 0.0
    scope = ("city" if share >= cfg.SCOPE_CITY else "half" if share >= cfg.SCOPE_HALF
             else "areas" if residents else "none")
    return {"services": hit, "residents": residents, "areas": areas, "scope": scope}


def forecast(graph: ServiceGraph, direct: Dict[str, dict], confidence: Dict[str, float],
             overrides: Optional[dict] = None, horizon: int = cfg.HORIZON_MIN,
             forced_ok: Optional[dict] = None) -> List[dict]:
    """Damage that is expected but that no event has reported yet, most urgent first."""
    result = simulate(graph, direct, overrides, horizon, forced_ok)
    items = []
    for service_id, state in result.items():
        if state["hops"] == 0:
            continue                        # reported directly, not a forecast
        reported = direct.get(service_id, {}).get("level", 0.0)
        if service_id in (forced_ok or {}) and forced_ok[service_id] is None:
            reported = 0.0
        if state["level"] - reported < cfg.MIN_NEW_DAMAGE:
            continue
        service = graph.services.get(service_id, {})
        minutes = max(0, int(math.ceil(state["at"])))
        source_conf = min([confidence.get(e, 1.0) for e in state["event_ids"]] or [1.0])
        conf = source_conf * cfg.HOP_CONFIDENCE ** state["hops"]
        chain_names = " ← ".join(graph.name(s) for s in state["chain"])
        population = service.get("population_served")
        if minutes == 0:
            when = "כנראה כבר נפגע, בלי שהתקבל דיווח"
        else:
            when = "צפוי להיפגע בתוך כ-{} דקות".format(int(5 * round(minutes / 5)) or minutes)
        text = "{}: {}".format(graph.name(service_id), when)
        if population:
            text += " ({:,} תושבים)".format(population)
        text += ". שרשרת: {}".format(chain_names)
        items.append({
            "service_id": service_id,
            "service_name": graph.name(service_id),
            "within_minutes": minutes,
            "already_likely": minutes == 0,
            "expected_degradation": round(state["level"], 2),
            "criticality": service.get("criticality"),
            "population": population,
            "chain": state["chain"],
            "event_ids": state["event_ids"],
            "confidence": round(conf, 2),
            "text": text,
        })
    items.sort(key=lambda i: (-(i["expected_degradation"] * (i["criticality"] or 3)), i["within_minutes"]))
    return items


def harm_index(graph: ServiceGraph, result: Dict[str, dict]) -> float:
    """One number for comparing alternatives: residents affected, weighted by damage and criticality."""
    total = 0.0
    for service_id, state in result.items():
        service = graph.services.get(service_id, {})
        total += state["level"] * service.get("population_served", 0) * service.get("criticality", 3) / 5
    return round(total)
