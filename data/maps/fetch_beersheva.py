"""Real Beer Sheva for the 3D simulator and the dashboard map, from OpenStreetMap.

    python3 data/maps/fetch_beersheva.py            # download (~10 MB) and write the compact map
    python3 data/maps/fetch_beersheva.py --offline  # rebuild from the last download

Downloads buildings, streets, parks and landmarks inside BBOX from the public Overpass API, and
writes frontend/public/maps/beersheva.json (~2 MB): every shape in metres east (x) and north (y)
of the city centre, in decimetres, so the browser needs no projection library and no map tiles.

Map data (c) OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
Any screen that shows it must say so; the simulator and the dashboard map do.
Standard library only.
"""
from __future__ import annotations

import json
import math
import sys
import time
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = Path(__file__).with_name("beersheva-osm-raw.json")          # not in git (see .gitignore)
OUT = ROOT / "frontend" / "public" / "maps" / "beersheva.json"
BBOX = (31.232, 34.768, 31.276, 34.824)                           # south, west, north, east
CENTER = (31.2518, 34.7913)                                       # same as the scenario files
ENDPOINTS = ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter")
ATTRIBUTION = "© OpenStreetMap contributors (ODbL)"

QUERY = """[out:json][timeout:180];
(
  way["building"]({b});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian)$"]({b});
  way["landuse"~"^(grass|recreation_ground|cemetery)$"]({b});
  way["leisure"~"^(park|pitch|garden)$"]({b});
  way["amenity"~"^(university|college|hospital|school|townhall)$"]({b});
  nwr["power"="substation"]({b});
  nwr["man_made"~"^(water_tower|reservoir_covered|pumping_station)$"]({b});
  node["place"~"^(neighbourhood|suburb|quarter)$"]({b});
);
out geom tags;"""

ROAD_CLASS = {"motorway": 3, "trunk": 3, "primary": 3, "secondary": 2, "tertiary": 2,
              "unclassified": 1, "residential": 1, "living_street": 1, "service": 0, "pedestrian": 0}
AREA_KIND = {"university": "campus", "college": "campus", "hospital": "hospital", "school": "school",
             "townhall": "townhall"}


def download() -> dict:
    query = QUERY.format(b=",".join(str(v) for v in BBOX))
    body = urllib.parse.urlencode({"data": query}).encode()
    for attempt in range(8):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": "cloud9-hackathon-map/1.0"})
            with urllib.request.urlopen(req, timeout=240) as r:
                raw = r.read()
            if raw[:1] == b"{":
                RAW.write_bytes(raw)
                print("downloaded {:.1f} MB from {}".format(len(raw) / 1e6, url))
                return json.loads(raw)
            print("busy ({}), retrying".format(url))
        except OSError as error:
            print("failed ({}): {}".format(url, error))
        time.sleep(10 * (attempt + 1))
    raise SystemExit("Overpass did not answer; try again later")


def local(lat: float, lon: float) -> tuple:
    k = math.cos(math.radians(CENTER[0]))
    return ((lon - CENTER[1]) * 111320 * k, (lat - CENTER[0]) * 110540)


def ring(geometry: list, closed: bool) -> list:
    """Metres -> decimetres, drop repeated and almost-collinear points."""
    pts = [local(p["lat"], p["lon"]) for p in geometry]
    if closed and len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    out = []
    for p in pts:
        if out and abs(p[0] - out[-1][0]) < 0.3 and abs(p[1] - out[-1][1]) < 0.3:
            continue
        out.append(p)
    if closed and len(out) > 3:          # drop points that sit on a straight line between neighbours
        keep = []
        for i, p in enumerate(out):
            a, b = out[i - 1], out[(i + 1) % len(out)]
            cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])
            if abs(cross) > 0.4:
                keep.append(p)
        out = keep if len(keep) >= 3 else out
    return [int(round(v * 10)) for p in out for v in p]


def area(flat: list) -> float:
    s = 0.0
    n = len(flat) // 2
    for i in range(n):
        x1, y1 = flat[2 * i], flat[2 * i + 1]
        x2, y2 = flat[2 * ((i + 1) % n)], flat[2 * ((i + 1) % n) + 1]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2 / 100                               # decimetres^2 -> m^2


