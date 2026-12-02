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
from typing import Dict, List, Optional, Iterable

from . import cascade, config as cfg, scoring
from .grouping import ReportContext, ServiceGraph, build_incidents, pair_link, parse_time, distance_m
from .link_model import LinkModel
from .pace import measure_pace
from .semantic import DomainLexicon
from .triage.model import TriageModel

EDGE_PARAMS_FILE = Path(__file__).with_name("edge_params.json")


class Engine:
    def __init__(self, services: List[dict], dependencies: List[dict],
                 city_population: Optional[int] = None, edge_overrides: Optional[dict] = None,
                 semantic=None, link_model="auto", areas: Optional[List[dict]] = None):
        self.graph = ServiceGraph(services, dependencies)
        self.city_population = city_population
        # neighbourhoods with their residents (scenario city.areas): who a site supplies
        self.areas: Dict[str, dict] = {a["name"]: a for a in (areas or [])}
        self._if_down: Dict[str, dict] = {}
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
        # the stream of reports: what came in between two reports, how busy a place was (read by real_calls)
        self.context = ReportContext()
        self._links: Dict[tuple, dict] = {}
        self.actions: List[dict] = []           # commander actions that are already in effect

    @classmethod
    def from_scenario(cls, scenario, **kwargs) -> "Engine":
        """Build from a scenario file or dict. Does not load the scenario's events."""
        if not isinstance(scenario, dict):
            scenario = json.loads(Path(scenario).read_text(encoding="utf-8"))
        return cls(scenario["services"], scenario["dependencies"],
                   city_population=scenario.get("city", {}).get("population"),
                   areas=scenario.get("city", {}).get("areas"), **kwargs)

    # --- input ---------------------------------------------------------------------

    def add_event(self, event: dict, now=None) -> dict:
        """Add a new event, or replace an existing one with the same id (e.g. a status change)."""
        self.link(event)
        return self.state(now)

    def link(self, event: dict) -> None:
        """Add or replace one event and score its pairs, without building the whole state (see `state`).
        The inference loop (backend/inference.py) links every fresh report this way, then builds the state once."""
        event_id = event["id"]
        if event_id in self.events:
            self._links = {k: v for k, v in self._links.items() if event_id not in k}
        self.events[event_id] = event
        self.context.add(event)
        for other_id, other in self.events.items():
            if other_id != event_id:
                self._links[tuple(sorted((event_id, other_id)))] = pair_link(
                    other, event, self.graph, self.semantic, self.link_model, self.context)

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

    # --- critical sites ------------------------------------------------------------

    def residents_of(self, service_ids: Iterable[str]):
        """Who these services supply: the residents of the neighbourhoods they serve (each counted once), and
        the neighbourhoods. A service that serves "*" serves the whole city; one with no `serves` counts its
        population_served."""
        names, other = set(), 0
        for sid in service_ids:
            service = self.graph.services.get(sid, {})
            serves = service.get("serves")
            if serves == ["*"]:
                return int(self.city_population or service.get("population_served") or 0), ["כל העיר"]
            if serves is not None:
                names.update(serves)          # [] = supplies nobody directly (a control system: through what it controls)
            else:
                other = max(other, int(service.get("population_served") or 0))
        residents = sum(int(self.areas.get(n, {}).get("population") or 0) for n in names)
        if not self.areas:
            residents = 0
        return max(residents, other), sorted(names)

    def if_down(self, service_id: str) -> dict:
        """What fails in the next hour if this site goes down now (cascade.if_down), once per site."""
        if service_id not in self._if_down:
            self._if_down[service_id] = cascade.if_down(self.graph, service_id, self.residents_of,
                                                        self.edge_overrides, city_population=self.city_population)
        return self._if_down[service_id]

    def sites(self) -> List[dict]:
        """The critical sites: a power, water, health, communications or control service with a place."""
        return [s for s in self.graph.services.values()
                if s.get("kind") in cfg.SITE_KINDS and s.get("location") and (s.get("criticality") or 0) >= 4]

    def _near_sites(self, event: dict) -> List[dict]:
        """Critical sites close to a physical event (an impact, a fire...) that does not already report them."""
        if event.get("category") not in cfg.NEAR_SITE_CATEGORIES or not event.get("location"):
            return []
        out = []
        for site in self.sites():
            if site["id"] in (event.get("affected_services") or []):
                continue
            metres = distance_m(event["location"], site["location"])
            if metres > cfg.NEAR_SITE_M:
                continue
            span = max(1.0, cfg.NEAR_SITE_M - cfg.NEAR_SITE_FULL_M)
            weight = 1.0 - 0.5 * max(0.0, metres - cfg.NEAR_SITE_FULL_M) / span
            what = self.if_down(site["id"])
            out.append({"service_id": site["id"], "name": site["name"], "kind": site["kind"],
                        "criticality": site.get("criticality"), "metres": round(metres), "weight": round(weight, 2),
                        "residents": what["residents"], "scope": what["scope"]})
        return sorted(out, key=lambda s: s["metres"])

    def continuity(self, services: List[dict], forecast: List[dict]) -> dict:
        """Functional continuity: what still works. Services by status, residents without power or water now,
        and the next service the forecast expects to fail."""
        count = {k: 0 for k in ("ok", "at_risk", "degraded", "down")}
        for s in services:
            count[s["status"]] = count.get(s["status"], 0) + 1
        out = {"services": dict(count, total=len(services))}
        for kind, key in (("power", "without_power"), ("water", "without_water")):
            hit = [s["id"] for s in services if s["status"] in ("degraded", "down")
                   and self.graph.services.get(s["id"], {}).get("kind") == kind]
            out[key] = self.residents_of(hit)[0] if hit else 0
        upcoming = [f for f in forecast if not f["already_likely"]]
        nxt = min(upcoming, key=lambda f: f["within_minutes"]) if upcoming else None
        out["next"] = {"service_id": nxt["service_id"], "name": nxt["service_name"],
                       "within_minutes": nxt["within_minutes"]} if nxt else None
        return out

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
            # a quiet city: every service is fine, and each critical site still says what its failure would reach
            sites = {x["id"] for x in self.sites()}
            quiet = [{"id": sid, "name": s.get("name"), "degradation_now": 0.0, "degradation_expected": 0.0,
                      "status": "ok", "protected": False, "event_ids": [],
                      "if_down": self.if_down(sid) if sid in sites else None,
                      "zone_m": cfg.NEAR_SITE_M if sid in sites else None}
                     for sid, s in self.graph.services.items()]
            return {"generated_at": None, "priority": [], "events": [], "incidents": [],
                    "services": quiet, "forecast": [], "continuity": self.continuity(quiet, []),
                    "pace": measure_pace([], [], None, self.city_population),
                    "models": self.models()}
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
            near = self._near_sites(event)
            out_events.append({
                "id": eid,
                "title": event.get("title"),
                "incident_id": incident_of[eid],
                "related_event_ids": related,
                "duplicate_of": duplicates,
                "confidence": conf[eid],
                "near_sites": near,
                "risk": scoring.risk(event, self.graph.services, self.city_population, conf[eid],
                                     growth[eid], scoring.cascade_pressure(eid, forecast),
                                     self._exposure(event),
                                     self.triage.assess(event) if self.triage else None, near),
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
                # a critical site: what fails in the next hour if it goes down (the whole city, half, neighbourhoods)
                "if_down": self.if_down(service_id) if service_id in {x["id"] for x in self.sites()} else None,
                "zone_m": cfg.NEAR_SITE_M if service_id in {x["id"] for x in self.sites()} else None,
            })

        return {
            "generated_at": now_dt.isoformat(),
            "priority": priority,
            "events": out_events,
            "incidents": incidents,
            "services": services,
            "forecast": forecast,
            "continuity": self.continuity(services, forecast),
            # how fast reports are coming in, against a normal hour for a city this size (learned from real calls),
            # and the incidents that may still draw repeat calls
            "pace": measure_pace(events, incidents, now_dt, self.city_population),
            "models": self.models(links),
        }

    def models(self, links: Optional[List[dict]] = None) -> dict:
        """What decides what, read from the model files: the link model and the danger model, with their tests.
        With the current links: the pairs it decided, and its close calls (probability near the threshold),
        the decisions a person should look at twice."""
        link = self.link_model.info() if self.link_model is not None else {"model": "rules", "threshold": cfg.LINK_THRESHOLD}
        if links is not None:
            judged = [l for l in links if l.get("scorer") == "model"]
            close = sorted((l for l in judged if abs(l["score"] - l["threshold"]) <= cfg.CLOSE_CALL),
                           key=lambda l: abs(l["score"] - l["threshold"]))
            link = dict(link, live={"pairs": len(judged), "linked": sum(1 for l in judged if l["linked"]),
                                    "close_calls": [{"a": l["a"], "b": l["b"], "score": l["score"]} for l in close[:5]],
                                    "close_call_count": len(close)})
        danger = self.triage.info() if self.triage is not None else None
        if danger is not None and links is not None:
            kinds = [self.triage.match(e) for e in self.events.values()]
            danger = dict(danger, live={"reports": len(kinds), "from_911_calls": sum(1 for k in kinds if k)})
        calls = self.context.calls.info() if self.context.calls is not None else None
        if calls is not None and links is not None:
            placed = [l for l in links if (l.get("evidence") or {}).get("real_calls") is not None]
            calls = dict(calls, live={"pairs": len(placed)})
        return {"link": link, "danger": danger, "calls": calls}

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
