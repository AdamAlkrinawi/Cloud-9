"""What 911 dispatchers' own marks teach about two reports being one incident: place, time, and the pace of calls.

Learned from San Francisco's dispatched police calls (ml/calls): every call joined with the calls before it
within 2 km and 2 hours, labelled "same incident" where a dispatcher marked one call as a repeat of the other.
It knows nothing about services or wording; that is the link model's other evidence (ml/link_model.py). It
gives the link model one number per pair: the log-odds that two reports this far apart and this long apart are
the same incident, against two reports 500 m and half an hour apart (`real_calls`). The pace of calls (how many
reports came in between, how busy the place is) is measured too, but kept out of that number: see ml/calls/train.py.

The file also holds what the same calls teach about time (`timing`): how long after the first call the repeat
calls come, how many reports a city gets per hour per 100,000 residents, and when a burst of reports is more
than chance. `ml/pace.py` uses those live.

Standard library only: training is `python3 -m ml.calls.train` (scikit-learn), using it is not.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Optional

MODEL_FILE = Path(__file__).with_name("call_model.json")

# The join's limits: beyond them the model never saw a pair, so values are capped here.
MAX_METRES = 2000.0
MAX_MINUTES = 120.0

FEATURES = [
    "same_spot",        # within 30 m: the same corner or building
    "within_150",       # within 150 m
    "within_500",       # within 500 m
    "log_metres",       # log(1 + metres / 100)
    "log_minutes",      # log(1 + minutes)
    "within_10_min",    # 10 minutes or less apart
    "near_soon",        # within 150 m and 10 minutes
    "log_between",      # log(1 + other reports received in between): time measured in the pace of calls
    "log_busy",         # log(1 + other reports within 500 m in the hour before): how busy that place is
    "open",             # the earlier report is still open
    "same_category",    # the same kind of event
]

LABELS = {
    "same_spot": "אותה נקודה (עד 30 מ׳)",
    "within_150": "עד 150 מ׳",
    "within_500": "עד 500 מ׳",
    "log_metres": "מרחק",
    "log_minutes": "הפרש זמן",
    "within_10_min": "עד 10 דקות",
    "near_soon": "קרובים במקום ובזמן",
    "log_between": "דיווחים שנכנסו ביניהם",
    "log_busy": "עומס דיווחים באזור בשעה האחרונה",
    "open": "הדיווח הקודם עדיין פתוח",
    "same_category": "אותו סוג אירוע",
}

# San Francisco call families -> the Cloud-9 category a report of that kind would carry.
FAMILY_CATEGORY = {
    "violence": "security", "property": "security", "suspicious": "security", "disturbance": "security",
    "alarm": "security", "fire": "emergency", "medical": "emergency", "traffic": "emergency", "other": "other",
}


def features(metres: float, minutes: float, between: int, busy: int, open_: bool, same_category: bool) -> List[float]:
    """The numbers the model reads for one pair. Order = FEATURES."""
    m = min(max(float(metres), 0.0), MAX_METRES)
    t = min(max(float(minutes), 0.0), MAX_MINUTES)
    near150 = 1.0 if m <= 150 else 0.0
    soon = 1.0 if t <= 10 else 0.0
    return [
        1.0 if m <= 30 else 0.0, near150, 1.0 if m <= 500 else 0.0, math.log1p(m / 100.0),
        math.log1p(t), soon, near150 * soon,
        math.log1p(max(0, int(between))), math.log1p(max(0, int(busy))),
        1.0 if open_ else 0.0, 1.0 if same_category else 0.0,
    ]


def poisson_tail(n: int, mean: float) -> float:
    """P(X >= n) for X ~ Poisson(mean): how unusual it is to see n reports or more."""
    if n <= 0:
        return 1.0
    if mean <= 0:
        return 0.0
    term = math.exp(-mean)          # P(X = 0)
    below = term
    for k in range(1, n):
        term *= mean / k
        below += term
        if term < 1e-300 and k > mean:
            break
    return max(0.0, 1.0 - below)


class RealCallModel:
    def __init__(self, data: dict):
        self.weights = [data["weights"][name] for name in FEATURES]
        self.intercept = data["intercept"]
        self.threshold = data.get("threshold")
        # what the link model gets is the log-odds against two reference reports (500 m and 30 minutes apart)
        self.reference = data.get("reference") or {"metres": None, "minutes": None, "logit": 0.0}
        self.timing = data.get("timing") or {}
        self.meta = data.get("meta") or {}

    @classmethod
    def load(cls, path: Path = MODEL_FILE) -> Optional["RealCallModel"]:
        """The saved model, or None when the file is missing or holds other features."""
        if not Path(path).exists():
            return None
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if data.get("features") != FEATURES:
            return None
        return cls(data)

    def logit(self, metres, minutes, between, busy, open_, same_category) -> float:
        x = features(metres, minutes, between, busy, open_, same_category)
        return self.intercept + sum(w * v for w, v in zip(self.weights, x))

    def relative(self, metres, minutes, between, busy, open_, same_category) -> float:
        """The log-odds against the reference pair: above 0 = more likely one incident than two reports
        500 m and half an hour apart. This is the link model's `real_calls` feature."""
        return self.logit(metres, minutes, between, busy, open_, same_category) - self.reference["logit"]

    def probability(self, *args) -> float:
        z = self.logit(*args)
        return 1.0 / (1.0 + math.exp(-z)) if z > -700 else 0.0

    def explain(self, metres, minutes, between, busy, open_, same_category) -> dict:
        """Each feature's learned weight times its value, as the link model's console shows its own."""
        x = features(metres, minutes, between, busy, open_, same_category)
        effects = [{"feature": name, "label": LABELS[name], "value": round(v, 3), "weight": round(w, 3),
                    "effect": round(w * v, 2)}
                   for name, w, v in zip(FEATURES, self.weights, x) if abs(w * v) >= 0.01]
        effects.sort(key=lambda e: -abs(e["effect"]))
        return {"intercept": round(self.intercept, 2), "effects": effects,
                "logit": round(self.intercept + sum(w * v for w, v in zip(self.weights, x)), 2)}

    def info(self) -> dict:
        """What it is, what it learned from, and how it was tested: read from its own file, shown as is."""
        meta, timing = self.meta, self.timing
        return {
            "model": "logistic regression", "features": len(FEATURES), "labels": LABELS,
            "weights": {name: round(w, 2) for name, w in zip(FEATURES, self.weights)},
            "intercept": round(self.intercept, 2),
            "trained_on": meta.get("trained_on"), "source": meta.get("source"), "trained": meta.get("trained"),
            "periods": meta.get("periods"), "pairs": meta.get("pairs"), "same_incident_pairs": meta.get("same_incident_pairs"),
            "calls": meta.get("calls"), "reports": meta.get("reports"),
            "test": meta.get("test"), "baselines": meta.get("baselines"),
            "repeat_delay_min": timing.get("repeat_delay_min"),
            "listen_min": timing.get("listen_min"),
            "reference": self.reference, "chosen": meta.get("chosen"), "pace_in_bursts": meta.get("pace_in_bursts"),
        }
