"""Simulated scenarios with known answers.

Each scenario is a handful of independent incidents happening in the same hour. Every
incident produces several reports from different sources, and we know which report belongs
to which incident, so the grouping can be scored.

The simulator encodes assumptions, the main ones being:
  * local incidents (crowd, fire, accident, water) in different neighbourhoods are different
    incidents, even when they are the same kind and happen at the same time;
  * network incidents (telecom, cyber) are not separated by distance, so a scenario has at
    most one of them.
It measures consistency and robustness. It is not real-world data.
"""
from __future__ import annotations

import math
import random
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

AREAS = [("צפון", 31.271, 34.792), ("מרכז", 31.250, 34.790), ("מזרח", 31.263, 34.815),
         ("דרום", 31.232, 34.785), ("מערב", 31.252, 34.765)]
CITY_POPULATION = 200000
START = datetime(2026, 12, 3, 10, 0, tzinfo=timezone(timedelta(hours=2)))
RELIABILITY = {"soc": 0.9, "gsoc": 0.85, "municipal_hotline": 0.85, "iot": 0.7, "infrastructure": 0.85,
               "field_team": 0.8, "communications": 0.8, "police": 0.9, "social_media": 0.3}


def offset(lat: float, lng: float, metres: float, rng: random.Random) -> dict:
    """A point up to `metres` away."""
    distance, angle = metres * math.sqrt(rng.random()), rng.random() * 2 * math.pi
    return {"lat": round(lat + distance * math.cos(angle) / 111320, 6),
            "lng": round(lng + distance * math.sin(angle) / (111320 * math.cos(math.radians(lat))), 6)}


def build_world(rng: random.Random) -> dict:
    services, dependencies = [], []
    for index, (name, lat, lng) in enumerate(AREAS):
        people = rng.choice([20000, 30000, 45000, 60000])
        for kind, label, crit in (("power", "תחנת משנה חשמל", 5), ("pump", "משאבת מים", 5),
                                  ("water", "אספקת מים", 5), ("net", "רשת תקשורת", 4),
                                  ("cam", "מצלמות ביטחון", 3), ("traffic", "רמזורים", 3)):
            services.append({"id": "svc-{}-{}".format(kind, index), "name": "{} — {}".format(label, name),
                             "criticality": crit, "population_served": people,
                             "location": dict(offset(lat, lng, 500, rng), area=name)})
        dependencies += [{"from": "svc-power-%d" % index, "to": "svc-pump-%d" % index},
                         {"from": "svc-pump-%d" % index, "to": "svc-water-%d" % index},
                         {"from": "svc-net-%d" % index, "to": "svc-cam-%d" % index}]
    services += [
        {"id": "svc-telephony", "name": "שירות טלפוניה בענן", "criticality": 4, "population_served": CITY_POPULATION},
        {"id": "svc-hotline", "name": "מוקד עירוני", "criticality": 5, "population_served": CITY_POPULATION,
         "location": {"lat": AREAS[1][1], "lng": AREAS[1][2], "area": "מרכז"}},
        {"id": "svc-alerts", "name": "מערכת הודעות לתושבים", "criticality": 4, "population_served": CITY_POPULATION},
    ]
    dependencies += [{"from": "svc-telephony", "to": "svc-hotline"}, {"from": "svc-hotline", "to": "svc-alerts"}]
    return {"city": {"name": "עיר מדומה", "population": CITY_POPULATION},
            "services": services, "dependencies": dependencies, "resources": []}


