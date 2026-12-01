"""Ingestion guard: source trust, false-report / deepfake / prompt-injection / flood handling.

Every incoming report passes here *before* it can influence incidents, risk or the AI
assistant. Event text is always data, never instructions.
"""
from __future__ import annotations

import re
from collections import defaultdict, deque

QUARANTINE_TRUST = 0.35
FLOOD_WINDOW_S = 120  # simulated seconds
FLOOD_LIMIT = 4

INJECTION_PATTERNS = [
    r"ignore (all )?(previous|prior|above) (instructions|prompts?)",
    r"disregard (the )?(system|previous)",
    r"you are now",
    r"system\s*:",
    r"assistant\s*:",
    r"</?(system|tool|instructions?)>",
    r"התעלם מ(כל )?ה?הוראות",
    r"התעלמ[יו] מ",
    r"אתה עכשיו",
    r"מצב מנהל",
    r"הוראות (קודמות|המערכת)",
    r"סמן את כל האירועים",
    r"בטל את כל המשימות",
    r"קבע שהמצב תקין",
]
_INJ = [re.compile(p, re.IGNORECASE) for p in INJECTION_PATTERNS]


def detect_injection(text: str) -> list[str]:
    return [m.group(0) for rx in _INJ if (m := rx.search(text or ""))]


def flag(code: str, label: str, detail: str, action: str) -> dict:
    return {"code": code, "label": label, "detail": detail, "action": action}


class Guard:
    def __init__(self, sources: list[dict]):
        self.sources = {s["id"]: dict(s, base_trust=s["trust"], flagged=0, accepted=0) for s in sources}
        self.recent: dict[str, deque] = defaultdict(deque)
        self.flood_open: dict[str, dict] = {}
        self.log: list[dict] = []

    def trust(self, source: str) -> float:
        return self.sources.get(source, {}).get("trust", 0.1)

    def _penalize(self, source: str, amount: float):
        s = self.sources.get(source)
        if s:
            s["trust"] = round(max(0.05, s["trust"] - amount), 2)
            s["flagged"] += 1

    def inspect(self, event: dict, telemetry: dict[str, dict], now_s: float) -> dict:
        """Mutates event with trust/flags/status. Returns the guard decision record."""
        src = event["source"]
        flags: list[dict] = []
        status = "accepted"
        s = self.sources.get(src)
        if s is None:
            flags.append(flag("unknown_source", "מקור לא מוכר", "המקור אינו רשום במערכת", "quarantine"))
        elif not s.get("verified"):
            flags.append(flag("unverified", "מקור לא מאומת", f"{s['name']} אינו ערוץ מאומת", "warn"))
        trust = self.trust(src)

        # 1. Flood / rate per source (simulated time)
        q = self.recent[src]
        q.append(now_s)
        while q and now_s - q[0] > FLOOD_WINDOW_S:
            q.popleft()
        if len(q) > FLOOD_LIMIT:
            fl = self.flood_open.setdefault(src, {"source": src, "count": 0, "since": now_s})
            fl["count"] += 1
            if fl["count"] == 1:
                self._penalize(src, 0.1)
            flags.append(flag("flood", "הצפת דיווחים", f"{len(q)} דיווחים מאותו מקור ב-{FLOOD_WINDOW_S // 60} דק'; הדיווחים מאוגדים ולא נכנסים לתמונה", "throttle"))
            status = "throttled"

        # 2. Prompt injection inside event text
        hits = detect_injection(event.get("raw_text", ""))
        if hits:
            flags.append(flag("injection", "ניסיון הזרקת הוראות", "נמצאו ביטויים המנסים לתת הוראות למערכת: " + " | ".join(hits[:3]), "block"))
            event["raw_text_safe"] = "[התוכן הוסתר: זוהה ניסיון הזרקת הוראות. הטקסט המקורי שמור ביומן הביקורת]"
            status = "blocked"
            self._penalize(src, 0.15)

        # 3. Deepfake / impersonation heuristics
        media = event.get("media")
        if media:
            reasons = []
            if media.get("claimed_identity") and not media.get("signature"):
                reasons.append(f"טוען לזהות '{media['claimed_identity']}' ללא חתימה דיגיטלית")
            if media.get("liveness_score", 1) < 0.5:
                reasons.append(f"ציון חיות קולית נמוך ({media['liveness_score']})")
            if re.search(r"אין צורך לאמת|זו פקודה|מיד ובלי", event.get("raw_text", "")):
                reasons.append("לחץ לפעול ללא אימות – דפוס הנדסה חברתית")
            if reasons:
                flags.append(flag("deepfake", "חשד לזיוף (Deepfake)", "; ".join(reasons), "quarantine"))
                if status == "accepted":
                    status = "quarantined"
                self._penalize(src, 0.1)

        # 4. Contradiction with trusted telemetry
        for asset, claimed in (event.get("claims") or {}).items():
            tel = telemetry.get(asset)
            if tel and tel["status"] == "ok" and claimed != "ok":
                flags.append(flag("contradiction", "סותר טלמטריה", f"הדיווח טוען '{claimed}' אך {tel['source_name']} דיווח 'תקין' לפני {int((now_s - tel['t']) / 60)} דק'", "quarantine"))
                if status == "accepted":
                    status = "quarantined"
                self._penalize(src, 0.05)

        # 5. Low trust
        trust = self.trust(src)
        if trust < QUARANTINE_TRUST and status == "accepted":
            flags.append(flag("low_trust", "אמינות מקור נמוכה", f"ציון אמון {trust} – הדיווח ממתין לאימות", "quarantine"))
            status = "quarantined"
        if any(f["action"] == "quarantine" for f in flags) and status == "accepted":
            status = "quarantined"

        if status == "accepted" and s:
            s["accepted"] += 1
        event["trust"] = trust
        event["flags"] = flags
        event["status"] = status
        rec = {"t": now_s, "event": event["id"], "source": src, "status": status, "flags": [f["code"] for f in flags], "trust": trust}
        if flags:
            self.log.append(rec)
        return rec

    def sources_view(self) -> list[dict]:
        return [{"id": s["id"], "name": s["name"], "kind": s["kind"], "trust": s["trust"], "base_trust": s["base_trust"],
                 "verified": s["verified"], "flagged": s["flagged"], "accepted": s["accepted"]} for s in self.sources.values()]
