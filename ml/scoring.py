"""Model 2 - scoring: confidence and Risk/Impact score for every event.

The score is the weighted sum from decision D6. Every component is 0..100 and is returned
next to the total, with a one-sentence explanation, so the commander can see why.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional

from . import config as cfg

ACTIVE_STATUSES = ("new", "verified", "in_progress")

COMPONENT_NAMES = {
    "criticality": "קריטיות השירות",
    "life_safety": "סכנת חיים וביטחון",
    "population": "אוכלוסייה מושפעת",
    "trend": "מגמת הידרדרות",
    "certainty": "ודאות",
}


def is_active(event: dict) -> bool:
    return event.get("status", "new") in ACTIVE_STATUSES


def severity(event: dict) -> int:
    return int(event.get("severity_reported") or cfg.DEFAULT_SEVERITY)


# --- confidence -------------------------------------------------------------------

def confidence(event: dict, linked: List[tuple]) -> dict:
    """How sure we are that the report is true.

    linked: [(other_event, link)] for the events in the same incident.
    An independent source reporting from the same place or about the same service raises
    confidence. Suspected disinformation never gains from, or lends, corroboration.
    """
    reliability = float(event.get("source_reliability", 0.5))
    base = 1 - (1 - reliability) * cfg.VERIFIED_DISCOUNT if event.get("verified") else reliability
    flags, supporters = [], []
    if event.get("category") == "disinformation":
        flags.append("suspected_disinformation")
        value = base
    else:
        doubt = 1 - base
        for other, link in linked:
            if other.get("category") == "disinformation" or other.get("source") == event.get("source"):
                continue
            if not is_active(other) or link["co_located"] < 0.5:
                continue
            other_rel = float(other.get("source_reliability", 0.5))
            other_base = 1 - (1 - other_rel) * cfg.VERIFIED_DISCOUNT if other.get("verified") else other_rel
            doubt *= 1 - cfg.CORROBORATION * other_base * link["co_located"]
            supporters.append(other["id"])
        value = 1 - doubt
    if not event.get("verified"):
        flags.append("unverified")
    if value < cfg.LOW_CONFIDENCE:
        flags.append("needs_verification")
    return {"value": round(value, 2), "base": round(base, 2),
            "corroborated_by": supporters, "flags": flags}


# --- score components -------------------------------------------------------------

def criticality(event: dict, services: Dict[str, dict]) -> float:
    levels = [services[s]["criticality"] for s in event.get("affected_services", []) if s in services]
    return 100.0 * (max(levels) if levels else severity(event)) / 5


def life_safety(event: dict) -> float:
    return 100.0 * cfg.HAZARD.get(event.get("category"), 0.3) * severity(event) / 5


def population(event: dict, city_population: Optional[int]) -> float:
    people = event.get("affected_population") or 0
    top = city_population or 1_000_000
    if people <= cfg.POPULATION_FLOOR:
        return 0.0
    span = math.log10(top) - math.log10(cfg.POPULATION_FLOOR)
    return 100.0 * min(1.0, (math.log10(people) - math.log10(cfg.POPULATION_FLOOR)) / span)


def incident_growth(recent_reports: int) -> float:
    """0 for a single report, rising towards 100 as more reports join the incident."""
    return 100.0 * (1 - math.exp(-(max(1, recent_reports) - 1) / 2))


def cascade_pressure(event_id: str, forecast: List[dict]) -> float:
    """How much new damage this event is about to cause further down the graph."""
    worst = 0.0
    for item in forecast:
        if event_id in item["event_ids"]:
            soon = 1.0 if item["within_minutes"] <= 30 else 0.7
            worst = max(worst, item["expected_degradation"] * (item["criticality"] or 3) / 5 * soon)
    return 100.0 * worst


def risk(event: dict, services: Dict[str, dict], city_population: Optional[int],
         conf: dict, growth: float, cascade: float) -> dict:
    danger = life_safety(event)
    people = population(event, city_population)
    if cfg.LIFE_SAFETY_FLOORS_POPULATION:
        # a direct threat to life is high impact even when few people are in the building
        people = max(people, danger)
    components = {
        "criticality": criticality(event, services),
        "life_safety": danger,
        "population": people,
        "trend": max(growth, cascade),
        "certainty": 100.0 * conf["value"],
    }
    score = sum(cfg.RISK_WEIGHTS[k] * v for k, v in components.items())
    if not is_active(event):
        score = 0.0
    contributions = {k: cfg.RISK_WEIGHTS[k] * v for k, v in components.items()}
    top = sorted(contributions, key=contributions.get, reverse=True)[:2]
    parts = ["{} {:.0f}".format(COMPONENT_NAMES[k], components[k]) for k in top]
    explanation = "ציון {:.0f}: בעיקר {}.".format(score, " ו".join(parts))
    if cascade >= growth and cascade > 0:
        explanation += " צפויה פגיעה בשירות נוסף."
    elif growth > 0:
        explanation += " האירוע חלק מתקרית שמתרחבת."
    if "needs_verification" in conf["flags"]:
        explanation += " המידע לא מאומת."
    elif conf["corroborated_by"]:
        explanation += " מאושש על ידי {}.".format(", ".join(conf["corroborated_by"]))
    return {
        "score": round(score, 1),
        "components": {k: round(v, 1) for k, v in components.items()},
        "explanation": explanation,
    }