def height(tags: dict, footprint_m2: float, osm_id: int) -> float:
    for key in ("height", "building:height"):
        try:
            return round(float(str(tags[key]).split()[0]), 1)
        except (KeyError, ValueError):
            pass
    try:
        return round(float(tags["building:levels"]) * 3.2 + 1, 1)
    except (KeyError, ValueError):
        pass
    kind = tags.get("building", "yes")
    jitter = (zlib.crc32(str(osm_id).encode()) % 100) / 100   # stable per building
    if kind in ("house", "detached", "terrace", "garage", "shed", "roof", "hut"):
        return round(4 + 3 * jitter, 1)
    if footprint_m2 < 90:
        return round(4 + 4 * jitter, 1)
    if footprint_m2 < 400:
        return round(9 + 9 * jitter, 1)                    # typical 3-6 storey blocks
    return round(12 + 12 * jitter, 1)


def build(data: dict) -> dict:
    buildings, roads, green, areas, places = [], [], [], [], []
    for e in data["elements"]:
        tags = e.get("tags", {})
        geom = e.get("geometry")
        if e["type"] == "node":
            x, y = local(e["lat"], e["lon"])
            kind = tags.get("place") or tags.get("power") or tags.get("man_made") or tags.get("amenity")
            places.append({"kind": kind, "name": tags.get("name"), "name_en": tags.get("name:en"),
                           "x": int(round(x * 10)), "y": int(round(y * 10))})
            continue
        if not geom or e["type"] != "way":
            continue
        closed = geom[0] == geom[-1]
        if "building" in tags and closed:
            flat = ring(geom, True)
            if len(flat) < 6:
                continue
            m2 = area(flat)
            if m2 < 12:
                continue
            buildings.append([e["id"], height(tags, m2, e["id"]), tags.get("building", "yes"), flat,
                              tags.get("name") or ""])
        elif tags.get("highway") in ROAD_CLASS:
            flat = ring(geom, False)
            if len(flat) >= 4:
                roads.append([ROAD_CLASS[tags["highway"]], tags.get("name") or "", flat])
        elif tags.get("amenity") in AREA_KIND and closed:
            flat = ring(geom, True)
            if len(flat) >= 6:
                areas.append({"id": e["id"], "kind": AREA_KIND[tags["amenity"]], "name": tags.get("name"),
                              "name_en": tags.get("name:en"), "poly": flat})
        elif (tags.get("power") == "substation" or "man_made" in tags) and closed:
            flat = ring(geom, True)
            xs, ys = flat[0::2], flat[1::2]
            places.append({"kind": tags.get("power") or tags.get("man_made"), "name": tags.get("name"),
                           "name_en": tags.get("name:en"), "x": sum(xs) // len(xs), "y": sum(ys) // len(ys),
                           "poly": flat})
        elif closed:
            flat = ring(geom, True)
            if len(flat) >= 6:
                green.append([tags.get("landuse") or tags.get("leisure"), flat])
    south, west, north, east = BBOX
    x0, y0 = local(south, west)
    x1, y1 = local(north, east)
    return {
        "attribution": ATTRIBUTION,
        "source": "OpenStreetMap via Overpass API, {}".format(data.get("osm3s", {}).get("timestamp_osm_base", "")),
        "center": {"lat": CENTER[0], "lng": CENTER[1]},
        "units": "decimetres; x = east, y = north of center",
        "extent": [int(x0 * 10), int(y0 * 10), int(x1 * 10), int(y1 * 10)],
        "buildings": buildings,        # [osm_id, height_m, building_tag, [x,y,x,y,...], name]
        "roads": roads,                # [class 0..3, name, [x,y,...]]
        "green": green,                # [kind, [x,y,...]]
        "areas": areas,                # campuses, hospitals, schools, city hall: outline + name
        "places": places,              # neighbourhood names, substations, water facilities
    }


def main(argv) -> int:
    data = json.loads(RAW.read_text(encoding="utf-8")) if "--offline" in argv else download()
    out = build(data)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("wrote {} ({:.1f} MB): {} buildings, {} street segments, {} green areas, {} sites, {} places".format(
        OUT.relative_to(ROOT), OUT.stat().st_size / 1e6, len(out["buildings"]), len(out["roads"]),
        len(out["green"]), len(out["areas"]), len(out["places"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
