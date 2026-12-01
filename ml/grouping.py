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
from .semantic import DomainLexicon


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

    def downstream(self, service_ids: Iterable[str]) -> List[str]:
        """Every service that depends on these, directly or through others (nearest first)."""
        start = list(service_ids)
        seen, order, frontier = set(start), [], start
        while frontier:
            nxt = []
            for service_id in frontier:
                for edge in self.dependents.get(service_id, []):
                    if edge["to"] not in seen:
                        seen.add(edge["to"])
                        order.append(edge["to"])
                        nxt.append(edge["to"])
            frontier = nxt
        return order


_LEXICON = DomainLexicon()      # domain tags decide "local or city-wide", whatever scores the text


def _time_factor(minutes: float) -> float:
    if minutes > cfg.TIME_MAX_MIN:
        return 0.0
    if minutes <= cfg.TIME_FULL_MIN:
        return 1.0
    return 0.5 ** ((minutes - cfg.TIME_FULL_MIN) / cfg.TIME_HALFLIFE_MIN)


def pair_evidence(a: dict, b: dict, graph: ServiceGraph, semantic=None) -> dict:
    """The raw facts about a pair of events. Both scorers (trained model and rules) read this."""
    semantic = semantic or _LEXICON
    minutes = abs((parse_time(a["timestamp"]) - parse_time(b["timestamp"])).total_seconds()) / 60
    metres = distance_m(a["location"], b["location"]) if a.get("location") and b.get("location") else None

    best: Optional[Tuple[int, str, str]] = None
    for sa in a.get("affected_services", []):
        for sb in b.get("affected_services", []):
            hops = graph.hops(sa, sb)
            if hops is not None and (best is None or hops < best[0]):
                best = (hops, sa, sb)

    text_a, text_b = event_text(a), event_text(b)
    shared = _LEXICON.shared(text_a, text_b)
    return {
        "minutes": minutes,
        "metres": metres,
        "service": {0: 1.0, 1: 0.8, 2: 0.5}[best[0]] if best else 0.0,
        "service_pair": best,
        "semantic": float(semantic.similarity(text_a, text_b)),
        "shared_domains": shared,
        "networked": bool(set(shared) & set(cfg.NETWORK_DOMAINS)),
        "same_category": a.get("category") == b.get("category"),
    }


def rule_score(ev: dict) -> float:
    """Hand-written scorer: any one kind of evidence can link a pair, time weakens it."""
    geo = math.exp(-0.5 * (ev["metres"] / cfg.GEO_SIGMA_M) ** 2) if ev["metres"] is not None else 0.0
    sem = ev["semantic"]
    if ev["metres"] is not None and ev["service"] == 0 and not ev["networked"]:
        # a local kind of incident: the same words far away describe something else
        sem *= math.exp(-0.5 * (ev["metres"] / cfg.LOCAL_REACH_M) ** 2)
    evidence = 1 - (1 - cfg.W_GEO * geo) * (1 - cfg.W_SERVICE * ev["service"]) * (1 - cfg.W_SEMANTIC * sem)
    return _time_factor(ev["minutes"]) * evidence


def pair_link(a: dict, b: dict, graph: ServiceGraph, semantic=None, model=None) -> dict:
    """Link between two events: a score, whether they are linked, and the reasons.

    `model` is a trained `LinkModel`; without it the hand-written rules score the pair.
    """
    ev = pair_evidence(a, b, graph, semantic)
    minutes, metres = ev["minutes"], ev["metres"]
    if minutes > cfg.TIME_MAX_MIN:
        score, threshold = 0.0, 1.0
    elif model is not None:
        score, threshold = model.probability(ev), model.threshold
    else:
        score, threshold = rule_score(ev), cfg.LINK_THRESHOLD
    linked = score >= threshold

    reasons: List[dict] = []
    geo = math.exp(-0.5 * (metres / cfg.GEO_SIGMA_M) ** 2) if metres is not None else 0.0
    if geo >= 0.3:
        reasons.append({"type": "location", "strength": round(geo, 2),
                        "text": "אותו מקום (כ-{:.0f} מטר)".format(metres)})
    if ev["service_pair"]:
        hops, sa, sb = ev["service_pair"]
        text = ("שירות משותף: {}".format(graph.name(sa)) if hops == 0
                else "שירותים תלויים: {} ↔ {}".format(graph.name(sa), graph.name(sb)))
        reasons.append({"type": "service", "strength": ev["service"], "text": text})
    local_far = metres is not None and metres > cfg.LOCAL_REACH_M and not ev["networked"] and not ev["service"]
    if ev["semantic"] >= 0.5 and not local_far:
        shared = ev["shared_domains"]
        reasons.append({"type": "semantic", "strength": round(ev["semantic"], 2),
                        "text": "תוכן דומה" + (" ({})".format(", ".join(shared)) if shared else "")})
    if reasons:
        reasons.append({"type": "time", "strength": round(_time_factor(minutes), 2),
                        "text": "הפרש של {:.0f} דקות".format(minutes)})

    # A duplicate is the same occurrence reported again: same kind, same spot, minutes apart.
    # The wording does not have to match; two people describe one thing differently.
    shared_service = bool(ev["service_pair"]) and ev["service_pair"][0] == 0
    if metres is not None:
        same_spot = metres <= cfg.DUPLICATE_GEO_M
    else:
        same_spot = shared_service and ev["semantic"] >= cfg.DUPLICATE_SEMANTIC
    duplicate = ev["same_category"] and same_spot and minutes <= cfg.DUPLICATE_MAX_MIN

    return {
        "a": a["id"], "b": b["id"],
        "score": round(score, 3),
        "linked": linked,
        "kind": "duplicate" if (duplicate and linked) else "related",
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
