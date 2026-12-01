"""Correlation engine: groups normalized events into incidents.

No manual labels and no access to ground truth. An event joins an incident when
its link score passes THRESHOLD. Link factors (summed, each explained in Hebrew):
  * same asset                       1.0
  * dependency-graph neighbour       0.7 (1 hop) / 0.35 (2 hops)
  * shared technical indicator       1.2 per indicator, capped at 1.5 (IP, hash, file extension)
  * shared tag (e.g. heat)           1.0
  * geographic proximity (<150 units) 0.3
Then multiplied by a time-window factor (≤30 min: 1, ≤60: 0.6, else 0.3) and by
0.5 if the event's source trust is low. If an event links to several incidents,
those incidents are merged — this is how the hidden common cause surfaces.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .graph import CityGraph

THRESHOLD = 1.0
MERGE_THRESHOLD = 1.25  # merging two existing incidents needs stronger evidence than joining one
GEO_RADIUS = 150


@dataclass
class Incident:
    id: str
    event_ids: list[str] = field(default_factory=list)
    created_t: float = 0.0
    updated_t: float = 0.0
    merged_from: list[str] = field(default_factory=list)
    link_reasons: list[dict] = field(default_factory=list)


def _geo(e: dict) -> tuple[float, float] | None:
    loc = e.get("location") or {}
    if "x" in loc and "y" in loc and not loc.get("citywide"):
        return float(loc["x"]), float(loc["y"])
    return None


def link_score(graph: CityGraph, event: dict, members: list[dict]) -> tuple[float, list[str]]:
    """Score how strongly `event` belongs with the incident made of `members`."""
    if not members:
        return 0.0, []
    reasons: list[str] = []
    score = 0.0

    asset = event.get("asset")
    member_assets = {m["asset"] for m in members if m.get("asset")}
    if asset and asset in member_assets:
        score += 1.0
        reasons.append(f"אותו נכס: {graph.assets[asset]['name']}")
    elif asset and member_assets:
        best = None
        for ma in member_assets:
            d = graph.hop_distance(asset, ma, 2)
            if d is not None and (best is None or d < best[0]):
                best = (d, ma)
        if best:
            pts = 0.7 if best[0] == 1 else 0.35
            score += pts
            reasons.append(f"תלות ישירה בגרף העירוני: {graph.assets[asset]['name']} ↔ {graph.assets[best[1]]['name']}" if best[0] == 1
                           else f"קשר עקיף בגרף התלויות ({best[0]} צעדים)")

    ind = event.get("indicators") or {}
    shared = []
    for k, v in ind.items():
        if any((m.get("indicators") or {}).get(k) == v for m in members):
            shared.append(f"{k}={v}")
    if shared:
        score += min(1.2 * len(shared), 1.5)
        reasons.append("מזהה טכני משותף: " + ", ".join(shared))

    tags = set(event.get("tags") or []) - {"load"}
    mtags = set().union(*[set(m.get("tags") or []) for m in members])
    common = tags & mtags
    if common:
        score += 1.0
        reasons.append("סוג אירוע משותף: " + ", ".join(sorted(common)))

    g = _geo(event)
    if g:
        dists = [math.dist(g, mg) for m in members if (mg := _geo(m))]
        if dists and min(dists) < GEO_RADIUS:
            score += 0.3
            reasons.append(f"קרבה גיאוגרפית ({int(min(dists))} מ' במפה)")

    dt = min(abs(event["t"] - m["t"]) for m in members) / 60.0
    tf = 1.0 if dt <= 30 else 0.6 if dt <= 60 else 0.3
    if tf < 1:
        reasons.append(f"פער זמנים של {int(dt)} דק' מחליש את הקשר")
    if event.get("trust", 1) < 0.5:
        tf *= 0.5
        reasons.append("מקור באמינות נמוכה מחליש את הקשר")
    return round(score * tf, 2), reasons


class CorrelationEngine:
    def __init__(self, graph: CityGraph):
        self.graph = graph
        self.incidents: dict[str, Incident] = {}
        self._seq = 0
        self.merges: list[dict] = []

    def _new_id(self) -> str:
        self._seq += 1
        return f"INC-{self._seq:03d}"

    def add(self, event: dict, events_by_id: dict[str, dict]) -> dict:
        """Assign an accepted event to an incident. Returns a dict describing what happened."""
        scored = []
        for inc in self.incidents.values():
            members = [events_by_id[i] for i in inc.event_ids]
            s, reasons = link_score(self.graph, event, members)
            if s >= THRESHOLD:
                scored.append((s, inc, reasons))
        scored.sort(key=lambda x: -x[0])

        if not scored:
            inc = Incident(id=self._new_id(), created_t=event["t"], updated_t=event["t"])
            inc.event_ids.append(event["id"])
            self.incidents[inc.id] = inc
            event["incident_id"] = inc.id
            return {"action": "new", "incident": inc.id}

        target = scored[0][1]
        target.event_ids.append(event["id"])
        target.updated_t = event["t"]
        target.link_reasons.append({"event": event["id"], "score": scored[0][0], "reasons": scored[0][2]})
        event["incident_id"] = target.id
        event["link_reasons"] = scored[0][2]
        result = {"action": "join", "incident": target.id, "score": scored[0][0], "reasons": scored[0][2]}

        to_merge = [x for x in scored[1:] if x[0] >= MERGE_THRESHOLD]
        if to_merge:
            merged = []
            for s, other, reasons in to_merge:
                target.event_ids.extend(other.event_ids)
                target.merged_from.append(other.id)
                target.created_t = min(target.created_t, other.created_t)
                for eid in other.event_ids:
                    events_by_id[eid]["incident_id"] = target.id
                del self.incidents[other.id]
                merged.append(other.id)
            target.event_ids.sort(key=lambda i: events_by_id[i]["t"])
            m = {"t": event["t"], "into": target.id, "merged": merged, "trigger_event": event["id"], "reasons": scored[0][2] + [r for _, _, rs in to_merge for r in rs]}
            self.merges.append(m)
            result = {"action": "merge", **m}
        return result
