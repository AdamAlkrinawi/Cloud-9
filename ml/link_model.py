"""The trained link model: given the evidence about two events, the probability that they
belong to the same incident.

It is a logistic regression. Training (ml/train.py) needs scikit-learn; using the model does
not: the weights are stored in link_model.json and applied here with the standard library.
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
]


def features(ev: dict) -> List[float]:
    """Turn `grouping.pair_evidence` into the numbers the model reads. Order = FEATURES."""
    metres = ev["metres"]
    has_location = metres is not None
    near = math.exp(-0.5 * (metres / 150.0) ** 2) if has_location else 0.0
    same_area = math.exp(-0.5 * (metres / 700.0) ** 2) if has_location else 0.0
    far = 1.0 if has_location and metres > 1500 else 0.0
    text = ev["semantic"]
    recent = math.exp(-ev["minutes"] / 10.0)
    return [
        near, same_area, far, 0.0 if has_location else 1.0,
        ev["service"],
        text, text if ev["networked"] else 0.0, text * same_area,
        text * far * (0.0 if ev["networked"] else 1.0),
        1.0 if ev["same_category"] else 0.0,
        recent, near * recent, ev["service"] * recent, text * recent,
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
