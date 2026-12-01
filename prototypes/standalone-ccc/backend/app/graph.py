"""City dependency graph and cascade prediction.

Statuses: ok | stressed | degraded | down | compromised.
An edge A>B means "B depends on A". Failure propagates from A to B after `delay`
minutes with probability `prob`. Network edges (lateral movement of malware)
propagate only from a *compromised* node; all other edges propagate from any
non-ok node (a merely *stressed* node propagates with reduced probability).
"""
from __future__ import annotations

import heapq
import json
from dataclasses import dataclass, field
from pathlib import Path

AFFECTED = {"stressed", "degraded", "down", "compromised"}
STRESSED_FACTOR = 0.45
MIN_PROB = 0.15
OVERDUE_GRACE = 3  # minutes


def edge_key(a: str, b: str) -> str:
    return f"{a}>{b}"


@dataclass
class Edge:
    src: str
    dst: str
    kind: str
    delay: float
    prob: float
    label: str = ""

    @property
    def key(self) -> str:
        return edge_key(self.src, self.dst)


@dataclass
class CityGraph:
    assets: dict[str, dict]
    edges: list[Edge]
    sectors: dict[str, dict] = field(default_factory=dict)
    raw: dict = field(default_factory=dict)

    @classmethod
    def load(cls, path: str | Path) -> "CityGraph":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        assets = {a["id"]: a for a in data["assets"]}
        edges = [Edge(e["from"], e["to"], e["kind"], e["delay"], e["prob"], e.get("label", "")) for e in data["edges"]]
        return cls(assets=assets, edges=edges, sectors=data.get("sectors", {}), raw=data)

    def out_edges(self, node: str) -> list[Edge]:
        return [e for e in self.edges if e.src == node]

    def neighbors(self, node: str) -> set[str]:
        n = set()
        for e in self.edges:
            if e.src == node:
                n.add(e.dst)
            elif e.dst == node:
                n.add(e.src)
        return n

    def hop_distance(self, a: str, b: str, max_hops: int = 3) -> int | None:
        """Undirected hop distance, None if farther than max_hops."""
        if a == b:
            return 0
        frontier, seen = {a}, {a}
        for d in range(1, max_hops + 1):
            nxt = set()
            for n in frontier:
                nxt |= self.neighbors(n)
            nxt -= seen
            if b in nxt:
                return d
            seen |= nxt
            frontier = nxt
        return None


def _propagates(edge: Edge, src_status: str) -> float:
    """Probability multiplier for propagating along edge given the source status."""
    if src_status not in AFFECTED:
        return 0.0
    if edge.kind == "network":
        return 1.0 if src_status == "compromised" else 0.0
    if src_status == "stressed":
        return STRESSED_FACTOR
    return 1.0


def _projected_status(edge: Edge) -> str:
    return "compromised" if edge.kind == "network" else "degraded"


def predict_cascade(
    graph: CityGraph,
    statuses: dict[str, str],
    fail_times: dict[str, float],
    now_min: float,
    cut_edges: set[str] | frozenset[str] = frozenset(),
    horizon_min: float = 60,
) -> list[dict]:
    """Earliest-arrival propagation (Dijkstra on time) from currently affected nodes.

    Returns predictions for nodes that are not yet affected, sorted by ETA.
    Each prediction: asset, eta_min (from now), at_min (absolute), prob, path, root, via, status.
    """
    out: list[dict] = []
    for node, st in statuses.items():
        if st in AFFECTED:
            out.extend(_from_root(graph, node, st, statuses, fail_times, now_min, cut_edges, horizon_min))
    return sorted(out, key=lambda x: (x["eta_min"], -x["prob"]))


def best_per_asset(preds: list[dict]) -> list[dict]:
    """Collapse predictions reaching the same asset from several roots: keep the most likely."""
    best: dict[str, dict] = {}
    for p in preds:
        b = best.get(p["asset"])
        if b is None or (p["prob"], -p["eta_min"]) > (b["prob"], -b["eta_min"]):
            best[p["asset"]] = p
    return sorted(best.values(), key=lambda x: (x["eta_min"], -x["prob"]))


def _from_root(graph, root, root_status, statuses, fail_times, now_min, cut_edges, horizon_min) -> list[dict]:
    """Earliest-arrival propagation from a single affected root."""
    heap: list = []
    best: dict[str, dict] = {}
    t0 = min(fail_times.get(root, now_min), now_min)
    heapq.heappush(heap, (t0, -1.0, root, 1.0, [root], root_status))

    settled: dict[str, tuple] = {}
    while heap:
        t, _negp, node, p, path, st = heapq.heappop(heap)
        if node in settled:
            continue
        settled[node] = (t, p, path, st)
        for e in graph.out_edges(node):
            if e.key in cut_edges:
                continue
            if statuses.get(e.dst, "ok") in AFFECTED:
                continue  # already affected — nothing to predict
            mult = _propagates(e, st)
            if mult <= 0:
                continue
            np_ = p * e.prob * mult
            arrival = t + e.delay
            if arrival < now_min - OVERDUE_GRACE:
                # The predicted failure time passed and the node held up: re-arm the
                # prediction from now with lower confidence instead of a stale "any moment".
                arrival = now_min + e.delay
                np_ *= 0.5
            if np_ < MIN_PROB:
                continue
            if arrival - now_min > horizon_min:
                continue
            heapq.heappush(heap, (arrival, -np_, e.dst, np_, path + [e.dst], _projected_status(e)))

    for node, (t, p, path, st) in settled.items():
        if node == root or statuses.get(node, "ok") in AFFECTED:
            continue
        eta = max(t - now_min, 0.5)
        best[node] = {
            "asset": node,
            "asset_name": graph.assets[node]["name"],
            "sector": graph.assets[node]["sector"],
            "eta_min": round(eta, 1),
            "at_min": round(now_min + eta, 1),
            "prob": round(p, 2),
            "path": path,
            "root": path[0],
            "via": edge_key(path[-2], path[-1]),
            "status": st,
            "window": 15 if eta <= 15 else 30 if eta <= 30 else 60,
        }
    return list(best.values())
