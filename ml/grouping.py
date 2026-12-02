"""Model 1 - grouping: which reports belong to the same incident.

For every pair of events we compute a link score in 0..1 from three kinds of evidence
(same place, connected services, similar text), weakened by the time gap between them.
Pairs at or above the threshold are linked; an incident is a set of linked events.
Every link keeps its reasons, so the dashboard and the LLM can say *why* events are related.
"""
from __future__ import annotations

import bisect
import math
from datetime import datetime
from typing import Dict, Iterable, List, Optional, Tuple

from . import config as cfg
from .semantic import DOMAIN_HE, DomainLexicon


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
_CALLS = {}                     # the real-calls model, loaded once (ml/realcalls.py)


def real_calls_model():
    """The model learned from real 911 calls (ml/call_model.json), or None when it is missing or switched off."""
    if "model" not in _CALLS:
        from .realcalls import RealCallModel
        _CALLS["model"] = RealCallModel.load() if cfg.USE_REAL_CALLS_MODEL else None
    return _CALLS["model"]


CLOSED = ("resolved", "false_alarm")


class ReportContext:
    """What the stream of reports says around a pair, as the system knows it when the later one comes in:
    how many other reports came in between the two, and how busy the later one's place was in the hour before.
    The engine keeps one and adds every report to it; the real-calls model reads these (ml/realcalls.py)."""

    def __init__(self, calls_model="auto"):
        self.calls = real_calls_model() if calls_model == "auto" else calls_model
        self._times: List[float] = []                   # every report's time, sorted (epoch seconds)
        self._at: Dict[str, float] = {}
        self._where: Dict[str, Optional[dict]] = {}
        self._busy: Dict[str, set] = {}                 # per later report: who was near it in the hour before

    def __contains__(self, event_id: str) -> bool:
        return event_id in self._at

    def add(self, event: dict) -> None:
        """A new report, or a report again (a status change): register it where and when it is."""
        event_id = event["id"]
        if event_id in self._at:
            old = self._at[event_id]
            i = bisect.bisect_left(self._times, old)
            if i < len(self._times) and self._times[i] == old:
                del self._times[i]
        at = parse_time(event["timestamp"]).timestamp()
        bisect.insort(self._times, at)
        self._at[event_id] = at
        self._where[event_id] = event.get("location")
        self._busy.clear()

    def at(self, event_id: str) -> float:
        return self._at[event_id]

    def between(self, a_id: str, b_id: str) -> int:
        """Other reports received strictly between these two: their time apart, counted in reports."""
        lo, hi = sorted((self._at[a_id], self._at[b_id]))
        return max(0, bisect.bisect_left(self._times, hi) - bisect.bisect_right(self._times, lo))

    def busy(self, later_id: str, other_id: str) -> int:
        """Reports within BUSY_METRES of the later report in the BUSY_MINUTES before it, other than the pair."""
        if later_id not in self._busy:
            at, where = self._at[later_id], self._where.get(later_id)
            near = set()
            if where:
                window = cfg.BUSY_MINUTES * 60
                for event_id, t in self._at.items():
                    if event_id == later_id or not (0 <= at - t <= window):
                        continue
                    other = self._where.get(event_id)
                    if other and distance_m(other, where) <= cfg.BUSY_METRES:
                        near.add(event_id)
            self._busy[later_id] = near
        return len(self._busy[later_id] - {other_id})


def _time_factor(minutes: float) -> float:
    if minutes > cfg.TIME_MAX_MIN:
        return 0.0
    if minutes <= cfg.TIME_FULL_MIN:
        return 1.0
    return 0.5 ** ((minutes - cfg.TIME_FULL_MIN) / cfg.TIME_HALFLIFE_MIN)


def pair_evidence(a: dict, b: dict, graph: ServiceGraph, semantic=None, context: Optional[ReportContext] = None) -> dict:
    """The raw facts about a pair of events. Both scorers (trained model and rules) read this.

    `context` is the stream of reports around them (the engine's): how many came in between, how busy the place
    was. Without it, the two are taken alone (nothing in between, nobody else around)."""
    semantic = semantic or _LEXICON
    minutes = abs((parse_time(a["timestamp"]) - parse_time(b["timestamp"])).total_seconds()) / 60
    metres = distance_m(a["location"], b["location"]) if a.get("location") and b.get("location") else None
    if context is None or a["id"] not in context or b["id"] not in context:
        context = ReportContext()
        context.add(a)
        context.add(b)
    earlier, later = (a, b) if context.at(a["id"]) <= context.at(b["id"]) else (b, a)
    between = context.between(a["id"], b["id"])
    busy = context.busy(later["id"], earlier["id"])
    earlier_open = earlier.get("status") not in CLOSED
    same_category = a.get("category") == b.get("category")
    # what real 911 calls say about two reports this far and this long apart, with this many in between
    real = (context.calls.relative(metres, minutes, between, busy, earlier_open, same_category)
            if context.calls is not None and metres is not None else None)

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
        "same_category": same_category,
        "between": between,
        "busy": busy,
        "earlier_open": earlier_open,
        "real_calls": real,
        "_calls": context.calls,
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


