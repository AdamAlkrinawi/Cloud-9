"""One sentence on the plan for the two futures (ml/plan.py), by the local model and checked like every sentence.

The numbers are the ML's: where each backup unit goes, what it saves, how long the commander has to send it, and the
hour's projected harm with and without the plan. When a unit was taken away (`left_out`), the sentence says what that
costs against the plan with every unit. The model only words it: every number and name must be in FACTS
(briefing.check_sentence); otherwise the sentence is built from the numbers themselves (`source: "rule"`).
"""
from __future__ import annotations

import json
import time
from typing import Callable, List, Optional

from .briefing import BriefingUnavailable, _numbers, check_sentence, ollama

SYSTEM = """You are the decision assistant of a city emergency operations center. Write ONE Hebrew sentence for the
incident commander about a computed plan.

FACTS (JSON) is the plan: where the city's backup units go in the next hour (placed), what each one keeps running
(saves) or brings back at a minute (brings_back), for how many residents, how many minutes the commander has to send
it (act_within_minutes), and how much of the hour's projected harm the plan avoids (avoided_pct).

If FACTS.left_out is not empty, a unit was taken away: the sentence starts with "בלי" and the unit's name, and says
what FACTS.full_plan kept running that the plan without it does not, and avoided_pct against full_plan.avoided_pct.

Return JSON: {"sentence": one Hebrew sentence, under 30 words, concrete: unit, place, deadline, who is saved}.
Rules: use only numbers, names and minutes that appear in FACTS. Hebrew, plain text, no markdown. Write Hebrew
abbreviations with ״ (gershayim), never with a plain double quote."""


def schema() -> dict:
    return {"type": "object", "properties": {"sentence": {"type": "string"}}, "required": ["sentence"]}


def _placed(plan: dict) -> List[dict]:
    out = []
    for a in plan["plan"]["assignments"]:
        item = {"unit": a["unit_name"], "to": a["service_name"], "arrives_in_minutes": a["eta_minutes"],
                "saves": [s["name"] for s in a["saves"]]}
        if a.get("act_within_minutes") is not None:
            item["act_within_minutes"] = a["act_within_minutes"]
        if a.get("brings_back"):
            item["brings_back"] = {"service": a["brings_back"]["name"], "at_minute": a["brings_back"]["minute"]}
        if a.get("residents_saved"):
            item["residents_saved"] = a["residents_saved"]          # never a zero for the model to repeat
        out.append(item)
    return out


def facts(plan: dict, full: Optional[dict] = None) -> dict:
    left_out = [u["name"] for u in plan["units"] if u.get("excluded")]
    out = {"placed": _placed(plan), "avoided_pct": plan["plan"]["avoided_pct"],
           "harm_without": plan["futures"]["without"]["harm"], "harm_with": plan["futures"]["with"]["harm"],
           "left_out": left_out}
    if left_out and full is not None:
        out["full_plan"] = {"placed": _placed(full), "avoided_pct": full["plan"]["avoided_pct"]}
    return out


def _thousands(n: int) -> str:
    return "{:,}".format(n) if n else "0"


def lost(f: dict) -> List[str]:
    """What the plan with every unit kept running and the plan without the unit taken away does not."""
    if not f.get("full_plan"):
        return []
    kept = {x for q in f["placed"] for x in q["saves"]} | {q["brings_back"]["service"] for q in f["placed"] if q.get("brings_back")}
    full = [s for p in f["full_plan"]["placed"] for s in p["saves"]] + \
           [p["brings_back"]["service"] for p in f["full_plan"]["placed"] if p.get("brings_back")]
    return [s for s in dict.fromkeys(full) if s not in kept]


def _says(sentence: str, name: str, words: int = 1) -> bool:
    return " ".join(name.split()[:words]) in sentence


def rule_sentence(f: dict) -> str:
    """The same facts said plainly, when the model is off or wrote something the checks refused."""
    if f["left_out"] and f.get("full_plan"):
        lost = globals()["lost"](f)
        what = "לא נשמרים: {}".format(", ".join(lost)) if lost else "שום שירות לא נשמר פחות"
        return "בלי {}: {}; הנזק הנמנע יורד מ-{}% ל-{}%.".format(
            ", ".join(f["left_out"]), what, f["full_plan"]["avoided_pct"], f["avoided_pct"])
    if not f["placed"]:
        return "אין יחידת גיבוי פנויה שמגיעה בזמן לשירות שבסיכון: שני העתידים זהים."
    parts = []
    for p in f["placed"]:
        who = " ל-{} תושבים".format(_thousands(p["residents_saved"])) if p.get("residents_saved") else ""
        if p["saves"]:
            when = " בתוך {} דק׳".format(p["act_within_minutes"]) if p.get("act_within_minutes") is not None else ""
            parts.append("{} ל{}{} שומר על {}{}".format(p["unit"], p["to"], when, ", ".join(p["saves"]), who))
        elif p.get("brings_back"):
            parts.append("{} מחזיר את {} לפעולה בעוד {} דק׳{}".format(p["unit"], p["brings_back"]["service"],
                                                                     p["brings_back"]["at_minute"], who))
    return "; ".join(parts) + "."


def _refused(sentence, f: dict) -> Optional[str]:
    """Why the sentence may not be used, or None: a number not in FACTS, or it leaves out what matters (every unit of
    the plan; or which unit was taken away and what stops running)."""
    reason = check_sentence(sentence, _numbers(f), set())
    if reason:
        return reason
    if f["left_out"]:
        if not any(_says(sentence, n, 2) for n in f["left_out"]):
            return "does not say which unit was taken away"
        if lost(f) and not any(_says(sentence, n, 2) for n in lost(f)):
            return "does not say what stops running"
        return None
    if sentence.strip().startswith("בלי"):
        return "says a unit was taken away, and none was"
    missing = [p["unit"] for p in f["placed"] if not _says(sentence, p["unit"], 2)]
    return "leaves out a unit: {}".format(missing[0]) if missing else None


def explain(plan: dict, full: Optional[dict] = None, llm: Optional[Callable] = None, offline: bool = False) -> dict:
    started = time.time()
    f = facts(plan, full)
    fallback = {"sentence": rule_sentence(f), "source": "rule", "checks": {"sentences": 0, "replaced": []}}
    if offline:
        return fallback
    call = llm or (lambda m, s: ollama(m, s, max_tokens=160))
    messages = [{"role": "system", "content": SYSTEM},
                {"role": "user", "content": "FACTS:\n" + json.dumps(f, ensure_ascii=False, separators=(",", ":"))}]
    refused: List[str] = []
    sentence = None
    for _ in range(2):                       # one more try, told why the first was refused
        try:
            answer = call(messages, schema())
        except BriefingUnavailable as error:
            return dict(fallback, error=str(error))
        sentence = (answer or {}).get("sentence") if isinstance(answer, dict) else None
        reason = _refused(sentence, f)
        if not reason:
            break
        refused.append(reason)
        messages = messages + [{"role": "assistant", "content": json.dumps(answer, ensure_ascii=False)},
                               {"role": "user", "content": "Refused: {}. Write the sentence again, following the rules.".format(reason)}]
    else:
        return dict(fallback, error="the sentence failed the checks: {}".format(refused[-1]),
                    checks={"sentences": len(refused), "replaced": refused})
    return {"sentence": sentence.strip(), "source": "ai", "seconds": round(time.time() - started, 1),
            "checks": {"sentences": len(refused) + 1, "replaced": refused}}
