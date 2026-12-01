"""Scenario engine + world state. Single source of truth for the COP.

Time is simulated seconds since scenario start (`t`). Scenario events carry `t` in minutes.
The engine never reads the hidden `truth` label for any decision-making logic; it is used
only to *measure* success metrics (time to unified detection), exactly like an exercise
controller would.
"""
from __future__ import annotations

import copy
import json
import random
from pathlib import Path

from .audit import AuditLog
from .correlation import CorrelationEngine
from .graph import AFFECTED, CityGraph, best_per_asset, predict_cascade
from .guard import Guard
from .risk import compute_risk, level_of

DATA = Path(__file__).resolve().parent.parent / "data"
def eta_he(m: float) -> str:
    return "בכל רגע" if m <= 1 else f"בעוד {int(round(m))} דק'"


SILO_STAFF_DELAY_S = 600  # a silo staffs its own tasks ~10 min after it notices them
PRIORITY_ORDER = {"critical": 0, "high": 1, "normal": 2}
PUBLIC_EVENT_FIELDS = ("id", "t", "clock", "source", "source_name", "asset", "asset_name", "sector", "location", "severity",
                       "confidence", "raw_text", "raw_text_safe", "indicators", "tags", "trust", "flags", "status", "incident_id",
                       "origin", "kind", "link_reasons", "media")


