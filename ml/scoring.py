"""Model 2 - scoring: confidence and Risk/Impact score for every event.

The score is the weighted sum from decision D6. Every component is 0..100 and is returned
next to the total, with a one-sentence explanation, so the commander can see why.
"""
from __future__ import annotations

import math
import re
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

_INJECTION = [re.compile(p) for p in cfg.INJECTION_PATTERNS]


def is_active(event: dict) -> bool:
    return event.get("status", "new") in ACTIVE_STATUSES


def severity(event: dict) -> int:
    return int(event.get("severity_reported") or cfg.DEFAULT_SEVERITY)


def suspected_injection(event: dict) -> bool:
    """The report's text gives orders to a language model instead of describing an event."""
    text = " ".join(str(event.get(k) or "") for k in ("title", "description"))
    return any(p.search(text) for p in _INJECTION)


def level(score: float) -> str:
    return next(name for cut, name in cfg.RISK_LEVELS if score >= cut)


# --- confidence -------------------------------------------------------------------

def confidence(event: dict, linked: List[tuple]) -> dict:
    """How sure we are that the report is true.

    linked: [(other_event, link)] for the events in the same incident.
    An independent source reporting from the same place or about the same service raises
    confidence. Suspected disinformation never gains from, or lends, corroboration, and neither
    does a report that tries to give orders to the language model.
    """
    reliability = float(event.get("source_reliability", 0.5))
    base = 1 - (1 - reliability) * cfg.VERIFIED_DISCOUNT if event.get("verified") else reliability
    flags, supporters = [], []
    injection = suspected_injection(event)
    if injection:
        flags.append("suspected_prompt_injection")
        value = min(base, cfg.INJECTION_CONFIDENCE)
    elif event.get("category") == "disinformation":
        flags.append("suspected_disinformation")
        value = base
    else:
        doubt = 1 - base
        for other, link in linked:
            if (other.get("category") == "disinformation" or other.get("source") == event.get("source")
                    or suspected_injection(other)):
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


def life_safety(event: dict, exposure: Optional[dict] = None, triage: Optional[dict] = None) -> float:
    """Danger to life.
    - fire / collapse / gas / rescue / traffic reports: learned from real 911 calls (triage["danger"])
    - a cyber attack: the danger of losing what it attacks (see config)
    - otherwise: the team's value for the category (config.HAZARD)"""
    if triage is not None:
        hazard = triage["danger"]
    else:
        hazard = cfg.HAZARD.get(event.get("category"), 0.3)
        if event.get("category") in cfg.HAZARD_FROM_TARGET and exposure and exposure.get("criticality"):
            hazard = max(hazard, exposure["criticality"] / 5)
    return 100.0 * hazard * severity(event) / 5


def people(event: dict, services: Optional[Dict[str, dict]] = None) -> int:
    """Residents affected: from the report, else the residents served by the services it hits."""
    if event.get("affected_population"):
        return int(event["affected_population"])
    served = [(services or {}).get(s, {}).get("population_served") or 0
              for s in event.get("affected_services", [])]
    return int(max(served or [0]))


def population(event: dict, city_population: Optional[int], services: Optional[Dict[str, dict]] = None) -> float:
    return population_value(people(event, services), city_population)


def population_value(count: float, city_population: Optional[int]) -> float:
    """0..100 on a log scale: from POPULATION_FLOOR people to the whole city."""
    top = city_population or 1_000_000
    if count <= cfg.POPULATION_FLOOR:
        return 0.0
    span = math.log10(top) - math.log10(cfg.POPULATION_FLOOR)
    return 100.0 * min(1.0, (math.log10(count) - math.log10(cfg.POPULATION_FLOOR)) / span)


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


SCOPE_HE = {"city": "כל העיר", "half": "כחצי מהעיר", "areas": "כמה שכונות", "none": "בלי הפסקה ישירה לתושבים"}


def risk(event: dict, services: Dict[str, dict], city_population: Optional[int],
         conf: dict, growth: float, cascade: float, exposure: Optional[dict] = None,
         triage: Optional[dict] = None, near: Optional[List[dict]] = None) -> dict:
    """exposure: {"criticality", "service_ids", "dependent_names"} - what the event can take
    down (the services it hits and everything downstream). Used for cyber attacks.
    triage: what real 911 calls of the same kind needed (ml/triage), or None."""
    danger = life_safety(event, exposure, triage)
    residents = population(event, city_population, services)
    if cfg.LIFE_SAFETY_FLOORS_POPULATION:
        # a direct threat to life is high impact even when few people are in the building
        residents = max(residents, danger)
    crit = criticality(event, services)
    # something physical close to a critical site may take it down: count what that site carries,
    # by distance (full up to NEAR_SITE_FULL_M, half at NEAR_SITE_M). No AI: geometry and the dependency graph.
    for site in near or []:
        crit = max(crit, 100.0 * (site.get("criticality") or 0) / 5 * site["weight"])
        residents = max(residents, population_value(site["residents"] * site["weight"], city_population))
    components = {
        "criticality": crit,
        "life_safety": danger,
        "population": residents,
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
    if triage is not None:
        explanation += (" לפי {:,} קריאות 911 אמיתיות{}: {} טופלה כחירום ב-{:.0%} מהמקרים"
                        " והצריכה 5 יחידות ומעלה ב-{:.0%} (בממוצע {:.1f} יחידות).").format(
            triage["similar_calls"] or 0, " (מדגם קטן)" if (triage["similar_calls"] or 0) < 200 else "",
            triage["call_type_he"], triage["p_emergency"], triage["p_large"], triage["units_per_call"] or 0)
    if event.get("category") in cfg.HAZARD_FROM_TARGET and exposure and exposure.get("dependent_names"):
        explanation += " מתקפה על שירות שתלויים בו: {}.".format(", ".join(exposure["dependent_names"]))
    if near:
        site = max(near, key=lambda s: s["weight"] * s["residents"])
        explanation += " {:.0f} מ׳ מ{}: אם ייפגע, {} ({:,} תושבים).".format(
            site["metres"], site["name"], SCOPE_HE.get(site["scope"], site["scope"]), site["residents"])
    if cascade >= growth and cascade > 0:
        explanation += " צפויה פגיעה בשירות נוסף."
    elif growth > 0:
        explanation += " האירוע חלק מתקרית שמתרחבת."
    if "suspected_prompt_injection" in conf["flags"]:
        explanation += " הטקסט מנסה לתת הוראות למערכת: חשד לניסיון הטעיה."
    elif "needs_verification" in conf["flags"]:
        explanation += " המידע לא מאומת."
    elif conf["corroborated_by"]:
        explanation += " מאושש על ידי {}.".format(", ".join(conf["corroborated_by"]))
    score = round(score, 1)
    return {
        "score": score,
        "level": level(score),
        "components": {k: round(v, 1) for k, v in components.items()},
        "explanation": explanation,
        "real_data": triage,           # what real 911 calls of this kind needed, or null
    }
