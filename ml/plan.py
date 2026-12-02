"""Two futures from the same live state, and the plan that changes the second one.

The city keeps a few backup units of its own: a mobile generator, a backup call centre on landlines. In a crisis
more services are at risk than there are units, so which service gets which unit is a real decision. This module
tries every placement of the free units on the services they can keep running, runs the next hour once per
placement with the same cascade simulation as the forecast (cascade.simulate), and keeps the placement with the
least projected harm.

A unit helps only from the minute it gets there (cascade.simulate `restored_at`): what fails before that still
fails, and what its service would have taken down later is saved. So the harm is counted minute by minute over the
hour (residents affected x damage x criticality / 5, the same weights as cascade.harm_index, for every minute the
damage lasts), and arriving sooner counts. A unit can be left out (`exclude`) to see the plan the city has without
it. Nothing here is learned or scripted: both futures are the forecast, run without and with the plan, from the live
state; the units, where they are and which are busy come from the state too.
"""
from __future__ import annotations

import itertools
import math
from typing import Dict, Iterable, List, Optional

from . import cascade
from . import config as cfg
from .grouping import distance_m

FREE = ("available", "standby")


def drive_minutes(a: dict, b: dict) -> int:
    """Minutes to drive from a to b before a route exists (backend/routing.py uses the same rule of thumb)."""
    km = distance_m(a, b) / 1000 * cfg.DRIVE_DETOUR
    return max(1, int(round(cfg.DRIVE_GET_GOING_MIN + km / cfg.DRIVE_KMH * 60)))


def _is_power(graph, service_id: str) -> bool:
    service = graph.services.get(service_id, {})
    return service.get("kind") == "power" or service_id.startswith("svc-power-sub") or service_id == "svc-power-main"


def can_back_up(unit_type: str, service_id: str, graph, damaged: Iterable[str]) -> bool:
    """Can a unit of this type keep this service running (config.BACKUP_UNITS)? A unit that drives needs the service to
    have a place. A generator helps a site whose power supply is down: a power service it depends on is damaged (the
    site itself may have been reported down, or be about to go down). It does not power a substation."""
    rule = cfg.BACKUP_UNITS.get(unit_type)
    service = graph.services.get(service_id, {})
    if not rule or (rule.get("activate_min") is None and not service.get("location")):
        return False
    if rule.get("services") is not None and service_id not in rule["services"]:
        return False
    if rule.get("through_power"):
        down = set(damaged)
        feeds = [e["from"] for e in graph.edges if e["to"] == service_id]
        if _is_power(graph, service_id) or not any(_is_power(graph, f) and f in down for f in feeds):
            return False
    return True


def _weight(graph, service_id: str) -> float:
    service = graph.services.get(service_id, {})
    return service.get("population_served", 0) * service.get("criticality", 3) / 5


def curve(graph, result: Dict[str, dict], restored: Optional[Dict[str, float]] = None,
          horizon: int = cfg.HORIZON_MIN) -> List[int]:
    """Projected harm at every minute of the hour: a service counts from the minute the damage reaches it until a
    unit brings it back."""
    restored = restored or {}
    out = []
    for t in range(horizon + 1):
        total = 0.0
        for sid, st in result.items():
            if st["level"] < cfg.MIN_NEW_DAMAGE or st["at"] > t:
                continue
            back = restored.get(sid)
            if back is not None and t >= back:
                continue
            total += st["level"] * _weight(graph, sid)
        out.append(round(total))
    return out


def hour_harm(points: List[int]) -> int:
    """The harm of the hour: the minute-by-minute harm, averaged over the hour (same units as harm_index)."""
    return round(sum(points) / len(points)) if points else 0


