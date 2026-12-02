"""Apply the triage model (trained on real 911 calls) to a Cloud-9 report. Standard library only.

    from ml.triage.model import TriageModel
    TriageModel.load().assess(event)   ->  None, or {"call_type", "p_emergency", "p_large", "danger", ...}

Danger (0..1) = half "how life-threatening" (the chance dispatchers end up treating such a call as an
emergency) + half "how big" (the chance it needs 5+ units, relative to a building fire at top
priority, capped at 1). Both are learned from real calls; see ml/triage/train.py.

A report is matched to a San Francisco call type only when there is a real counterpart: building
collapse, building fire, gas leak, explosion, hazardous materials, traffic collision, rescues. The
match is a visible table (MATCH below), by category "emergency" and words in the report. Reports
the 911 data cannot speak for (cyber, utility outages, crowds, police, mass-casualty, disinformation)
are not matched, and keep the danger set by the team (ml/config.py HAZARD).
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Optional

MODEL_FILE = Path(__file__).with_name("triage_model.json")

# (SF call type, Hebrew name, words in the report). First match wins, so the more severe come first.
MATCH = (
    ("Confined Space / Structure Collapse", "קריסת מבנה", ("קרס", "קריסה", "הריסות", "לכוד")),
    ("Explosion", "פיצוץ", ("פיצוץ",)),
    ("Structure Fire / Smoke in Building", "שריפה במבנה", ("שריפה", "דליקה", "עשן", " אש ")),
    ("HazMat", "חומרים מסוכנים", ("חומ״ס", "חומרים מסוכנים", "כימיקל")),
    ("Gas Leak (Natural and LP Gases)", "דליפת גז", ("גז",)),
    ("Water Rescue", "חילוץ ממים", ("טובע", "חילוץ ממים", "נסחף")),
    ("Elevator / Escalator Rescue", "חילוץ ממעלית", ("מעלית",)),
    ("Traffic Collision", "תאונת דרכים", ("תאונה", "התנגשות", "התהפך")),
)
CATEGORIES = ("emergency",)
ANCHOR = ("Structure Fire / Smoke in Building", "3")   # "full danger": a building fire at top priority


def initial_priority(event: dict) -> str:
    """Our reported severity (1-5) as SF's initial priority: 3 = emergency, 2 = urgent, 1 = routine."""
    severity = int(event.get("severity_reported") or 3)
    return "3" if severity >= 4 else "2" if severity == 3 else "1"


class TriageModel:
    def __init__(self, data: dict):
        self.data = data
        self.types, self.priorities = data["types"], data["priorities"]
        self.pairs = {p: i for i, p in enumerate(data.get("pairs", []))}
        self.models = data["models"]
        self.anchor = self.p_large(*ANCHOR)

    @classmethod
    def load(cls, path: Path = MODEL_FILE) -> Optional["TriageModel"]:
        if not path.exists():
            return None
        return cls(json.loads(path.read_text(encoding="utf-8")))

    def probability(self, label: str, call_type: str, priority: str) -> float:
        """P(label) for a call like this (logistic regression); label = "large" or "emergency"."""
        model = self.models[label]
        coef, z = model["coef"], model["intercept"]
        t = call_type if call_type in self.types else "Other"
        z += coef[self.types.index(t)]
        if priority in self.priorities:
            z += coef[len(self.types) + self.priorities.index(priority)]
        pair = self.pairs.get("{}|{}".format(t, priority))         # the (type, priority) combination
        if pair is not None:
            z += coef[len(self.types) + len(self.priorities) + pair]
        return 1 / (1 + math.exp(-z))

    def info(self) -> dict:
        """What the danger model is and how it was tested, from its own file."""
        test = {label: (m.get("test_2024") or {}).get("model", {}) for label, m in self.models.items()}
        return {
            "what": self.data.get("what"), "source": self.data.get("source"), "trained": self.data.get("trained"),
            "train_calls": self.data.get("train_calls"), "test_calls": self.data.get("test_calls"),
            "auroc_emergency": test.get("emergency", {}).get("auroc"), "auroc_large": test.get("large", {}).get("auroc"),
        }

    def p_large(self, call_type: str, priority: str) -> float:
        return self.probability("large", call_type, priority)

    def p_emergency(self, call_type: str, priority: str) -> float:
        return self.probability("emergency", call_type, priority)

    def match(self, event: dict) -> Optional[tuple]:
        if event.get("category") not in CATEGORIES:
            return None
        text = " {} {} ".format(event.get("title") or "", event.get("description") or "")
        for call_type, name_he, words in MATCH:
            if any(w in text for w in words):
                return call_type, name_he
        return None

    def assess(self, event: dict) -> Optional[dict]:
        found = self.match(event)
        if not found:
            return None
        call_type, name_he = found
        priority = initial_priority(event)
        p_large, p_emergency = self.p_large(call_type, priority), self.p_emergency(call_type, priority)
        info = self.data["per_type"].get(call_type, {})
        return {
            "call_type": call_type, "call_type_he": name_he, "initial_priority": priority,
            "p_emergency": round(p_emergency, 3),                     # P(treated as an emergency)
            "p_large": round(p_large, 3),                             # P(5+ units)
            "danger": round(0.5 * p_emergency + 0.5 * min(1.0, p_large / self.anchor), 3),
            "units_per_call": info.get("units_per_call"),             # real average for this kind of call
            "similar_calls": info.get("calls"),                       # how many real calls stand behind it
            "source": "SF 911, {:,} calls 2019-2023; tested on 2024".format(self.data["train_calls"]),
        }