def _where(metres: Optional[float]) -> Optional[str]:
    if metres is None:
        return None
    return "{:.0f} מ׳".format(metres) if metres < 1000 else "{:.1f} ק״מ".format(metres / 1000)


def _when(minutes: float) -> str:
    return "הפרש של פחות מדקה" if minutes < 1 else "הפרש של {:.0f} דק׳".format(minutes)


def _detail(feature: str, ev: dict, graph: ServiceGraph) -> Optional[str]:
    """The fact behind a feature, in words: how far, how long apart, which service, which words."""
    where, when = _where(ev["metres"]), _when(ev["minutes"])
    if feature == "real_calls":
        # the facts the real-calls model read: how far, how long apart (against 500 m and half an hour)
        return "{}, {} (לעומת 500 מ׳ וחצי שעה)".format(where, when) if where else when
    if feature in ("near", "same_area", "far"):
        return where
    if feature == "recent":
        return when
    if feature == "near_recent":
        return "{}, {}".format(where, when) if where else when
    if feature in ("service", "service_recent"):
        if not ev["service_pair"]:
            return None
        hops, sa, sb = ev["service_pair"]
        return graph.name(sa) if hops == 0 else "{} ↔ {}".format(graph.name(sa), graph.name(sb))
    if feature.startswith("text"):
        domains = ", ".join(DOMAIN_HE.get(d, d) for d in ev["shared_domains"])
        return "דמיון {:.0f}%{}".format(100 * ev["semantic"], ": " + domains if domains else "")
    return None


def explain_pair(ev: dict, graph: ServiceGraph, model) -> dict:
    """The model's reasoning for a pair, with the facts behind each feature (for the console). The real-calls
    feature also carries that model's own reasoning (`parts`): what distance, time and pace each added."""
    from .link_model import LABELS
    explained = model.explain(ev)
    effects = []
    for e in explained["effects"]:
        item = dict(e, label=LABELS.get(e["feature"], e["feature"]), detail=_detail(e["feature"], ev, graph))
        if e["feature"] == "real_calls" and ev.get("_calls") is not None and ev["metres"] is not None:
            item["parts"] = ev["_calls"].explain(ev["metres"], ev["minutes"], ev["between"], ev["busy"],
                                                 ev["earlier_open"], ev["same_category"])["effects"]
        effects.append(item)
    explained["effects"] = effects
    return explained


def pair_link(a: dict, b: dict, graph: ServiceGraph, semantic=None, model=None,
              context: Optional[ReportContext] = None) -> dict:
    """Link between two events: a score, whether they are linked, and the reasons.

    `model` is a trained `LinkModel`; without it the hand-written rules score the pair.
    `context` is the stream of reports around them (see `pair_evidence`).
    """
    ev = pair_evidence(a, b, graph, semantic, context)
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

    # how the score was reached: the trained model's own numbers (or "more than 2 hours apart", a fixed rule)
    explained = explain_pair(ev, graph, model) if model is not None and minutes <= cfg.TIME_MAX_MIN else None
    return {
        "a": a["id"], "b": b["id"],
        "score": round(score, 3),
        "linked": linked,
        "kind": "duplicate" if (duplicate and linked) else "related",
        # "same occurrence" evidence is what lets one source corroborate another
        "co_located": round(max(geo, 1.0 if shared_service else 0.0), 3),
        "reasons": reasons,
        "scorer": "time_rule" if minutes > cfg.TIME_MAX_MIN else ("model" if model is not None else "rules"),
        "threshold": model.threshold if model is not None else cfg.LINK_THRESHOLD,
        "logit": explained["logit"] if explained else None,
        "why": explained["effects"] if explained else [],
        "evidence": {
            "metres": round(metres) if metres is not None else None,
            "minutes": round(minutes, 1),
            "services": [ev["service_pair"][1], ev["service_pair"][2]] if ev["service_pair"] else [],
            "semantic": round(ev["semantic"], 2),
            "domains": ev["shared_domains"],
            "same_category": ev["same_category"],
            # the stream around the pair: other reports in between, others near the later one in the hour before
            "between": ev["between"],
            "busy": ev["busy"],
            "earlier_open": ev["earlier_open"],
            # what real 911 calls say on place, time and pace alone: P(same incident), from ml/realcalls.py
            "real_calls": (round(ev["_calls"].probability(ev["metres"], ev["minutes"], ev["between"], ev["busy"],
                                                          ev["earlier_open"], ev["same_category"]), 4)
                           if ev["real_calls"] is not None else None),
        },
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