def timeline(engine, result: Dict[str, dict], restored: Optional[Dict[str, float]] = None,
             units: Optional[Dict[str, str]] = None) -> List[dict]:
    """What happens when, in one future: each service the damage reaches (minute, how hard, who it serves) and each
    service a unit brings back (minute, by which unit)."""
    items = []
    for sid, st in result.items():
        if st["level"] < cfg.MIN_NEW_DAMAGE:
            continue
        residents, areas = engine.residents_of([sid])
        items.append({"minute": max(0, int(math.ceil(st["at"]))), "service_id": sid, "name": engine.graph.name(sid),
                      "level": round(st["level"], 2),
                      "status": "down" if st["level"] >= cfg.SITE_DOWN_LEVEL else "degraded",
                      "residents": residents, "areas": areas, "chain": st["chain"], "reported": st["hops"] == 0})
    for sid, minute in (restored or {}).items():
        if sid in result:                    # it did go down first: it comes back when the unit gets there
            items.append({"minute": max(0, int(math.ceil(minute))), "service_id": sid, "name": engine.graph.name(sid),
                          "restored_by": (units or {}).get(sid)})
    items.sort(key=lambda i: (i["minute"], "restored_by" in i, -i.get("level", 0)))
    return items


def arrival(unit: dict, service: dict) -> Optional[int]:
    """Minutes until the unit keeps the service running: its activation time, or the drive from where it is."""
    rule = cfg.BACKUP_UNITS.get(unit["type"], {})
    if rule.get("activate_min") is not None:
        return int(rule["activate_min"])
    if not unit.get("at") or not service.get("location"):
        return None
    return drive_minutes(unit["at"], service["location"])


def _units(resources: Iterable[dict], tasks: Iterable[dict], exclude: Iterable[str]) -> List[dict]:
    busy = {t.get("resource_id") for t in tasks if t.get("resource_id") and t.get("status") not in ("done", "cancelled")}
    left_out = set(exclude or [])
    out = []
    for r in resources:
        if r.get("type") not in cfg.BACKUP_UNITS:
            continue
        free = r.get("status") in FREE and r["id"] not in busy
        out.append({"id": r["id"], "name": r.get("name"), "type": r["type"], "free": free, "excluded": r["id"] in left_out,
                    "at": r.get("position") or r.get("location"),
                    "why_not": None if free else ("במשימה" if r["id"] in busy else "לא זמינה")})
    return out


def _placements(options: Dict[str, List[tuple]]) -> Iterable[Dict[str, tuple]]:
    """Every placement: each unit at one of its services or staying put, one unit per service."""
    ids = list(options)
    for combo in itertools.product(*[[None] + options[u] for u in ids]):
        services = [c[0] for c in combo if c]
        if len(services) != len(set(services)):
            continue
        yield {u: c for u, c in zip(ids, combo) if c}


