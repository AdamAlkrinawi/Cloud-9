"""The way a unit drives to an incident, along real streets. For the map and the arrival time only.

The city map (frontend/public/<map>.json, built from OpenStreetMap by data/maps/fetch_beersheva.py) has the
streets as polylines, in decimetres east and north of the map's centre. Streets that share a point are
connected. A route is the shortest way between the street points nearest to the two places (A*), thinned
out for drawing. Without a city map, or when the two places are not connected, it is the straight line,
and the distance is the straight line times ROAD_FACTOR.
"""
from __future__ import annotations

import heapq
import json
import math
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
MAPS_DIR = ROOT / "frontend" / "public"
SPEED_KMH = 45.0          # an emergency vehicle in town, on average
GET_GOING_MIN = 1.0       # from the call to the wheels turning
ROAD_FACTOR = 1.35        # streets are longer than the straight line
SNAP_DM = 6000            # a place more than 600 m from any street is not snapped onto the network


class StreetGraph:
    def __init__(self, raw: dict):
        self.lat0, self.lng0 = raw["center"]["lat"], raw["center"]["lng"]
        self.k = math.cos(math.radians(self.lat0))
        index: Dict[Tuple[float, float], int] = {}
        self.xy: List[Tuple[float, float]] = []
        self.adj: List[List[Tuple[int, float]]] = []
        for road in raw.get("roads", []):
            if road[0] < 1:                          # class 0: service lanes and parking aisles
                continue
            flat, prev = road[2], None
            for i in range(0, len(flat) - 1, 2):
                key = (flat[i], flat[i + 1])
                node = index.get(key)
                if node is None:
                    node = index[key] = len(self.xy)
                    self.xy.append(key)
                    self.adj.append([])
                if prev is not None and prev != node:
                    d = math.dist(self.xy[prev], self.xy[node])
                    self.adj[prev].append((node, d))
                    self.adj[node].append((prev, d))
                prev = node
        # only the biggest connected piece: a route must not start on an island
        comp = [-1] * len(self.xy)
        best, best_size = -1, 0
        for start in range(len(self.xy)):
            if comp[start] != -1:
                continue
            stack, size = [start], 0
            comp[start] = start
            while stack:
                u = stack.pop()
                size += 1
                for v, _ in self.adj[u]:
                    if comp[v] == -1:
                        comp[v] = start
                        stack.append(v)
            if size > best_size:
                best, best_size = start, size
        self.cell = 500.0                            # 50 m
        self.grid: Dict[Tuple[int, int], List[int]] = {}
        for i, (x, y) in enumerate(self.xy):
            if comp[i] == best:
                self.grid.setdefault((int(x // self.cell), int(y // self.cell)), []).append(i)

    def to_xy(self, lat: float, lng: float) -> Tuple[float, float]:
        return (lng - self.lng0) * 111320 * self.k * 10, (lat - self.lat0) * 110540 * 10

    def to_latlng(self, x: float, y: float) -> List[float]:
        return [round(self.lat0 + y / 10 / 110540, 6), round(self.lng0 + x / 10 / (111320 * self.k), 6)]

    def nearest(self, x: float, y: float) -> Optional[int]:
        cx, cy = int(x // self.cell), int(y // self.cell)
        best, best_d = None, SNAP_DM
        for ring in range(0, int(SNAP_DM // self.cell) + 1):
            for i in range(cx - ring, cx + ring + 1):
                for j in range(cy - ring, cy + ring + 1):
                    if max(abs(i - cx), abs(j - cy)) != ring:
                        continue
                    for node in self.grid.get((i, j), ()):
                        d = math.dist((x, y), self.xy[node])
                        if d < best_d:
                            best, best_d = node, d
            if best is not None and best_d < ring * self.cell:
                break
        return best

    def path(self, a: int, b: int) -> Optional[List[int]]:
        """A* over the streets; None if b cannot be reached from a."""
        goal = self.xy[b]
        dist = {a: 0.0}
        came: Dict[int, int] = {}
        heap = [(math.dist(self.xy[a], goal), a)]
        while heap:
            _, u = heapq.heappop(heap)
            if u == b:
                out = [b]
                while out[-1] != a:
                    out.append(came[out[-1]])
                return out[::-1]
            du = dist[u]
            for v, w in self.adj[u]:
                nd = du + w
                if nd < dist.get(v, math.inf):
                    dist[v] = nd
                    came[v] = u
                    heapq.heappush(heap, (nd + math.dist(self.xy[v], goal), v))
        return None


@lru_cache(maxsize=4)
def _graph(map_file: str) -> Optional[StreetGraph]:
    path = MAPS_DIR / map_file
    if not path.exists():
        return None
    return StreetGraph(json.loads(path.read_text(encoding="utf-8")))


def _thin(points: List[Tuple[float, float]], tolerance: float) -> List[Tuple[float, float]]:
    """Douglas-Peucker: drop the points that do not change the shape by more than `tolerance`."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        (ax, ay), (bx, by) = points[i], points[j]
        length = math.hypot(bx - ax, by - ay) or 1e-9
        far, far_d = None, tolerance
        for k in range(i + 1, j):
            px, py = points[k]
            d = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
            if d > far_d:
                far, far_d = k, d
        if far is not None:
            keep[far] = True
            stack += [(i, far), (far, j)]
    return [p for p, k in zip(points, keep) if k]


def straight_m(a: dict, b: dict) -> float:
    k = math.cos(math.radians((a["lat"] + b["lat"]) / 2))
    return math.hypot((a["lng"] - b["lng"]) * 111320 * k, (a["lat"] - b["lat"]) * 110540)


def eta_minutes(metres: float) -> int:
    return max(1, round(GET_GOING_MIN + metres / 1000 / SPEED_KMH * 60))


def route(map_file: Optional[str], start: dict, end: dict) -> dict:
    """{"points": [[lat, lng], ...], "metres": ..., "on_streets": bool} from start to end ({lat, lng})."""
    graph = _graph(map_file) if map_file else None
    if graph is not None:
        sx, sy = graph.to_xy(start["lat"], start["lng"])
        ex, ey = graph.to_xy(end["lat"], end["lng"])
        a, b = graph.nearest(sx, sy), graph.nearest(ex, ey)
        nodes = graph.path(a, b) if a is not None and b is not None else None
        if nodes:
            pts = [(sx, sy)] + [graph.xy[n] for n in nodes] + [(ex, ey)]
            dm = sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
            return {"points": [graph.to_latlng(x, y) for x, y in _thin(pts, 40.0)],
                    "metres": round(dm / 10), "on_streets": True}
    metres = straight_m(start, end) * ROAD_FACTOR
    return {"points": [[start["lat"], start["lng"]], [end["lat"], end["lng"]]],
            "metres": round(metres), "on_streets": False}


def _metres_ll(a: List[float], b: List[float]) -> float:
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[1] - b[1]) * 111320 * k, (a[0] - b[0]) * 110540)


def point_at(points: List[List[float]], fraction: float) -> List[float]:
    """The point at `fraction` (0..1) of the way along a route. Used by the simulated world to drive a unit."""
    if not points:
        raise ValueError("empty route")
    if len(points) == 1 or fraction <= 0:
        return list(points[0])
    seg = [_metres_ll(points[i - 1], points[i]) for i in range(1, len(points))]
    left = min(1.0, fraction) * sum(seg)
    for i, d in enumerate(seg):
        if left <= d or i == len(seg) - 1:
            f = min(1.0, left / d) if d else 1.0
            a, b = points[i], points[i + 1]
            return [round(a[0] + (b[0] - a[0]) * f, 6), round(a[1] + (b[1] - a[1]) * f, 6)]
        left -= d
    return list(points[-1])


def remaining(points: List[List[float]], lat: float, lng: float) -> Tuple[float, int]:
    """From a reported position: the metres left along the route, and the index of the route point after it."""
    if not points:
        return 0.0, 0
    best_i, best_d, best_t = 0, math.inf, 0.0
    for i in range(1, len(points)):
        a, b = points[i - 1], points[i]
        k = math.cos(math.radians(lat))
        ax, ay, bx, by = a[1] * k, a[0], b[1] * k, b[0]
        px, py = lng * k, lat
        dx, dy = bx - ax, by - ay
        t = 0.0 if dx == dy == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        d = math.hypot(ax + t * dx - px, ay + t * dy - py)
        if d < best_d:
            best_i, best_d, best_t = i, d, t
    a, b = points[best_i - 1], points[best_i]
    here = [a[0] + (b[0] - a[0]) * best_t, a[1] + (b[1] - a[1]) * best_t]
    left = _metres_ll(here, b) + sum(_metres_ll(points[i - 1], points[i]) for i in range(best_i + 1, len(points)))
    return left, best_i