class Simulation:
    def __init__(self, scenario_path: Path | None = None, city_path: Path | None = None, audit: AuditLog | None = None):
        self.city_path = city_path or DATA / "city.json"
        self.scenario_path = scenario_path or DATA / "scenarios" / "ransomware_heatwave.json"
        self.audit = audit or AuditLog()
        self.reset(actor="system")

    # ------------------------------------------------------------------ lifecycle
    def load_scenario(self, scenario: dict):
        self.scenario = scenario
        self.reset(actor="system", keep_scenario=True)

    def reset(self, actor: str = "system", keep_scenario: bool = False):
        self.graph = CityGraph.load(self.city_path)
        if not keep_scenario:
            self.scenario = json.loads(Path(self.scenario_path).read_text(encoding="utf-8"))
        sc = self.scenario
        self.rng = random.Random(sc.get("seed", 0))
        self.t = 0.0
        self.running = False
        self.speed = sc.get("default_speed", 20)
        self.duration_s = sc.get("duration_min", 60) * 60
        self.statuses = {a: "ok" for a in self.graph.assets}
        self.fail_times: dict[str, float] = {}
        self.cut_edges: set[str] = set()
        self.events: list[dict] = []
        self.by_id: dict[str, dict] = {}
        self.telemetry: dict[str, dict] = {}
        self.corr = CorrelationEngine(self.graph)
        self.guard = Guard(sc["sources"])
        self.sources = {s["id"]: s for s in sc["sources"]}
        self.teams = {t["id"]: dict(t) for t in sc["teams"]}
        self.tasks: list[dict] = []
        self._task_keys: set = set()
        self.decisions: list[dict] = []
        self.reservations: list[dict] = []
        self.timeline: list[dict] = []
        self.alerts: list[dict] = []
        self._alert_keys: set = set()
        self._last_levels: dict[str, str] = {}
        self.snapshots: dict[int, dict] = {}
        self.script = sorted([dict(e, _i=i) for i, e in enumerate(sc["events"])], key=lambda e: e["t"])
        self._script_idx = 0
        self._prevented: set = set()
        self._guard_keys: set = set()
        self._ev_seq = 0
        self.m = {"first_symptom_t": None, "unified_t": None, "first_critical_t": None, "first_decision_t": None,
                  "contradictions": 0, "blocked": 0}
        self.state: dict = {}
        self.compute()
        self._snapshot()
        self.audit.append(actor, "scenario.reset", {"scenario": sc["id"]}, self.clock())

    # ------------------------------------------------------------------ time
    def clock(self, t: float | None = None) -> str:
        t = self.t if t is None else t
        h, m = map(int, self.scenario.get("start_clock", "10:00").split(":"))
        total = h * 60 + m + int(t // 60)
        return f"{total // 60 % 24:02d}:{total % 60:02d}"

    def advance(self, dt_s: float) -> bool:
        """Advance simulated time. Returns True if anything happened."""
        if self.t >= self.duration_s:
            self.running = False
            return False
        prev_min = int(self.t // 60)
        self.t = min(self.t + dt_s, self.duration_s)
        changed = False
        while self._script_idx < len(self.script) and self.script[self._script_idx]["t"] * 60 <= self.t:
            ev = self.script[self._script_idx]
            self._script_idx += 1
            self._fire_scripted(ev)
            changed = True
        self.compute()
        for minute in range(prev_min + 1, int(self.t // 60) + 1):
            self._snapshot(minute)
        if self.t >= self.duration_s:
            self.running = False
        return changed

    def _edge_active(self, edge: str) -> bool:
        """Would a failure actually travel along this edge given the current world state?"""
        parent = edge.split(">")[0]
        kind = next((e.kind for e in self.graph.edges if e.key == edge), "control")
        st = self.statuses.get(parent, "ok")
        return st == "compromised" if kind == "network" else st in AFFECTED

    def _fire_scripted(self, ev: dict):
        edge = ev.get("causal_edge")
        if edge:
            parent = edge.split(">")[0]
            name = self.graph.assets[ev["asset"]]["name"]
            if edge in self.cut_edges:
                dec = next((d for d in self.decisions if edge in d["effects"].get("cut_edges", [])), None)
                why = f"הודות להחלטה: {dec['option_title'] if dec else 'ניתוק'}"
            elif not self._edge_active(edge):
                why = f"השרשרת נעצרה – {self.graph.assets[parent]['name']} לא נפגע/נוטרל"
            else:
                why = None
            if why:
                if ev["asset"] not in self._prevented:
                    self._prevented.add(ev["asset"])
                    self._timeline("prevented", f"נמנעה פגיעה ב{name} – {why}", severity=1, asset=ev["asset"])
                    self.audit.append("system", "cascade.prevented", {"asset": ev["asset"], "edge": edge}, self.clock())
                return
        payload = {k: v for k, v in ev.items() if k not in ("t", "_i", "causal_edge")}
        self.ingest(payload, origin="scenario", t=ev["t"] * 60)

    # ------------------------------------------------------------------ ingestion
    def _normalize(self, raw: dict, origin: str, t: float) -> dict:
        self._ev_seq += 1
        src = self.sources.get(raw.get("source"), {"id": raw.get("source"), "name": raw.get("source", "?"), "kind": "unknown"})
        asset = raw.get("asset") if raw.get("asset") in self.graph.assets else None
        a = self.graph.assets.get(asset) if asset else None
        loc = dict(raw.get("location") or {})
        if a:
            loc = {"x": a["x"], "y": a["y"], "label": a["name"], "district": a["district"]}
        elif not loc:
            loc = {"x": 500, "y": 320, "label": "לא ידוע"}
        if not a:
            loc["citywide"] = True
        sector = a["sector"] if a else ("weather" if src.get("kind") == "weather" else "cyber" if src.get("kind") == "cyber" else src.get("kind", "other"))
        ev = {
            "id": f"EV-{self._ev_seq:04d}", "t": t, "clock": self.clock(t), "origin": origin,
            "source": src["id"], "source_name": src["name"], "silo": src.get("silo", "field"),
            "asset": asset, "asset_name": a["name"] if a else None, "sector": sector, "location": loc,
            "severity": int(raw.get("severity", 2)), "confidence": float(raw.get("confidence", 0.7)),
            "raw_text": str(raw.get("raw_text", ""))[:1000], "indicators": raw.get("indicators") or {},
            "tags": raw.get("tags") or [], "kind": raw.get("kind", "report"), "effect": raw.get("effect") or {},
            "claims": raw.get("claims") or {}, "media": raw.get("media"), "truth": raw.get("truth"),
            "incident_id": None,
        }
        return ev

    def ingest(self, raw: dict, origin: str = "manual", t: float | None = None, actor: str = "system") -> dict:
        t = self.t if t is None else t
        ev = self._normalize(raw, origin, t)
        decision = self.guard.inspect(ev, self.telemetry, t)
        self.events.append(ev)
        self.by_id[ev["id"]] = ev

        if ev["status"] != "accepted":
            self._on_rejected(ev, actor)
            return ev

        if ev["kind"] == "telemetry":
            for asset, st in ev["effect"].items():
                self.telemetry[asset] = {"status": st, "t": t, "source_name": ev["source_name"]}
            self._timeline("telemetry", f"{ev['source_name']}: {ev['raw_text']}", severity=1, event=ev["id"], asset=ev["asset"])
            return ev

        for asset, st in ev["effect"].items():
            if st in AFFECTED and self.statuses.get(asset) not in AFFECTED:
                self.fail_times[asset] = t / 60
            self.statuses[asset] = st
        if self.m["first_symptom_t"] is None and ev.get("truth") == "ransomware":
            self.m["first_symptom_t"] = t

        res = self.corr.add(ev, self.by_id)
        self._timeline("event", ev["raw_text"], severity=ev["severity"], event=ev["id"], asset=ev["asset"],
                       incident=ev["incident_id"], source=ev["source_name"])
        if res["action"] == "merge":
            inc = res["into"]
            self._timeline("merge", f"המערכת איחדה {len(res['merged']) + 1} אירועים נפרדים לאירוע אחד ({inc}) – נמצא מקור משותף",
                           severity=4, incident=inc, reasons=res["reasons"])
            self._alert(f"merge-{inc}-{ev['id']}", "critical", "אותר קשר בין אירועים",
                        f"אירועים שנראו נפרדים הם כנראה אירוע אחד: {res['reasons'][0] if res['reasons'] else ''}", inc)
            self.audit.append("correlation", "incident.merge", {"into": inc, "merged": res["merged"], "reasons": res["reasons"]}, self.clock())
        self._spawn_tasks(ev)
        self._check_unified()
        return ev

    def _on_rejected(self, ev: dict, actor: str):
        labels = ", ".join(f["label"] for f in ev["flags"])
        kind = {"blocked": "נחסם", "quarantined": "הועבר להסגר", "throttled": "מוגבל"}[ev["status"]]
        if any(f["code"] == "contradiction" for f in ev["flags"]):
            self.m["contradictions"] += 1
        if ev["status"] == "blocked":
            self.m["blocked"] += 1
        # Repeated rejections from the same source (e.g. a flood) are collapsed in the timeline
        key = (ev["source"], ev["status"], tuple(sorted(f["code"] for f in ev["flags"])), int(ev["t"] // 180))
        if key in self._guard_keys:
            self.audit.append("guard", f"event.{ev['status']}", {"event": ev["id"], "source": ev["source"], "collapsed": True}, self.clock())
            return
        self._guard_keys.add(key)
        self._timeline("guard", f"דיווח {kind}: {labels} – {ev['source_name']}", severity=3, event=ev["id"], asset=ev["asset"])
        self._alert(f"guard-{ev['id']}" if ev["status"] != "throttled" else f"flood-{ev['source']}", "warning",
                    f"שומר הקליטה: דיווח {kind}", f"{labels}. {ev['flags'][0]['detail'] if ev['flags'] else ''}", None)
        self.audit.append("guard", f"event.{ev['status']}", {"event": ev["id"], "source": ev["source"], "flags": [f["code"] for f in ev["flags"]],
                                                           "raw_text": ev["raw_text"]}, self.clock())
        if ev["status"] == "quarantined" and ev["asset"]:
            self._add_task(f"verify-{ev['id']}", f"אימות דיווח לא ודאי על {ev['asset_name']} מול גורם רשמי", "high", "OPS", None, ev)

    # ------------------------------------------------------------------ tasks & resources
    def _add_task(self, key, title, priority, team, incident_id, ev):
        if key in self._task_keys:
            return
        self._task_keys.add(key)
        self.tasks.append({"id": f"T-{len(self.tasks) + 1:03d}", "title": title, "priority": priority, "team": team,
                           "team_name": self.teams[team]["name"], "incident_id": incident_id, "owner": None,
                           "status": "open", "created_t": self.t if ev is None else ev["t"],
                           "created_clock": self.clock(ev["t"] if ev else self.t), "source_silo": ev["silo"] if ev else None})

    def _spawn_tasks(self, ev: dict):
        for i, tpl in enumerate(self.scenario.get("task_templates", [])):
            trig = tpl["trigger"]
            if trig.get("asset") and trig["asset"] != ev.get("asset"):
                continue
            if trig.get("tag") and trig["tag"] not in ev.get("tags", []):
                continue
            self._add_task(f"tpl-{i}", tpl["title"], tpl["priority"], tpl["team"], ev["incident_id"], ev)

    def team_usage(self) -> dict[str, int]:
        used = {k: 0 for k in self.teams}
        for t in self.tasks:
            if t["owner"] and t["status"] == "open":
                used[t["owner"]] += 1
        for r in self.reservations:
            for team, n in r["resources"].items():
                used[team] = used.get(team, 0) + n
        return used

    def assign(self, task_id: str, team: str, actor: str) -> dict:
        task = next((t for t in self.tasks if t["id"] == task_id), None)
        if not task or team not in self.teams:
            raise ValueError("משימה או צוות לא קיימים")
        used = self.team_usage()
        warn = None
        if used[team] >= self.teams[team]["capacity"]:
            warn = f"{self.teams[team]['name']} בתפוסה מלאה ({used[team]}/{self.teams[team]['capacity']}) – ההקצאה נרשמה כחריגה"
        task["owner"] = team
        task["assigned_clock"] = self.clock()
        self.audit.append(actor, "task.assign", {"task": task_id, "team": team, "warning": warn}, self.clock())
        self._timeline("task", f"משימה הוקצתה: {task['title']} ← {self.teams[team]['name']}", severity=1, incident=task["incident_id"])
        self.compute()
        return {"task": task, "warning": warn}

    def auto_assign(self, actor: str) -> dict:
        """Greedy optimizer: critical first, then by incident risk; respects capacity."""
        risk = {i["id"]: i["risk"]["score"] for i in self.state.get("incidents", [])}
        open_tasks = sorted([t for t in self.tasks if not t["owner"] and t["status"] == "open"],
                            key=lambda t: (PRIORITY_ORDER[t["priority"]], -risk.get(t["incident_id"], 0)))
        used = self.team_usage()
        done, skipped = [], []
        for t in open_tasks:
            if used[t["team"]] < self.teams[t["team"]]["capacity"]:
                t["owner"] = t["team"]
                t["assigned_clock"] = self.clock()
                used[t["team"]] += 1
                done.append(t["id"])
            else:
                skipped.append(t["id"])
        self.audit.append(actor, "task.auto_assign", {"assigned": done, "no_capacity": skipped}, self.clock())
        if done:
            self._timeline("task", f"הקצאה מומלצת אושרה: {len(done)} משימות הוקצו" + (f", {len(skipped)} ממתינות לתגבור" if skipped else ""), severity=1)
        self.compute()
        return {"assigned": done, "no_capacity": skipped}

    def complete_task(self, task_id: str, actor: str):
        task = next((t for t in self.tasks if t["id"] == task_id), None)
        if not task:
            raise ValueError("משימה לא קיימת")
        task["status"] = "done"
        self.audit.append(actor, "task.done", {"task": task_id}, self.clock())
        self.compute()

    def conflicts(self) -> list[dict]:
        used = self.team_usage()
        demand: dict[str, list] = {}
        for t in self.tasks:
            if t["status"] == "open" and not t["owner"] and t["priority"] in ("critical", "high"):
                demand.setdefault(t["team"], []).append(t)
        out = []
        for team, ts in demand.items():
            free = self.teams[team]["capacity"] - used[team]
            if len(ts) > free:
                out.append({"team": team, "team_name": self.teams[team]["name"], "demand": len(ts), "free": max(free, 0),
                            "capacity": self.teams[team]["capacity"],
                            "text": f"{self.teams[team]['name']}: נדרש ל-{len(ts)} משימות דחופות, פנויים {max(free, 0)} מתוך {self.teams[team]['capacity']}",
                            "suggestion": "לתגבר מרשות שכנה / ספק חיצוני, או לדחות משימות בעדיפות נמוכה"})
        return out

    # ------------------------------------------------------------------ decisions
    def _incident(self, inc_id: str):
        return self.corr.incidents.get(inc_id)

    def _assess(self, inc_assets: set[str], members: list[dict], statuses: dict, cut: set[str]):
        preds = predict_cascade(self.graph, statuses, self.fail_times, self.t / 60, cut)
        preds = best_per_asset([p for p in preds if p["root"] in inc_assets])
        risk = compute_risk(self.graph, members, statuses, preds, self.t / 60)
        return preds, risk

    def options_for(self, inc_id: str) -> list[dict]:
        inc = self._incident(inc_id)
        if not inc:
            return []
        assets = {self.by_id[e]["asset"] for e in inc.event_ids if self.by_id[e].get("asset")}
        affected = {a for a in assets if self.statuses.get(a) in AFFECTED}
        decided = {d["option_id"] for d in self.decisions}
        return [o for o in self.scenario.get("decision_options", []) if set(o["applies_to"]) & affected and o["id"] not in decided]

    def simulate(self, inc_id: str, option_id: str) -> dict:
        inc = self._incident(inc_id)
        opt = next((o for o in self.scenario.get("decision_options", []) if o["id"] == option_id), None)
        if not inc or not opt:
            raise ValueError("אירוע או חלופה לא קיימים")
        members = [self.by_id[e] for e in inc.event_ids]
        assets = {m["asset"] for m in members if m.get("asset")}
        b_preds, b_risk = self._assess(assets, members, self.statuses, self.cut_edges)
        st2 = dict(self.statuses)
        st2.update(opt["effects"].get("set_status", {}))
        cut2 = self.cut_edges | set(opt["effects"].get("cut_edges", []))
        a_preds, a_risk = self._assess(assets, members, st2, cut2)
        after_ids = {p["asset"] for p in a_preds}
        saved = [p for p in b_preds if p["asset"] not in after_ids]
        used = self.team_usage()
        shortages = [f"{self.teams[t]['name']}: נדרשים {n}, פנויים {self.teams[t]['capacity'] - used[t]}"
                     for t, n in opt["cost"]["resources"].items() if self.teams[t]["capacity"] - used[t] < n]
        avg_trust = sum(m.get("trust", 0.8) for m in members) / max(len(members), 1)
        confidence = round(opt["confidence"] * avg_trust, 2)
        delta = a_risk["score"] - b_risk["score"]
        pop_saved = sum(self.graph.assets[p["asset"]]["population"] for p in saved)
        explanation = (f"אם נבחר ב'{opt['title']}', ציון הסיכון צפוי לרדת מ-{b_risk['score']} ל-{a_risk['score']}. "
                       + (f"נחסכת פגיעה ב: {', '.join(p['asset_name'] for p in saved)}. " if saved else "החלופה לא מונעת פגיעה בשירותים נוספים, אך מקטינה את ההשפעה על תושבים. ")
                       + f"המחיר: {opt['cost']['service_impact']}.")
        return {
            "incident_id": inc_id, "option_id": option_id, "option_title": opt["title"], "summary": opt["summary"],
            "before": {"risk": b_risk, "predictions": b_preds}, "after": {"risk": a_risk, "predictions": a_preds},
            "risk_delta": delta, "services_saved": saved, "population_protected": pop_saved,
            "cost": {**opt["cost"], "resources_named": {self.teams[t]["name"]: n for t, n in opt["cost"]["resources"].items()},
                     "shortages": shortages},
            "confidence": confidence, "explanation": explanation, "effects": opt["effects"],
        }

    def decide(self, inc_id: str, option_id: str, rationale: str, actor: str) -> dict:
        sim = self.simulate(inc_id, option_id)
        eff = sim["effects"]
        self.cut_edges |= set(eff.get("cut_edges", []))
        for a, st in eff.get("set_status", {}).items():
            self.statuses[a] = st
        opt = next(o for o in self.scenario["decision_options"] if o["id"] == option_id)
        # Tasks this decision already staffs are covered by its people; only the rest is reserved.
        remaining = dict(opt["cost"]["resources"])
        covered = []
        for t in sorted(self.tasks, key=lambda t: PRIORITY_ORDER[t["priority"]]):
            if t["status"] == "open" and not t["owner"] and t["incident_id"] == inc_id and remaining.get(t["team"], 0) > 0:
                t["owner"] = t["team"]
                t["assigned_clock"] = self.clock()
                t["covered_by"] = f"D-{len(self.decisions) + 1:02d}"
                remaining[t["team"]] -= 1
                covered.append(t["id"])
        self.reservations.append({"decision": option_id, "resources": {k: v for k, v in remaining.items() if v > 0}})
        d = {"id": f"D-{len(self.decisions) + 1:02d}", "incident_id": inc_id, "option_id": option_id, "option_title": sim["option_title"],
             "rationale": rationale, "actor": actor, "t": self.t, "clock": self.clock(), "effects": eff,
             "risk_before": sim["before"]["risk"]["score"], "risk_after": sim["after"]["risk"]["score"],
             "services_saved": [p["asset_name"] for p in sim["services_saved"]], "confidence": sim["confidence"],
             "cost": sim["cost"]["service_impact"]}
        self.decisions.append(d)
        if self.m["first_decision_t"] is None:
            self.m["first_decision_t"] = self.t
        self.audit.append(actor, "decision.made", {k: d[k] for k in ("id", "incident_id", "option_id", "rationale", "risk_before", "risk_after", "services_saved")}, self.clock())
        self._timeline("decision", f"החלטה {d['id']}: {d['option_title']} (סיכון {d['risk_before']}→{d['risk_after']}). נימוק: {rationale}", severity=2, incident=inc_id)
        self.compute()
        return d

    # ------------------------------------------------------------------ timeline & alerts
    def _timeline(self, kind: str, text: str, severity: int = 1, **kw):
        self.timeline.append({"t": self.t if kw.get("event") is None else self.by_id[kw["event"]]["t"], "clock": self.clock(),
                              "kind": kind, "text": text, "severity": severity, **{k: v for k, v in kw.items() if v is not None}})

    def _alert(self, key: str, level: str, title: str, text: str, incident: str | None):
        if key in self._alert_keys:
            return
        self._alert_keys.add(key)
        self.alerts.append({"id": key, "t": self.t, "clock": self.clock(), "level": level, "title": title, "text": text, "incident_id": incident})

    def _check_unified(self):
        if self.m["unified_t"] is not None:
            return
        for inc in self.corr.incidents.values():
            evs = [self.by_id[i] for i in inc.event_ids]
            if any(e.get("truth") not in ("ransomware",) for e in evs):
                continue
            sectors = {e["sector"] for e in evs if e.get("asset")}
            if len(sectors) >= 3:
                self.m["unified_t"] = self.t
                self._timeline("milestone", "נוצרה תמונה מאוחדת: תקשורת, מחשוב ותנועה – אירוע אחד", severity=4, incident=inc.id)

    # ------------------------------------------------------------------ derived state
    def _title(self, evs: list[dict], assets: list[str]) -> str:
        tags = set().union(*[set(e.get("tags") or []) for e in evs])
        exts = any((e.get("indicators") or {}).get("ext") for e in evs)
        sectors = []
        for a in assets:
            s = self.graph.sectors[self.graph.assets[a]["sector"]]["name"]
            if s not in sectors:
                sectors.append(s)
        if "ransomware" in tags or exts:
            if len(sectors) >= 3:
                return "מתקפת כופר מתפשטת: " + ", ".join(sectors[:4])
            return "חשד למתקפת כופר ברשת העירייה"
        if "heat" in tags:
            return "גל חום ועומס על רשת החשמל"
        if assets:
            return f"שיבוש ב{self.graph.assets[assets[0]]['name']}"
        return "אירוע כללי"

    def compute(self):
        now_min = self.t / 60
        all_preds = predict_cascade(self.graph, self.statuses, self.fail_times, now_min, self.cut_edges)
        incidents = []
        for inc in self.corr.incidents.values():
            evs = [self.by_id[i] for i in inc.event_ids]
            assets = []
            for e in evs:
                if e.get("asset") and e["asset"] not in assets:
                    assets.append(e["asset"])
            preds = best_per_asset([p for p in all_preds if p["root"] in assets])
            risk = compute_risk(self.graph, evs, self.statuses, preds, now_min)
            opts = []
            for o in self.options_for(inc.id):
                s = self.simulate(inc.id, o["id"])
                value = (-s["risk_delta"] + 6 * len(s["services_saved"])) / (1 + o["cost"]["impact_level"])
                opts.append({"id": o["id"], "title": o["title"], "summary": o["summary"], "risk_after": s["after"]["risk"]["score"],
                             "risk_delta": s["risk_delta"], "saved": [p["asset_name"] for p in s["services_saved"]],
                             "impact_level": o["cost"]["impact_level"], "service_impact": o["cost"]["service_impact"],
                             "confidence": s["confidence"], "value": round(value, 2)})
            opts.sort(key=lambda o: -o["value"])
            if opts:
                opts[0]["recommended"] = True
            inc_tasks = [t for t in self.tasks if t["incident_id"] == inc.id]
            for t in self.tasks:  # tasks created before a merge point at the old incident id
                if t["incident_id"] in inc.merged_from:
                    t["incident_id"] = inc.id
            title = self._title(evs, assets)
            affected = [a for a in assets if self.statuses.get(a) in AFFECTED]
            sectors = sorted({self.graph.assets[a]["sector"] for a in assets})
            unassigned_crit = [t for t in inc_tasks if t["priority"] == "critical" and not t["owner"] and t["status"] == "open"]
            what = f"{title}. נפגעו: {', '.join(self.graph.assets[a]['name'] for a in affected) or 'אין פגיעה פעילה'}."
            if preds:
                p0 = preds[0]
                why = f"{p0['asset_name']} צפוי להיפגע {eta_he(p0['eta_min'])} (סבירות {int(p0['prob'] * 100)}%)."
                if len(preds) > 1:
                    why += f" בסך הכול {len(preds)} שירותים בסיכון בשעה הקרובה."
            else:
                why = "אין צפי להתפשטות לשירותים נוספים בשעה הקרובה."
            if opts:
                now = f"להחליט: {opts[0]['title']}."
            elif unassigned_crit:
                now = f"להקצות גורם מטפל: {unassigned_crit[0]['title']}."
            else:
                now = "לעקוב ולעדכן את הציבור."
            lvl = risk["level"]
            prev = self._last_levels.get(inc.id)
            order = ["low", "medium", "high", "critical"]
            if prev and order.index(lvl) > order.index(prev):
                self._alert(f"lvl-{inc.id}-{lvl}", "critical" if lvl == "critical" else "warning", "התראת הידרדרות",
                            f"{title}: רמת הסיכון עלתה ל{risk['level_he']} ({risk['score']})", inc.id)
            self._last_levels[inc.id] = lvl
            if lvl == "critical" and self.m["first_critical_t"] is None:
                self.m["first_critical_t"] = self.t
            for p in preds:
                if p["eta_min"] <= 10 and p["prob"] >= 0.5:
                    self._alert(f"eta-{p['asset']}-{int(p['at_min'])}", "warning", "פגיעה צפויה בקרוב",
                                f"{p['asset_name']} צפוי להיפגע {eta_he(p['eta_min'])}", inc.id)
            incidents.append({
                "id": inc.id, "title": title, "risk": risk, "assets": assets, "affected": affected, "sectors": sectors,
                "event_ids": inc.event_ids, "event_count": len(evs), "merged_from": inc.merged_from,
                "created_clock": self.clock(inc.created_t), "updated_clock": self.clock(inc.updated_t),
                "predictions": preds, "options": opts, "narrative": {"what": what, "why": why, "now": now},
                "unassigned_critical": len(unassigned_crit), "link_reasons": inc.link_reasons[-6:],
                "sources": sorted({e["source_name"] for e in evs}),
            })
        incidents.sort(key=lambda i: -i["risk"]["score"])

        open_tasks = [t for t in self.tasks if t["status"] == "open"]
        unassigned_crit = [t for t in open_tasks if t["priority"] == "critical" and not t["owner"]]
        # Silo world: no central assignment. A silo staffs only tasks its own organisation can do;
        # anything needing another organisation waits for phone coordination.
        silo_unassigned = [t for t in self.tasks if t["priority"] == "critical" and t["status"] == "open"
                           and (self.teams[t["team"]]["org"] != t.get("source_silo") or self.t - t["created_t"] < SILO_STAFF_DELAY_S)]
        used = self.team_usage()
        fs = self.m["first_symptom_t"]
        cop = {
            "unified_detection_min": round((self.m["unified_t"] - fs) / 60, 1) if self.m["unified_t"] is not None and fs is not None else None,
            "unified_clock": self.clock(self.m["unified_t"]) if self.m["unified_t"] is not None else None,
            "unassigned_critical": len(unassigned_crit),
            "first_decision_min": round((self.m["first_decision_t"] - (self.m["first_critical_t"] or self.m["first_decision_t"])) / 60, 1)
            if self.m["first_decision_t"] is not None else None,
            "waiting_decision_min": round((self.t - self.m["first_critical_t"]) / 60, 1) if self.m["first_critical_t"] is not None and self.m["first_decision_t"] is None else None,
            "contradictions": self.m["contradictions"], "blocked": self.m["blocked"],
            "incidents": len(incidents), "events": len([e for e in self.events if e["status"] == "accepted"]),
        }
        silo = {
            "unified_detection_min": None,
            "elapsed_since_symptom_min": round((self.t - fs) / 60, 1) if fs is not None else None,
            "unassigned_critical": len(silo_unassigned),
            "first_decision_min": self.scenario["baseline"]["silo_first_decision_min"],
            "note": self.scenario["baseline"]["silo_detection_note"],
            "fragments": len({e["silo"] for e in self.events if e["status"] == "accepted"}),
        }
        top = incidents[0] if incidents else None
        headline = {"level": top["risk"]["level"] if top else "low", "level_he": top["risk"]["level_he"] if top else "שגרה",
                    "title": top["title"] if top else "אין אירועים פעילים", "incident_id": top["id"] if top else None,
                    "next_step": top["narrative"]["now"] if top else "אין צורך בפעולה",
                    "countdown": None}
        if top and top["predictions"]:
            p = min([x for x in top["predictions"] if x["prob"] >= 0.5] or top["predictions"], key=lambda x: x["eta_min"])
            headline["countdown"] = {"asset": p["asset"], "asset_name": p["asset_name"], "eta_min": p["eta_min"], "at_min": p["at_min"], "prob": p["prob"]}

        self.state = {
            "sim": {"t": round(self.t, 1), "minute": int(self.t // 60), "clock": self.clock(), "running": self.running, "speed": self.speed,
                    "duration_min": self.duration_s // 60, "scenario": self.scenario["name"], "scenario_id": self.scenario["id"],
                    "ended": self.t >= self.duration_s, "simulation": True, "start_clock": self.scenario.get("start_clock", "10:00")},
            "statuses": dict(self.statuses), "cut_edges": sorted(self.cut_edges),
            "events": [self._public(e) for e in self.events[-250:]],
            "incidents": incidents, "predictions": best_per_asset(all_preds),
            "tasks": sorted(self.tasks, key=lambda t: (t["status"] != "open", PRIORITY_ORDER[t["priority"]], t["owner"] is not None)),
            "teams": [{**t, "used": used[t["id"]]} for t in self.teams.values()],
            "conflicts": self.conflicts(), "decisions": list(self.decisions),
            "timeline": self.timeline[-300:], "alerts": self.alerts[-25:],
            "sources": self.guard.sources_view(), "guard_log": self.guard.log[-60:],
            "metrics": {"cop": cop, "silo": silo}, "headline": headline,
            "silos": self._silos(),
        }
        return self.state

    def _public(self, e: dict) -> dict:
        return {k: e.get(k) for k in PUBLIC_EVENT_FIELDS}

    def _silos(self) -> list[dict]:
        out = []
        for s in self.scenario.get("silos", []):
            evs = [e for e in self.events if e["silo"] == s["id"] and e["status"] in ("accepted", "quarantined")]
            out.append({**s, "events": [{"clock": e["clock"], "text": e["raw_text"], "severity": e["severity"], "asset_name": e["asset_name"]} for e in evs[-12:]]})
        return out

    def _snapshot(self, minute: int | None = None):
        minute = int(self.t // 60) if minute is None else minute
        snap = copy.deepcopy({k: v for k, v in self.state.items() if k not in ("guard_log",)})
        snap["sim"]["historic"] = True
        self.snapshots[minute] = snap

    def state_at(self, minute: int) -> dict | None:
        if minute in self.snapshots:
            return self.snapshots[minute]
        keys = [k for k in self.snapshots if k <= minute]
        return self.snapshots[max(keys)] if keys else None

    # ------------------------------------------------------------------ red team
    def red_team(self, kind: str, actor: str) -> list[dict]:
        tpl = self.scenario.get("red_team", {}).get(kind)
        if not tpl:
            raise ValueError("סוג תקיפה לא מוכר")
        self.audit.append(actor, "redteam.inject", {"kind": kind}, self.clock())
        self._timeline("redteam", {"false_report": "Red Team: הוזרק דיווח כוזב", "deepfake": "Red Team: הוזרקה הודעת Deepfake",
                                   "injection": "Red Team: הוזרק Prompt Injection בטקסט אירוע", "flood": "Red Team: הצפת דיווחים"}[kind], severity=3)
        if kind == "flood":
            out = []
            for i in range(tpl.get("count", 30)):
                raw = {k: v for k, v in tpl.items() if k != "count"}
                raw["raw_text"] = tpl["raw_text"] + f" (#{i + 1})"
                out.append(self.ingest(raw, origin="redteam", t=self.t + i * 0.5, actor=actor))
            self.compute()
            return out
        ev = self.ingest(dict(tpl), origin="redteam", actor=actor)
        self.compute()
        return [ev]
