"""The ML layer as one stateful object.

    engine = Engine.from_scenario("data/scenarios/scenario-1020.json")
    state = engine.add_event(event)        # call for every incoming event
    engine.what_if([{"type": "backup", "service_id": "svc-water-pump-d"}])

`state` is plain JSON-ready data: the backend can return it as is, and the LLM and the
dashboard read the same object. Everything is recomputed on every event, so scores and
the forecast always reflect all the reports received so far.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from . import cascade, config as cfg, scoring
from .grouping import ServiceGraph, build_incidents, pair_link, parse_time
from .link_model import LinkModel
from .semantic import DomainLexicon
from .triage.model import TriageModel

EDGE_PARAMS_FILE = Path(__file__).with_name("edge_params.json")


class Engine:
    def __init__(self, services: List[dict], dependencies: List[dict],
                 city_population: Optional[int] = None, edge_overrides: Optional[dict] = None,
                 semantic=None, link_model="auto"):
        self.graph = ServiceGraph(services, dependencies)
        self.city_population = city_population
        if edge_overrides is None and EDGE_PARAMS_FILE.exists():
            edge_overrides = json.loads(EDGE_PARAMS_FILE.read_text(encoding="utf-8"))
        self.edge_overrides = edge_overrides or {}
        self.semantic = semantic or DomainLexicon()
        # "auto": the trained model if link_model.json exists and it is enabled, else the rules.
        # Pass None to force the rules, or a LinkModel to use a specific one.
        if link_model == "auto":
            link_model = LinkModel.load() if cfg.USE_TRAINED_LINK_MODEL else None
        self.link_model = link_model
        # danger learned from real 911 calls for fire / collapse / gas / rescue / traffic reports
        self.triage = TriageModel.load() if cfg.USE_TRIAGE_MODEL else None
        self.events: Dict[str, dict] = {}       # insertion order = arrival order
        self._links: Dict[tuple, dict] = {}
        self.actions: List[dict] = []           # commander actions that are already in effect

    @classmethod
    def from_scenario(cls, scenario, **kwargs) -> "Engine":
        """Build from a scenario file or dict. Does not load the scenario's events."""
        if not isinstance(scenario, dict):
            scenario = json.loads(Path(scenario).read_text(encoding="utf-8"))
        return cls(scenario["services"], scenario["dependencies"],
                   city_population=scenario.get("city", {}).get("population"), **kwargs)

    # --- input ---------------------------------------------------------------------

    def add_event(self, event: dict, now=None) -> dict:
        """Add a new event, or replace an existing one with the same id (e.g. a status change)."""
        event_id = event["id"]
        if event_id in self.events:
            self._links = {k: v for k, v in self._links.items() if event_id not in k}
            self.events[event_id] = event
        else:
            self.events[event_id] = event
        for other_id, other in self.events.items():
            if other_id != event_id:
                self._links[tuple(sorted((event_id, other_id)))] = pair_link(
                    other, event, self.graph, self.semantic, self.link_model)
        return self.state(now)

    def set_actions(self, actions: List[dict]) -> None:
        """Actions that are already carried out (e.g. the generator is in place).

        Same format as `what_if`. They change the live state: a protected service is no longer
        degraded and no longer passes damage on. Only whole-hour protection is supported here.
        """
        self.actions = [a for a in actions if a.get("type") in ("backup", "restore")]

    def _forced(self) -> Dict[str, Optional[float]]:
        return {a["service_id"]: None for a in self.actions}

    def _exposure(self, event: dict) -> dict:
        """What the event can take down: the services it hits and everything that depends on them."""
        hit = [s for s in event.get("affected_services", []) if s in self.graph.services]
        below = self.graph.downstream(hit)
        levels = [self.graph.services[s].get("criticality") or 0 for s in hit + below]
        return {"service_ids": hit + below, "criticality": max(levels or [0]),
                "dependent_names": [self.graph.name(s) for s in below]}

    # --- output --------------------------------------------------------------------

    def _now(self, now) -> datetime:
        if now is not None:
            return parse_time(now)
        return max(parse_time(e["timestamp"]) for e in self.events.values())

    def _direct_damage(self, now: datetime) -> Dict[str, dict]:
        """Damage that active events report directly, per service."""
        direct: Dict[str, dict] = {}
        for event in self.events.values():
            if not scoring.is_active(event):
                continue
            level = scoring.severity(event) / 5
            at = (parse_time(event["timestamp"]) - now).total_seconds() / 60
            for service_id in event.get("affected_services", []):
                if service_id not in self.graph.services:
                    continue
                current = direct.get(service_id)
                if current is None or level > current["level"]:
                    direct[service_id] = {"level": level, "at": at, "event_ids": [event["id"]]}
                elif level == current["level"]:
                    current["event_ids"].append(event["id"])
                    current["at"] = min(current["at"], at)
        return direct

    def state(self, now=None) -> dict:
        if not self.events:
            return {"generated_at": None, "priority": [], "events": [], "incidents": [],
                    "services": [], "forecast": [], "models": self.models()}
        now_dt = self._now(now)
        events = list(self.events.values())
        links = list(self._links.values())
        groups = build_incidents(events, links)
        incident_of = {eid: "INC-" + group[0] for group in groups for eid in group}

        # confidence first: the forecast and the score both use it
        conf: Dict[str, dict] = {}
        for event in events:
            linked = []
            for link in links:
                if link["linked"] and event["id"] in (link["a"], link["b"]):
                    other = link["b"] if link["a"] == event["id"] else link["a"]
                    linked.append((self.events[other], link))
            conf[event["id"]] = scoring.confidence(event, linked)

        direct = self._direct_damage(now_dt)
        forced = self._forced()
        forecast = cascade.forecast(self.graph, direct, {k: v["value"] for k, v in conf.items()},
                                    self.edge_overrides, forced_ok=forced)

        # copies of one report (duplicate links) count once: ten identical posts are one report
        copy_of = {e["id"]: e["id"] for e in events}

        def root(eid):
            while copy_of[eid] != eid:
                copy_of[eid] = copy_of[copy_of[eid]]
                eid = copy_of[eid]
            return eid

        for link in links:
            if link["linked"] and link["kind"] == "duplicate":
                copy_of[root(link["a"])] = root(link["b"])
        copies: Dict[str, List[str]] = {}
        for event in events:
            copies.setdefault(root(event["id"]), []).append(event["id"])
        for members in copies.values():
            weak = [m for m in members
                    if float(self.events[m].get("source_reliability", 0.5)) <= cfg.FLOOD_MAX_RELIABILITY]
            if len(members) >= cfg.FLOOD_MIN_COPIES and len(weak) >= cfg.FLOOD_MIN_COPIES:
                for m in members:
                    conf[m]["flags"].append("suspected_flooding")

        growth: Dict[str, float] = {}
        for group in groups:
            recent = len({
                root(eid) for eid in group
                if scoring.is_active(self.events[eid]) and
                (now_dt - parse_time(self.events[eid]["timestamp"])).total_seconds() / 60
                <= cfg.GROWTH_WINDOW_MIN})
            for eid in group:
                growth[eid] = scoring.incident_growth(recent)

        out_events = []
        for event in events:
            eid = event["id"]
            related = sorted(
                (l["b"] if l["a"] == eid else l["a"]) for l in links
                if l["linked"] and eid in (l["a"], l["b"]))
            duplicates = sorted(
                (l["b"] if l["a"] == eid else l["a"]) for l in links
                if l["linked"] and l["kind"] == "duplicate" and eid in (l["a"], l["b"]))
            out_events.append({
                "id": eid,
                "title": event.get("title"),
                "incident_id": incident_of[eid],
                "related_event_ids": related,
                "duplicate_of": duplicates,
                "confidence": conf[eid],
                "risk": scoring.risk(event, self.graph.services, self.city_population, conf[eid],
                                     growth[eid], scoring.cascade_pressure(eid, forecast),
                                     self._exposure(event),
                                     self.triage.assess(event) if self.triage else None),
            })
        by_id = {e["id"]: e for e in out_events}
        priority = sorted(by_id, key=lambda i: -by_id[i]["risk"]["score"])

        shown = ("a", "b", "score", "kind", "reasons", "scorer", "threshold", "logit", "why", "evidence")
        incidents = []
        for group in groups:
            members = sorted(group, key=lambda i: -by_id[i]["risk"]["score"])
            inside = set(group)
            group_links = [l for l in links if l["linked"] and l["a"] in inside and l["b"] in inside]
            # the nearest reports the model kept out of this incident, and why: what it decided not to connect
            across = sorted((l for l in links if (l["a"] in inside) != (l["b"] in inside)),
                            key=lambda l: (-l["score"], -(l["logit"] if l["logit"] is not None else -1e9)))
            kept_apart, others = [], set()
            for l in across:
                mine, other = (l["a"], l["b"]) if l["a"] in inside else (l["b"], l["a"])
                if other in others:            # one row per outside report: its closest pair with this incident
                    continue
                others.add(other)
                kept_apart.append(dict({k: l[k] for k in shown if k not in ("a", "b", "kind", "reasons")},
                                       event_id=mine, other_event_id=other, other_incident_id=incident_of[other]))
                if len(kept_apart) >= cfg.KEPT_APART_SHOWN:
                    break
            reasons = sorted({r["text"] for l in group_links for r in l["reasons"] if r["type"] != "time"})
            incidents.append({
                "id": "INC-" + group[0],
                "event_ids": group,
                "lead_event_id": members[0],
                "label": by_id[members[0]]["title"],
                "score": by_id[members[0]]["risk"]["score"],
                "standalone": len(group) == 1,
                "explanation": "; ".join(reasons) if reasons else "אירוע בודד, לא נמצא קשר לאירועים אחרים",
                # every link with the model's own reasoning (why: each feature's weight x value, logit, threshold)
                "links": [{k: l[k] for k in shown} for l in group_links],
                "kept_apart": kept_apart,
            })
        incidents.sort(key=lambda i: -i["score"])

        result = cascade.simulate(self.graph, direct, self.edge_overrides, forced_ok=forced)
        services = []
        for service_id, service in self.graph.services.items():
            protected = service_id in forced
            reported = direct.get(service_id)
            predicted = result.get(service_id)
            level_now = reported["level"] if reported and not protected else 0.0
            services.append({
                "id": service_id,
                "name": service.get("name"),
                "degradation_now": round(level_now, 2),
                "degradation_expected": round(predicted["level"], 2) if predicted else 0.0,
                "status": ("down" if level_now >= 0.8 else "degraded" if level_now > 0
                           else "at_risk" if predicted else "ok"),
                "protected": protected,
                "event_ids": reported["event_ids"] if reported else [],
            })

        return {
            "generated_at": now_dt.isoformat(),
            "priority": priority,
            "events": out_events,
            "incidents": incidents,
            "services": services,
            "forecast": forecast,
            "models": self.models(),
        }

    def models(self) -> dict:
        """What decides what, read from the model files: the link model and the danger model, with their tests."""
        return {
            "link": self.link_model.info() if self.link_model is not None
            else {"model": "rules", "threshold": cfg.LINK_THRESHOLD},
            "danger": self.triage.info() if self.triage is not None else None,
        }

    # --- alternatives ----------------------------------------------------------------

    def what_if(self, actions: List[dict], now=None) -> dict:
        """Re-run the next hour with commander actions applied, and compare with doing nothing
        beyond the actions that are already in effect.

        actions: [{"type": "backup",  "service_id": ..., "minutes": 120}]  keep a service running
                 [{"type": "restore", "service_id": ...}]                  service fixed
        "minutes" is optional; without it the protection lasts the whole hour.
        """
        now_dt = self._now(now)
        direct = self._direct_damage(now_dt)
        confidence = {e["id"]: scoring.confidence(e, [])["value"] for e in self.events.values()}
        in_effect = self._forced()
        forced = dict(in_effect)
        forced.update({a["service_id"]: a.get("minutes") for a in actions
                       if a.get("type") in ("backup", "restore")})
        before = cascade.simulate(self.graph, direct, self.edge_overrides, forced_ok=in_effect)
        after = cascade.simulate(self.graph, direct, self.edge_overrides, forced_ok=forced)
        harm_before = cascade.harm_index(self.graph, before)
        harm_after = cascade.harm_index(self.graph, after)
        forecast_after = cascade.forecast(self.graph, direct, confidence, self.edge_overrides,
                                          forced_ok=forced)
        protected = sorted(s for s in before if before[s]["level"] - after.get(s, {"level": 0})["level"]
                           >= cfg.MIN_NEW_DAMAGE)
        return {
            "actions": actions,
            "harm_before": harm_before,
            "harm_after": harm_after,
            "harm_avoided_pct": round(100 * (harm_before - harm_after) / harm_before) if harm_before else 0,
            "services_protected": protected,
            "forecast_after": forecast_after,
        }