def best_plan(engine, resources: Iterable[dict], tasks: Iterable[dict] = (), exclude: Iterable[str] = (),
              playbook: Optional[List[dict]] = None, now=None) -> dict:
    """Both futures of the next hour, and the placement of the free backup units that makes the second one least
    harmful. playbook: [{"unit_type", "service_id"}], the placement the playbook's rules would make, for comparison."""
    now_dt = engine._now(now)
    direct = engine._direct_damage(now_dt)
    forced = engine._forced()
    graph = engine.graph
    without = cascade.simulate(graph, direct, engine.edge_overrides, forced_ok=forced)
    curve0 = curve(graph, without)
    harm0 = hour_harm(curve0)

    units = _units(resources, tasks, exclude)
    free = [u for u in units if u["free"] and not u["excluded"]]
    damaged = {sid for sid, hit in without.items() if hit["level"] >= cfg.MIN_NEW_DAMAGE}
    options: Dict[str, List[tuple]] = {}
    for u in free:
        opts = []
        for sid in damaged:
            if sid in forced or not can_back_up(u["type"], sid, graph, damaged):
                continue
            eta = arrival(u, graph.services[sid])
            if eta is not None and eta <= cfg.HORIZON_MIN:
                opts.append((sid, eta))
        options[u["id"]] = sorted(opts, key=lambda o: o[1])
    by_id = {u["id"]: u for u in units}

    def evaluate(placement: Dict[str, tuple]) -> dict:
        restored = {sid: eta for sid, eta in placement.values()}
        result = cascade.simulate(graph, direct, engine.edge_overrides, forced_ok=forced, restored_at=restored)
        points = curve(graph, result, restored)
        return {"placement": placement, "restored": restored, "result": result, "curve": points, "harm": hour_harm(points)}

    def life(trial) -> float:
        # what the placement saves, weighted by criticality first (people's lives before comfort)
        saved = [sid for sid in without if sid not in trial["result"]] + list(trial["restored"])
        return sum((graph.services.get(s, {}).get("criticality") or 0) for s in saved)

    tried = []
    count = 1
    for ids in options.values():
        count *= len(ids) + 1
    if count <= cfg.PLAN_MAX_PLACEMENTS:
        tried = [evaluate(p) for p in _placements(options)]
    else:                                     # too many to try: place units one at a time, each where it saves most
        placement: Dict[str, tuple] = {}
        for uid in options:
            best = min(([evaluate(dict(placement, **{uid: o})) for o in options[uid]
                         if o[0] not in {v[0] for v in placement.values()}] or [evaluate(placement)]),
                       key=lambda t: t["harm"])
            placement = best["placement"]
        tried = [evaluate(placement)]
    tried.sort(key=lambda t: (t["harm"], -life(t), len(t["placement"]), sum(eta for _, eta in t["placement"].values())))
    chosen = tried[0] if tried else evaluate({})

    def assignments(trial) -> List[dict]:
        out = []
        for uid, (sid, eta) in trial["placement"].items():
            alone = cascade.simulate(graph, direct, engine.edge_overrides, forced_ok=forced, restored_at={sid: eta})
            saves = sorted((s for s in without if s not in alone and without[s]["level"] >= cfg.MIN_NEW_DAMAGE),
                           key=lambda s: without[s]["at"])
            fails_in = max(0, int(math.ceil(without[sid]["at"])))
            minutes = [max(0, int(math.ceil(without[s]["at"]))) for s in saves]
            # the site itself was down (or goes down) before the unit gets there: the unit brings it back at its minute
            back = sid in alone and alone[sid]["level"] >= cfg.MIN_NEW_DAMAGE
            residents = engine.residents_of(saves + ([sid] if back else []))[0] if (saves or back) else 0
            out.append({"unit_id": uid, "unit_name": by_id[uid]["name"], "unit_type": by_id[uid]["type"],
                        "service_id": sid, "service_name": graph.name(sid), "eta_minutes": eta,
                        "fails_in_minutes": fails_in, "in_time": eta <= fails_in,
                        # the latest the unit may set out and still save what it saves
                        "act_within_minutes": max(0, min(minutes) - eta) if minutes else None,
                        "saves": [{"service_id": s, "name": graph.name(s), "minute": max(0, int(math.ceil(without[s]["at"])))}
                                  for s in saves],
                        "brings_back": {"service_id": sid, "name": graph.name(sid), "minute": eta} if back else None,
                        "residents_saved": residents})
        return out

    def pct(harm: int) -> int:
        return round(100 * (harm0 - harm) / harm0) if harm0 else 0

    # the playbook's own placement, judged the same way
    compared = None
    if playbook:
        placement, taken = {}, set()
        for item in playbook:
            unit = next((u for u in free if u["type"] == item["unit_type"] and u["id"] not in placement), None)
            sid = item["service_id"]
            eta = arrival(unit, graph.services[sid]) if unit and sid in graph.services else None
            if eta is None or sid in taken:
                continue
            placement[unit["id"]] = (sid, eta)
            taken.add(sid)
        if placement:
            trial = evaluate(placement)
            compared = {"assignments": assignments(trial), "harm": trial["harm"], "avoided_pct": pct(trial["harm"]),
                        "same_as_plan": {k: v[0] for k, v in placement.items()} == {k: v[0] for k, v in chosen["placement"].items()}}

    names = {sid: by_id[uid]["name"] for uid, (sid, _) in chosen["placement"].items()}
    return {
        "generated_at": now_dt.isoformat(),
        "horizon_minutes": cfg.HORIZON_MIN,
        "units": [{k: u[k] for k in ("id", "name", "type", "free", "excluded", "why_not")} for u in units],
        "considered": len(tried),
        "plan": {"assignments": assignments(chosen), "harm": chosen["harm"], "avoided_pct": pct(chosen["harm"])},
        "playbook": compared,
        "futures": {
            "without": {"harm": harm0, "curve": curve0, "timeline": timeline(engine, without)},
            "with": {"harm": chosen["harm"], "curve": chosen["curve"],
                     "timeline": timeline(engine, chosen["result"], chosen["restored"], names),
                     "restored": {sid: eta for sid, eta in chosen["restored"].items()}},
        },
    }
