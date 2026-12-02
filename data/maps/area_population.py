"""How many people live in each neighbourhood of Beer Sheva: an estimate from the OpenStreetMap buildings.

Each residential building (OSM `building` = yes / apartments / house / terrace / detached / semidetached_house /
residential / dormitory, and no name: a named building is a mall, a school or an office) counts with its floor area: footprint x floors (height / 3.1 m, at least one). It belongs
to the nearest named neighbourhood (OSM `place` = suburb / neighbourhood). The industrial zone has no residents.
The totals are scaled so the city has the population in its scenario file (city.population).

    python3 data/maps/area_population.py data/scenarios/scenario-missiles.json   # writes city.areas into it

It is an estimate, and says so where it is shown: it does not know empty flats, offices above shops, or how many
people live in a flat. Map data © OpenStreetMap contributors (ODbL).
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAP_FILE = ROOT / "frontend" / "public" / "maps" / "beersheva.json"
RESIDENTIAL = {"yes", "apartments", "house", "terrace", "detached", "semidetached_house", "residential", "dormitory"}
NO_RESIDENTS = {"אזור התעשייה באר שבע"}
FLOOR_M = 3.1


def _area_m2(flat):
    """Shoelace area of a footprint given as [x0, y0, x1, y1, ...] in decimetres."""
    pts = list(zip(flat[0::2], flat[1::2]))
    s = sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(pts, pts[1:] + pts[:1]))
    return abs(s) / 2 / 100.0


def estimate(city_population: int, map_file: Path = MAP_FILE) -> list:
    m = json.loads(Path(map_file).read_text(encoding="utf-8"))
    c = m["center"]
    places = [p for p in m["places"] if p.get("name") and p.get("kind") in ("suburb", "neighbourhood")]
    floor = {p["name"]: 0.0 for p in places}
    for osm_id, height, kind, flat, name in m["buildings"]:
        if kind not in RESIDENTIAL or name or len(flat) < 6:
            continue
        xs, ys = flat[0::2], flat[1::2]
        cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
        near = min(places, key=lambda p: (p["x"] - cx) ** 2 + (p["y"] - cy) ** 2)
        if near["name"] in NO_RESIDENTS:
            continue
        floors = max(1, round((height or FLOOR_M) / FLOOR_M))
        floor[near["name"]] += _area_m2(flat) * floors
    total = sum(floor.values()) or 1.0
    out = []
    for p in places:
        people = city_population * floor[p["name"]] / total
        lat = c["lat"] + (p["y"] / 10) / 111320
        lng = c["lng"] + (p["x"] / 10) / (111320 * math.cos(math.radians(c["lat"])))
        out.append({"name": p["name"], "population": int(round(people, -2)), "lat": round(lat, 5), "lng": round(lng, 5)})
    return sorted(out, key=lambda a: -a["population"])


def main(argv):
    path = Path(argv[1])
    scenario = json.loads(path.read_text(encoding="utf-8"))
    areas = estimate(scenario["city"]["population"])
    scenario["city"]["areas"] = areas
    scenario["city"]["areas_note"] = ("תושבים בכל שכונה: הערכה לפי שטח הבניינים למגורים במפת OpenStreetMap (שטח x קומות), "
                                      "מחולק לשכונה הקרובה ומותאם לאוכלוסיית העיר. data/maps/area_population.py")
    path.write_text(json.dumps(scenario, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for a in areas:
        print("{:>8,}  {}".format(a["population"], a["name"]))
    print("{:>8,}  total".format(sum(a["population"] for a in areas)))


if __name__ == "__main__":
    main(sys.argv)
