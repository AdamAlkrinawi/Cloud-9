"""The trained link model: given the evidence about two events, the probability that they
belong to the same incident.

It is a logistic regression. Training (ml/train.py) needs scikit-learn; using the model does
not: the weights are stored in link_model.json and applied here with the standard library.

Besides its own place-and-time features, it reads `real_calls`: the log-odds that a model trained on real San
Francisco 911 calls gives the pair, against two reports 500 m and half an hour apart (ml/realcalls.py). Everything
is weighted here, on simulated scenarios, because no real data labels services and wording; the real calls tell it
how place and time behave in a real city.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Optional

MODEL_FILE = Path(__file__).with_name("link_model.json")

FEATURES = [
    "near",            # within about 150 m
    "same_area",       # within about 700 m
    "far",             # more than 1.5 km apart
    "no_location",     # at least one event has no coordinates
    "service",         # shared service 1.0, direct dependency 0.8, two hops 0.5
    "text",            # similar text
    "text_citywide",   # similar text in a domain where one cause reaches the whole city
    "text_same_area",  # similar text and in the same area
    "text_far_local",  # similar text, far apart, in a local domain (a second fire across town)
    "same_category",
    "recent",          # 1 for simultaneous reports, falling with the time gap
    "near_recent",
    "service_recent",
    "text_recent",
    "real_calls",      # what real 911 calls say on place and time (log-odds against 500 m / 30 min, ml/realcalls.py)
]


# What each feature means, in the words the console shows next to its weight.
LABELS = {
    "near": "קרובים במקום (עד כ-150 מ׳)",
    "same_area": "באותו אזור (עד כ-700 מ׳)",
    "far": "רחוקים (יותר מ-1.5 ק״מ)",
    "no_location": "לאחד הדיווחים אין מיקום",
    "service": "אותו שירות או שירותים תלויים",
    "text": "תוכן דומה",
    "text_citywide": "תוכן דומה בתחום שפוגע בכל העיר",
    "text_same_area": "תוכן דומה באותו אזור",
    "text_far_local": "תוכן דומה, אבל רחוק (אירוע מקומי)",
    "same_category": "אותו סוג אירוע",
    "recent": "קרובים בזמן",
    "near_recent": "קרובים במקום ובזמן",
    "service_recent": "שירות משותף, קרובים בזמן",
    "text_recent": "תוכן דומה, קרובים בזמן",
    "real_calls": "מקום וזמן, כפי שלימדו שיחות 911 אמיתיות",
}


def features(ev: dict) -> List[float]:
    """Turn `grouping.pair_evidence` into the numbers the model reads. Order = FEATURES."""
    metres = ev["metres"]
    has_location = metres is not None
    near = math.exp(-0.5 * (metres / 150.0) ** 2) if has_location else 0.0
    same_area = math.exp(-0.5 * (metres / 700.0) ** 2) if has_location else 0.0
    far = 1.0 if has_location and metres > 1500 else 0.0
    text = ev["semantic"]
    recent = math.exp(-ev["minutes"] / 10.0)
    real = ev.get("real_calls")
    return [
        near, same_area, far, 0.0 if has_location else 1.0,
        ev["service"],
        text, text if ev["networked"] else 0.0, text * same_area,
        text * far * (0.0 if ev["networked"] else 1.0),
        1.0 if ev["same_category"] else 0.0,
        recent, near * recent, ev["service"] * recent, text * recent,
        real if (has_location and real is not None) else 0.0,
    ]


class LinkModel:
    def __init__(self, weights: Dict[str, float], intercept: float, threshold: float, meta: Optional[dict] = None):
        self.weights = [weights[name] for name in FEATURES]
        self.intercept = intercept
        self.threshold = threshold
        self.meta = meta or {}

    @classmethod
    def load(cls, path: Path = MODEL_FILE) -> Optional["LinkModel"]:
        """The saved model, or None when the file is missing or was trained on other features."""
        if not Path(path).exists():
            return None
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if data.get("features") != FEATURES:
            return None
        return cls(data["weights"], data["intercept"], data["threshold"], data.get("meta"))

    def probability(self, ev: dict) -> float:
        z = self.intercept + sum(w * x for w, x in zip(self.weights, features(ev)))
        return 1.0 / (1.0 + math.exp(-z)) if z > -700 else 0.0

    def explain(self, ev: dict) -> dict:
        """The model's own reasoning for one pair, exactly: each feature's learned weight times its value.
        intercept + the sum of the effects = logit, and probability = 1 / (1 + e^-logit)."""
        values = features(ev)
        effects = [{"feature": name, "value": round(x, 3), "weight": round(w, 3), "effect": w * x}
                   for name, w, x in zip(FEATURES, self.weights, values) if abs(w * x) >= 0.01]
        effects.sort(key=lambda e: -abs(e["effect"]))
        logit = self.intercept + sum(w * x for w, x in zip(self.weights, values))
        for e in effects:
            e["effect"] = round(e["effect"], 2)
        return {"intercept": round(self.intercept, 2), "logit": round(logit, 2), "effects": effects}

    def info(self) -> dict:
        """What the model is and how it was tested, from its own file: shown on screen as is."""
        meta = self.meta
        return {
            "model": "logistic regression", "features": len(FEATURES), "threshold": self.threshold,
            "intercept": round(self.intercept, 2),
            "weights": {name: round(w, 2) for name, w in zip(FEATURES, self.weights)},
            "labels": LABELS,
            "trained": meta.get("trained"), "trained_on": meta.get("trained_on"),
            "training_pairs": meta.get("training_pairs"), "same_incident_pairs": meta.get("same_incident_pairs"),
            "test": meta.get("test"), "test_rules_baseline": meta.get("test_rules_baseline"),
            "test_pair_auc": meta.get("test_pair_auc"),
            # place, time and pace come from a model trained on real calls (ml/realcalls.py)
            "real_calls_weight": (round(self.weights[FEATURES.index("real_calls")], 2)
                                  if "real_calls" in FEATURES else None),
        }
