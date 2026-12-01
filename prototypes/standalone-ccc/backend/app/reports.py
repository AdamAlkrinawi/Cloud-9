"""SITREP (one page for the mayor) and automatic After-Action Report — built from state only."""
from __future__ import annotations

from .engine import Simulation, eta_he


def sitrep(sim: Simulation) -> dict:
    st = sim.state
    incs = st["incidents"]
    top = incs[:3]
    m = st["metrics"]["cop"]
    preds = sorted([(i, p) for i in incs for p in i["predictions"] if p["prob"] >= 0.4], key=lambda x: x[1]["eta_min"])[:4]
    recs = []
    for i in top:
        for o in i["options"][:1]:
            recs.append(f"{i['title']}: {o['title']} (סיכון צפוי {i['risk']['score']}→{o['risk_after']}; מחיר: {o['service_impact']})")
    unassigned = [t for t in st["tasks"] if t["status"] == "open" and t["priority"] == "critical" and not t["owner"]]
    if unassigned:
        recs.append(f"להקצות גורם מטפל ל-{len(unassigned)} משימות קריטיות פתוחות")
    if st["conflicts"]:
        recs.append("תגבור משאבים: " + "; ".join(c["text"] for c in st["conflicts"][:2]))
    return {
        "title": f"דוח מצב (SITREP) – {sim.graph.raw['name']} – {st['sim']['clock']}",
        "simulation": True,
        "bottom_line": f"{st['headline']['title']} – רמת סיכון {st['headline']['level_he']}. {st['headline']['next_step']}",
        "incidents": [{"id": i["id"], "title": i["title"], "score": i["risk"]["score"], "level": i["risk"]["level_he"],
                       "what": i["narrative"]["what"], "why": i["narrative"]["why"], "now": i["narrative"]["now"]} for i in top],
        "next_hour": [f"{p['asset_name']} – {eta_he(p['eta_min'])} (סבירות {int(p['prob'] * 100)}%)" for _, p in preds],
        "decisions": [f"{d['clock']} – {d['option_title']} (נימוק: {d['rationale']})" for d in st["decisions"]],
        "recommendations": recs,
        "stats": {"events": m["events"], "incidents": m["incidents"], "blocked_or_quarantined": len([e for e in st["events"] if e["status"] != "accepted"]),
                  "unassigned_critical": m["unassigned_critical"]},
    }


def aar(sim: Simulation) -> dict:
    st = sim.state
    m = st["metrics"]
    tl = [x for x in st["timeline"] if x["kind"] in ("merge", "milestone", "decision", "prevented", "guard", "redteam")
          or (x["kind"] == "event" and x.get("severity", 0) >= 4)]
    lessons = []
    if m["cop"]["unified_detection_min"] is not None:
        lessons.append(f"הקורלציה איחדה את התקלות לאירוע אחד {m['cop']['unified_detection_min']} דק' אחרי הסימן הראשון – בלי תיוג ידני.")
    if sim.decisions:
        lessons.append(f"ההחלטה הראשונה התקבלה {m['cop']['first_decision_min']} דק' אחרי שהאירוע הפך קריטי (בסיס השוואה במבנה מבוזר: {m['silo']['first_decision_min']} דק').")
    else:
        lessons.append("לא התקבלה החלטה במהלך האירוע – יש לבחון את סף ההסלמה.")
    prevented = [x for x in st["timeline"] if x["kind"] == "prevented"]
    if prevented:
        lessons.append(f"{len(prevented)} פגיעות מדורגות נמנעו בזכות החלטות מוקדמות.")
    if m["cop"]["contradictions"]:
        lessons.append(f"{m['cop']['contradictions']} דיווחים סתרו טלמטריה אמינה וסוננו לפני שהשפיעו על התמונה.")
    lessons.append("מומלץ: הפרדה קבועה בין רשת המחשוב המשרדית לרשתות התפעול (רמזורים, מים, מוקד).")
    return {
        "title": f"תחקיר אחרי אירוע (AAR) – {sim.scenario['name']}", "simulation": True,
        "period": f"{sim.clock(0)}–{st['sim']['clock']}",
        "timeline": [{"clock": x["clock"], "kind": x["kind"], "text": x["text"]} for x in tl],
        "decisions": [{"clock": d["clock"], "id": d["id"], "option": d["option_title"], "rationale": d["rationale"], "actor": d["actor"],
                       "risk": f"{d['risk_before']}→{d['risk_after']}", "saved": d["services_saved"]} for d in st["decisions"]],
        "metrics": m, "lessons": lessons,
        "audit": sim.audit.verify(),
    }