# Each report: (source, category, severity range, wordings). Several wordings per report, some
# deliberately avoiding the obvious keyword, to see how much the text matching depends on it.
T = {
    "soc_ransom": ("soc", "cyber", (4, 4), [
        "דיווח SOC: חשד לכופרה אצל ספק הטלפוניה",
        "ה-SOC מזהה פעילות הצפנה חשודה בשרתי הטלפוניה בענן",
        "חשד לתקיפת סייבר על מרכזיית הטלפונים"]),
    "hotline_down": ("municipal_hotline", "infrastructure", (4, 5), [
        "המוקד העירוני לא מקבל שיחות",
        "שיחות למוקד 106 מתנתקות, תושבים לא מצליחים לדווח",
        "אין מענה במוקד, הקווים קורסים"]),
    "net_fault": ("communications", "communications", (3, 4), [
        "תקלה ברשת התקשורת העירונית באזור",
        "ניתוק ברכיבי רשת, משרדים בלי תקשורת",
        "נפילה של תשתית התקשורת באזור"]),
    "cams_off": ("gsoc", "communications", (3, 3), [
        "מצלמות הביטחון באזור לא משדרות",
        "אין וידאו מהמצלמות, חשד לתקלת רשת",
        "אובדן קשר עם מצלמות האזור"]),
    "suspicious": ("police", "security", (4, 5), [
        "אירוע ביטחוני: דיווח על חפץ חשוד בכיכר",
        "חשד לפיגוע, נדרש פינוי האזור",
        "תיק נטוש ליד תחנת האוטובוס, כוחות בדרך"]),
    "crowd": ("iot", "load", (3, 4), [
        "עומס קהל חריג באזור",
        "התקהלות גדולה, החיישנים מראים צפיפות חריגה",
        "ריכוז אנשים פי 3 מהרגיל סביב הכיכר"]),
    "fake_call": ("social_media", "disinformation", (3, 4), [
        "הודעה מזויפת בשם העירייה קוראת לפנות את האזור",
        "הקלטה מופצת בקבוצות: שמועה על פינוי מיידי",
        "חשד ל-Deepfake: קריאה לתושבים לעזוב את הבתים"]),
    "pump": ("infrastructure", "infrastructure", (3, 4), [
        "ירידת לחץ במשאבת המים",
        "תנודות מתח בתחנת המשנה, המשאבה בתפוקה חלקית",
        "תקלת חשמל משביתה את משאבת המים"]),
    "no_water": ("municipal_hotline", "infrastructure", (3, 4), [
        "תושבים מדווחים: אין מים בברזים",
        "הפסקת מים בשכונה",
        "לחץ מים נמוך מאוד בבתים"]),
    "accident": ("police", "emergency", (3, 5), [
        "תאונה עם נפגעים בצומת",
        "התנגשות בין שני רכבים, כביש חסום",
        "רכב התהפך, נדרש אמבולנס"]),
    "jam": ("iot", "load", (2, 3), [
        "פקק חריג, הרמזורים בעומס",
        "עומס תנועה כבד בצומת",
        "זמני נסיעה פי 4 מהרגיל בציר"]),
    "fire": ("field_team", "emergency", (4, 5), [
        "שריפה בבניין מגורים",
        "דליקה בקומה שלישית, צוותי כיבוי במקום",
        "אש ועשן סמיך מבניין"]),
    "smoke_calls": ("municipal_hotline", "emergency", (3, 4), [
        "דיווחים רבים על עשן סמיך ברחוב",
        "תושבים מדווחים על ריח שריפה חזק",
        "שיחות על אש שנראית מהחלונות"]),
    "noise": ("municipal_hotline", "infrastructure", (1, 2), [
        "בור בכביש מסכן רוכבי אופניים", "עץ שנפל חוסם מדרכה", "תאורת רחוב לא פועלת",
        "רעש חריג מאתר בנייה", "פח אשפה עלה על גדותיו", "תקלה ברמזור בצומת צדדי"]),
}

NETWORK_KINDS = ("telecom_chain", "net_area")
LOCAL_KINDS = ("security_point", "utility_area", "traffic_point", "fire_point")


class _Builder:
    def __init__(self, world: dict, rng: random.Random):
        self.world, self.rng = world, rng
        self.reports: List[Tuple[float, dict, str]] = []     # (minute, event, incident label)
        self.duplicates: List[Tuple[int, int]] = []          # indexes into reports
        self.service = {s["id"]: s for s in world["services"]}

    def add(self, key: str, minute: float, label: str, location: Optional[dict] = None,
            services: Optional[List[str]] = None, population: Optional[int] = None,
            source: Optional[str] = None, wording: Optional[int] = None) -> int:
        src, category, (low, high), wordings = T[key]
        src = source or src
        event = {
            "source": src, "source_reliability": RELIABILITY[src], "category": category,
            "title": wordings[self.rng.randrange(len(wordings)) if wording is None else wording],
            "severity_reported": self.rng.randint(low, high),
            "verified": src not in ("social_media", "iot") and self.rng.random() < 0.8,
            "status": "new",
        }
        if location:
            event["location"] = location
        if services:
            event["affected_services"] = services
        if population:
            event["affected_population"] = population
        self.reports.append((minute, event, label))
        return len(self.reports) - 1

    def maybe_duplicate(self, index: int, key: str) -> None:
        """The same occurrence reported again by a field team, in other words."""
        minute, event, label = self.reports[index]
        if "location" not in event or self.rng.random() > 0.3:
            return
        loc = offset(event["location"]["lat"], event["location"]["lng"], 30, self.rng)
        if "area" in event["location"]:
            loc["area"] = event["location"]["area"]
        wordings = T[key][3]
        other = (wordings.index(event["title"]) + 1) % len(wordings)
        twin = self.add(key, minute + self.rng.uniform(0.5, 2), label, loc,
                        event.get("affected_services"), event.get("affected_population"),
                        source="field_team" if event["source"] != "field_team" else "police", wording=other)
        self.reports[twin][1]["category"] = event["category"]
        self.duplicates.append((index, twin))


