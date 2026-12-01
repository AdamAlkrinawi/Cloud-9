"""Model 1 - grouping: which reports belong to the same incident.

For every pair of events we compute a link score in 0..1 from three kinds of evidence
(same place, connected services, similar text), weakened by the time gap between them.
Pairs at or above the threshold are linked; an incident is a set of linked events.
Every link keeps its reasons, so the dashboard and the LLM can say *why* events are related.
"""
from __future__ import annotations

import math
from datetime import datetime
from typing import Dict, Iterable, List, Optional, Tuple

from . import config as cfg
from .semantic import DomainLexicon, char_overlap


def parse_time(value) -> datetime:
    return value if isinstance(value, datetime) else datetime.fromisoformat(value)


def distance_m(a: dict, b: dict) -> float:
    """Great-circle distance in metres between two {lat, lng} points."""
    lat1, lat2 = math.radians(a["lat"]), math.radians(b["lat"])
    dlat, dlng = lat2 - lat1, math.radians(b["lng"] - a["lng"])
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def event_text(event: dict) -> str:
    return "{}. {}".format(event.get("title", ""), event.get("description", ""))


class ServiceGraph:
    """Services and "B depends on A" edges, as given in the scenario file."""

    def __init__(self, services: Iterable[dict], dependencies: Iterable[dict]):
        self.services: Dict[str, dict] = {s["id"]: s for s in services}
        self.edges: List[dict] = list(dependencies)
        self.dependents: Dict[str, List[dict]] = {}
        self._neighbours: Dict[str, set] = {}
        for edge in self.edges:
            self.dependents.setdefault(edge["from"], []).append(edge)
            self._neighbours.setdefault(edge["from"], set()).add(edge["to"])
            self._neighbours.setdefault(edge["to"], set()).add(edge["from"])

    def hops(self, a: str, b: str, limit: int = 2) -> Optional[int]:
        """Shortest path length between two services, ignoring direction. None if > limit."""
        if a == b:
            return 0
        frontier, seen = {a}, {a}
        for depth in range(1, limit + 1):
            frontier = {n for s in frontier for n in self._neighbours.get(s, ())} - seen
            if b in frontier:
                return depth
            seen |= frontier
        return None

    def name(self, service_id: str) -> str:
        return self.services.get(service_id, {}).get("name", service_id)


def _time_factor(minutes: float) -> float:
    if minutes > cfg.TIME_MAX_MIN:
        return 0.0
    if minutes <= cfg.TIME_FULL_MIN:
        return 1.0
    return 0.5 ** ((minutes - cfg.TIME_FULL_MIN) / cfg.TIME_HALFLIFE_MIN)


def pair_link(a: dict, b: dict, graph: ServiceGraph, semantic=None) -> dict:
    """Link score between two events, with the evidence behind it."""
    semantic = semantic or DomainLexicon()
    minutes = abs((parse_time(a["timestamp"]) - parse_time(b["timestamp"])).total_seconds()) / 60
    time_factor = _time_factor(minutes)
    reasons: List[dict] = []

    geo, metres = 0.0, None
    if a.get("location") and b.get("location"):
        metres = distance_m(a["location"], b["location"])
        geo = math.exp(-0.5 * (metres / cfg.GEO_SIGMA_M) ** 2)
        if geo >= 0.3:
            reasons.append({"type": "location", "strength": round(geo, 2),
                            "text": "אותו מקום (כ-{:.0f} מטר)".format(metres)})

    service, shared_service = 0.0, False
    best: Optional[Tuple[int, str, str]] = None
    for sa in a.get("affected_services", []):
        for sb in b.get("affected_services", []):
            hops = graph.hops(sa, sb)
            if hops is not None and (best is None or hops < best[0]):
                best = (hops, sa, sb)
    if best is not None:
        hops, sa, sb = best
        service = {0: 1.0, 1: 0.8, 2: 0.5}[hops]
        shared_service = hops == 0
        text = ("שירות משותף: {}".format(graph.name(sa)) if hops == 0
                else "שירותים תלויים: {} ↔ {}".format(graph.name(sa), graph.name(sb)))
        reasons.append({"type": "service", "strength": service, "text": text})

    text_a, text_b = event_text(a), event_text(b)
    sem = float(semantic.similarity(text_a, text_b))
    if sem >= 0.5:
        shared = semantic.shared(text_a, text_b) if hasattr(semantic, "shared") else []
        reasons.append({"type": "semantic", "strength": round(sem, 2),
                        "text": "תוכן דומה" + (" ({})".format(", ".join(shared)) if shared else "")})

    evidence = 1 - (1 - cfg.W_GEO * geo) * (1 - cfg.W_SERVICE * service) * (1 - cfg.W_SEMANTIC * sem)
    score = time_factor * evidence
    if reasons and time_factor > 0:
        reasons.append({"type": "time", "strength": round(time_factor, 2),
                        "text": "הפרש של {:.0f} דקות".format(minutes)})

    same_spot = shared_service or (metres is not None and metres <= cfg.DUPLICATE_GEO_M)
    duplicate = (a.get("category") == b.get("category") and same_spot
                 and (sem >= cfg.DUPLICATE_SEMANTIC or char_overlap(text_a, text_b) >= 0.5))

    return {
        "a": a["id"], "b": b["id"],
        "score": round(score, 3),
        "linked": score >= cfg.LINK_THRESHOLD,
        "kind": "duplicate" if (duplicate and score >= cfg.LINK_THRESHOLD) else "related",
        # "same occurrence" evidence is what lets one source corroborate another
        "co_located": round(max(geo, 1.0 if shared_service else 0.0), 3),
        "reasons": reasons,
    }


def build_incidents(events: List[dict], links: List[dict]) -> List[List[str]]:
    """Connected components over the linked pairs. Order follows event arrival."""
    parent = {e["id"]: e["id"] for e in events}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    order = {e["id"]: i for i, e in enumerate(events)}
    for link in links:
        if link["linked"]:
            ra, rb = find(link["a"]), find(link["b"])
            if ra != rb:
                # the earliest event stays the root, so incident ids are stable over time
                if order[ra] > order[rb]:
                    ra, rb = rb, ra
                parent[rb] = ra
    groups: Dict[str, List[str]] = {}
    for event in events:
        groups.setdefault(find(event["id"]), []).append(event["id"])
    return list(groups.values())
