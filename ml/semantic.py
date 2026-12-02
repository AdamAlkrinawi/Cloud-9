"""Text similarity between two reports.

`DomainLexicon` is the default: it tags each report with operational domains
(telecom, water, crowd...) from Hebrew/English keyword stems and compares the tags.
It needs no download and is deterministic, which is what we want for the demo.

Any object with `similarity(text_a, text_b) -> float in 0..1` can replace it,
for example a multilingual sentence-embedding model. See README.
"""
from __future__ import annotations

import math
import re
from typing import Dict

_FINALS = str.maketrans("ךםןףץ", "כמנפצ")
_NIQQUD = re.compile(r"[֑-ׇ]")

# Stems are matched as substrings after normalisation (final letters folded,
# punctuation turned into spaces). A stem written with spaces around it must match a whole word.
DOMAINS: Dict[str, tuple] = {
    # Not "רשת" or "מוקד" on their own: "רשת החיישנים", "מתקשרת למוקד 106" (a resident reporting
    # something else) and "מוקד הרעידה" (an epicentre) are not telecom faults.
    "telecom": ("תקשורת", "טלפונ", "סלולר", "אינטרנט", "קווי", "מתנתק", "לא מקבל שיחות", "אין מענה",
                "רכיבי רשת", "תקלת רשת", "רשת הסלולר", "רשת סלולר"),
    "cyber": ("סייבר", "כופר", "הצפנ", "נוזק", "פריצ", " soc ", "malware", "ransomware", "דלף"),
    "power": ("חשמל", " מתח ", "תחנת משנה", "תחנת המשנה", "גנרטור"),
    "water": (" מימ ", " המימ ", " במימ ", "משאב", " לחצ ", "ביוב", "ברזימ"),
    "crowd": ("קהל", "התקהלות", "צפיפות", "כיכר", "ריכוז אנשימ"),
    "security": ("ביטחוני", "חפצ חשוד", "פיגוע", " ירי ", "יריות", "מחבל", "פינוי", "לפנות"),
    "disinformation": ("deepfake", "מזויפ", "פייק", "הקלטה", "מופצ", "שמועה", "דוברות"),
    "traffic": ("רמזור", "תנועה", "פקק", "כביש", "תאונה", "התנגשות", "צומת"),
    "medical": ("נפגע", "פצוע", "אמבולנס", "בית חולימ", " מד א "),
    "fire": ("שריפה", "דליקה", "עשנ", "כיבוי", " אש "),
    # Missiles, rockets, interceptions. Not "נפיל" on its own ("נפילת רשת" is a telecom outage), not "רקט"
    # ("דירקטור") and not "התרעה" (sensors raise alerts too).
    "strike": ("טיל", "רקטה", "רקטות", "יירוט", "יורט", "מיירט", "רסיס", "שיגור", "מטח ", "מטחי", "אזעק",
               "צבע אדומ", "כיפת ברזל", "פגיעה ישירה", "פיצוצ", "תת חימוש", "פצצונ", "חבלנ"),
}

# The domains in Hebrew, for the explanation on screen ("תוכן דומה: אש, טילים").
DOMAIN_HE = {"telecom": "תקשורת", "cyber": "סייבר", "power": "חשמל", "water": "מים", "crowd": "קהל",
             "security": "ביטחון", "disinformation": "מידע כוזב", "traffic": "תנועה", "medical": "רפואה",
             "fire": "אש", "strike": "טילים"}


def normalise(text: str) -> str:
    text = _NIQQUD.sub("", text or "").lower().translate(_FINALS)
    text = re.sub(r"[^\w]+", " ", text)
    return " " + text.strip() + " "


def _stem(stem: str) -> str:
    return stem.lower().translate(_FINALS)


class DomainLexicon:
    """Similarity = cosine between the two reports' domain tags."""

    def tags(self, text: str) -> Dict[str, float]:
        norm = normalise(text)
        found = {}
        for domain, stems in DOMAINS.items():
            hits = sum(norm.count(_stem(stem)) for stem in stems)
            if hits:
                found[domain] = math.sqrt(hits)
        return found

    def similarity(self, text_a: str, text_b: str) -> float:
        a, b = self.tags(text_a), self.tags(text_b)
        if not a or not b:
            return 0.0
        dot = sum(a[k] * b[k] for k in a if k in b)
        norm = math.sqrt(sum(v * v for v in a.values())) * math.sqrt(sum(v * v for v in b.values()))
        return dot / norm if norm else 0.0

    def shared(self, text_a: str, text_b: str) -> list:
        return sorted(set(self.tags(text_a)) & set(self.tags(text_b)))