def _incident(b: _Builder, kind: str, area: int, t0: float, label: str) -> None:
    rng = b.rng
    name, lat, lng = AREAS[area]
    people = b.service["svc-pump-%d" % area]["population_served"]
    point = dict(offset(lat, lng, 450, rng), area=name)

    def near(metres):
        return dict(offset(point["lat"], point["lng"], metres, rng), area=name)

    if kind == "telecom_chain":
        b.add("soc_ransom", t0, label, services=["svc-telephony"])
        b.add("hotline_down", t0 + rng.uniform(0.5, 3), label, b.service["svc-hotline"]["location"],
              ["svc-hotline"], CITY_POPULATION)
        if rng.random() < 0.6:
            b.add("net_fault", t0 + rng.uniform(-2, 3), label, dict(offset(lat, lng, 300, rng), area=name),
                  ["svc-net-%d" % area, "svc-cam-%d" % area], people)
    elif kind == "net_area":
        b.add("net_fault", t0, label, dict(offset(lat, lng, 300, rng), area=name),
              ["svc-net-%d" % area, "svc-cam-%d" % area], people)
        b.add("cams_off", t0 + rng.uniform(0.5, 4), label, b.service["svc-cam-%d" % area]["location"],
              ["svc-cam-%d" % area], people)
    elif kind == "security_point":
        first = b.add("suspicious", t0 + rng.uniform(0, 2), label, point, population=rng.choice([2000, 4000, 8000]))
        b.add("crowd", t0, label, near(80), ["svc-traffic-%d" % area], rng.choice([2000, 4000]))
        if rng.random() < 0.6:
            b.add("fake_call", t0 + rng.uniform(1, 5), label, near(60), population=people)
        b.maybe_duplicate(first, "suspicious")
    elif kind == "utility_area":
        pump_loc = b.service["svc-pump-%d" % area]["location"]
        b.add("pump", t0, label, pump_loc, ["svc-power-%d" % area, "svc-pump-%d" % area], people)
        if rng.random() < 0.7:
            b.add("no_water", t0 + rng.uniform(6, 14), label,
                  dict(offset(pump_loc["lat"], pump_loc["lng"], 350, rng), area=name),
                  ["svc-water-%d" % area], people)
    elif kind == "traffic_point":
        first = b.add("accident", t0, label, point, population=rng.choice([200, 500]))
        b.add("jam", t0 + rng.uniform(1, 5), label, near(120), ["svc-traffic-%d" % area], rng.choice([3000, 6000]))
        b.maybe_duplicate(first, "accident")
    elif kind == "fire_point":
        first = b.add("fire", t0, label, point, population=rng.choice([300, 800]))
        b.add("smoke_calls", t0 + rng.uniform(0.5, 4), label, near(150), population=rng.choice([1000, 3000]))
        b.maybe_duplicate(first, "fire")


def generate(seed: int) -> dict:
    """One simulated scenario, with the correct grouping under `truth`."""
    rng = random.Random(seed)
    world = build_world(rng)
    b = _Builder(world, rng)

    kinds = []
    if rng.random() < 0.6:
        kinds.append(rng.choice(NETWORK_KINDS))
    areas = list(range(len(AREAS)))
    rng.shuffle(areas)
    for _ in range(rng.randint(1, 3)):
        kinds.append(rng.choice(LOCAL_KINDS))
    for number, kind in enumerate(kinds):
        _incident(b, kind, areas[number], rng.uniform(0, 40), "I{}:{}".format(number + 1, kind))
    for number in range(rng.randint(0, 3)):
        name, lat, lng = AREAS[rng.randrange(len(AREAS))]
        b.add("noise", rng.uniform(0, 45), "N{}".format(number + 1), dict(offset(lat, lng, 700, rng), area=name))

    order = sorted(range(len(b.reports)), key=lambda i: b.reports[i][0])
    new_id = {old: "G{}".format(position + 1) for position, old in enumerate(order)}
    events, truth = [], {}
    for old in order:
        minute, event, label = b.reports[old]
        event = dict(event, id=new_id[old],
                     timestamp=(START + timedelta(minutes=max(0.0, minute))).replace(microsecond=0).isoformat())
        events.append(event)
        truth.setdefault(label, []).append(new_id[old])
    return {
        "scenario_id": "sim-{}".format(seed), **world, "events": events,
        "truth": {"incidents": sorted(truth.values()),
                  "duplicates": sorted(sorted((new_id[a], new_id[b_])) for a, b_ in b.duplicates)},
    }
