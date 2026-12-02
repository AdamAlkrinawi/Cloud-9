"""Explainable Risk/Impact score (0-100). Every factor carries a plain-Hebrew explanation."""
from __future__ import annotations

from .graph import AFFECTED, CityGraph

LEVELS = [(75, "critical", "קריטי"), (50, "high", "גבוה"), (25, "medium", "בינוני"), (0, "low", "נמוך")]


def level_of(score: float) -> tuple[str, str]:
    for th, key, he in LEVELS:
        if score >= th:
            return key, he
    return "low", "נמוך"


def compute_risk(
    graph: CityGraph,
    events: list[dict],
    statuses: dict[str, str],
    predictions: list[dict],
    now_min: float,
) -> dict:
    assets = {e["asset"] for e in events if e.get("asset")}
    affected = [a for a in assets if statuses.get(a, "ok") in AFFECTED]
    factors = []

    # 1. Severity of what is still affected (an asset brought back to ok stops counting)
    live_sev = [e["severity"] for e in events if not e.get("asset") or statuses.get(e["asset"], "ok") in AFFECTED]
    sev = max(live_sev) if live_sev else 1
    factors.append({"key": "severity", "label": "חומרת הדיווחים", "points": sev * 6, "max": 30,
                    "why": f"הדיווח החמור ביותר שעדיין בתוקף בדרגה {sev} מתוך 5"})

    # 2. Breadth: how many services are hit right now
    sectors = {graph.assets[a]["sector"] for a in affected}
    pts = min(len(affected) * 4, 20)
    names = ", ".join(graph.assets[a]["name"] for a in affected[:4]) if affected else "אין"
    factors.append({"key": "breadth", "label": "היקף הפגיעה", "points": pts, "max": 20,
                    "why": f"{len(affected)} שירותים פגועים כעת ב-{len(sectors)} תחומים ({names})"})

    # 3. Expected deterioration in the next hour
    det = sum(p["prob"] * graph.assets[p["asset"]]["criticality"] * 1.3 for p in predictions)
    pts = min(round(det), 25)
    soon = [p for p in predictions if p["eta_min"] <= 30]
    why = (f"{len(predictions)} שירותים נוספים צפויים להיפגע בשעה הקרובה, {len(soon)} מהם בתוך 30 דק'"
           if predictions else "לא צפויה התפשטות לשירותים נוספים בשעה הקרובה")
    factors.append({"key": "cascade", "label": "צפי הידרדרות (60 דק')", "points": pts, "max": 25, "why": why})

    # 4. Population impact (affected + likely-affected)
    pop = sum(graph.assets[a]["population"] for a in affected)
    pop += sum(graph.assets[p["asset"]]["population"] * p["prob"] for p in predictions if p["prob"] >= 0.5)
    pts = min(round(pop / 120000 * 15), 15)
    factors.append({"key": "population", "label": "תושבים מושפעים", "points": pts, "max": 15,
                    "why": f"כ-{int(pop):,} תושבים מושפעים או צפויים להיות מושפעים"})

    # 5. Trend: activity in the last 10 minutes
    recent = [e for e in events if now_min * 60 - e["t"] <= 600]
    pts = min(round(len(recent) * 2.5), 10)
    factors.append({"key": "trend", "label": "מגמה", "points": pts, "max": 10,
                    "why": f"{len(recent)} דיווחים חדשים ב-10 הדקות האחרונות" if recent else "אין דיווחים חדשים ב-10 הדקות האחרונות"})

    score = min(sum(f["points"] for f in factors), 100)
    trust = [e.get("trust", 0.8) * e.get("confidence", 0.8) for e in events]
    conf = round(sum(trust) / len(trust), 2) if trust else 0.5
    lvl, lvl_he = level_of(score)
    return {"score": int(score), "level": lvl, "level_he": lvl_he, "factors": factors, "confidence": conf}
