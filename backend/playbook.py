"""Suggested tasks: what the commander could do now, and with which resource.

Rules live in `playbook.json`. A suggestion is only a proposal: nothing happens until the
commander approves it (`POST /tasks` with its `suggestion_id`).
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Optional

from ml.grouping import distance_m

PLAYBOOK_FILE = Path(__file__).with_name("playbook.json")
PRIORITY_ORDER = {"critical": 0, "high": 1, "normal": 2}
FREE = ("available", "standby")


def load_rules(path: Path = PLAYBOOK_FILE) -> List[dict]:
    return json.loads(Path(path).read_text(encoding="utf-8"))["rules"]


def _pick_resource(rule: dict, resources: Dict[str, dict], taken: set, near: Optional[dict]) -> Optional[str]:
    if rule.get("resource_id"):
        candidates = [resources[rule["resource_id"]]] if rule["resource_id"] in resources else []
    else:
        candidates = [r for r in resources.values() if r.get("type") == rule.get("resource_type")]
    candidates = [r for r in candidates if r.get("status") in FREE and r["id"] not in taken]
    if not candidates:
        return None
    if near:
        # where the unit is now (its last reported position), else its base
        candidates.sort(key=lambda r: distance_m(near, r.get("position") or r["location"]) if (r.get("position") or r.get("location")) else 1e9)
    return candidates[0]["id"]


def suggest(state: dict, resources: Dict[str, dict], tasks: List[dict], what_if=None,
            rules: Optional[List[dict]] = None) -> List[dict]:
    """Suggestions for the current state, most urgent first.

    state      the ML state plus the enriched events (needs events, incidents, services)
    what_if    optional function(actions) -> result, used to attach the expected benefit
    """
    rules = load_rules() if rules is None else rules
    events = {e["id"]: e for e in state["events"]}
    active = {i: e for i, e in events.items() if e.get("status", "new") in ("new", "verified", "in_progress")}
    services = {s["id"]: s for s in state["services"]}
    handled = {t.get("suggestion_id") for t in tasks if t.get("status") != "cancelled"}

    # services only forecast to be hit: the events that start the chain stand behind the rule
    forecast_events = {f["service_id"]: f["event_ids"] for f in state.get("forecast", [])}

    def says(event: dict, keywords: List[str]) -> bool:
        text = "{} {}".format(event.get("title") or "", event.get("description") or "")
        return any(k in text for k in keywords)

    found: List[dict] = []
    for rule in rules:
        when = rule["when"]
        if "category" in when:
            # one suggestion per incident: the highest-risk matching event leads
            by_incident: Dict[str, List[dict]] = {}
            for event in active.values():
                if (event.get("category") == when["category"]
                        and (event.get("severity_reported") or 3) >= when.get("min_severity", 1)
                        and ("keywords" not in when or says(event, when["keywords"]))
                        and not ("not_keywords" in when and says(event, when["not_keywords"]))
                        and "suspected_prompt_injection" not in event.get("confidence", {}).get("flags", [])):
                    by_incident.setdefault(event["incident_id"], []).append(event)
            for incident_id, matched in by_incident.items():
                matched.sort(key=lambda e: -e["risk"]["score"])
                lead = matched[0]
                found.append({
                    "id": "{}:{}".format(rule["id"], incident_id), "rule": rule, "lead": lead,
                    "event_ids": [e["id"] for e in matched],
                    "reason": "{} (ציון {:.0f})".format(lead["title"], lead["risk"]["score"]),
                })
        elif "near_site" in when:
            # something physical landed close to a critical site of this kind (ML: events[].near_sites, no AI)
            by_incident: Dict[str, List[tuple]] = {}
            for event in active.values():
                for site in event.get("near_sites") or []:
                    if site.get("kind") in when["near_site"]:
                        by_incident.setdefault(event["incident_id"], []).append((site["metres"], event, site))
            for incident_id, matched in by_incident.items():
                matched.sort(key=lambda m: m[0])
                _, lead, site = matched[0]
                found.append({
                    "id": "{}:{}".format(rule["id"], incident_id), "rule": rule, "lead": lead, "site": site,
                    "event_ids": sorted({m[1]["id"] for m in matched}),
                    "reason": "{} מ׳ מ{} ({:,} תושבים תלויים בו)".format(site["metres"], site["name"], site["residents"]),
                })
        elif "service_id" in when:
            service = services.get(when["service_id"])
            if service and service["status"] in when.get("status", ["degraded", "down"]):
                ids = service.get("event_ids") or (
                    forecast_events.get(service["id"], []) if service["status"] == "at_risk" else [])
                related = [events[i] for i in ids if i in active]
                if not related:
                    continue
                related.sort(key=lambda e: -e["risk"]["score"])
                found.append({
                    "id": "{}:{}".format(rule["id"], service["id"]), "rule": rule, "lead": related[0], "service": service,
                    "event_ids": [e["id"] for e in related],
                    "reason": "{}: {}".format(service["name"], {"down": "מושבת", "degraded": "פגוע",
                                                                 "at_risk": "צפוי להיפגע"}[service["status"]]),
                })

    found = [f for f in found if f["id"] not in handled]
    # life first (playbook.json life_rank), then priority, then the ML's risk score. In this order units are given
    # out, so the most life-critical task gets the nearest free unit; and the first one is the incident's first action.
    found.sort(key=lambda f: (f["rule"].get("life_rank", 99), PRIORITY_ORDER.get(f["rule"].get("priority", "normal"), 2),
                              -f["lead"]["risk"]["score"]))

    taken: set = set()
    suggestions = []
    for item in found:
        rule, lead = item["rule"], item["lead"]
        # a rule on a service happens at that service; any other at its most serious report
        place = ((item.get("service") or {}).get("location") or {}).get("area") \
            or (lead.get("location") or {}).get("area") or "האזור"
        hit = []
        for event_id in item["event_ids"]:
            for service_id in events[event_id].get("affected_services") or []:
                name = services.get(service_id, {}).get("name")
                if name and name not in hit:
                    hit.append(name)
        service = ", ".join(hit) or "המערכת המותקפת"
        resource_id = _pick_resource(rule, resources, taken, lead.get("location"))
        if resource_id:
            taken.add(resource_id)
        suggestion = {
            "id": item["id"],
            "title": rule["title"].format(place=place, service=service, site=(item.get("site") or {}).get("name", ""),
                                          metres=(item.get("site") or {}).get("metres", "")),
            "priority": rule.get("priority", "normal"),
            "event_ids": item["event_ids"],
            "reason": item["reason"],
            "suggested_resource_id": resource_id,
            "suggested_resource_name": resources[resource_id]["name"] if resource_id else None,
            "resource_type": rule.get("resource_type") or (
                resources.get(rule.get("resource_id"), {}).get("type")),
            "action": rule.get("action"),
            "impact": None,
            "agency_id": rule.get("agency"),       # the store turns it into `agency` (who the report goes to)
            "alt_agency_ids": rule.get("alt_agencies") or [],   # and these into `alternatives` (who else can do it)
            # life first: 1 = most life-critical; life / lifeline (a service that keeps people alive) / other; and why
            "life_rank": rule.get("life_rank", 99), "life_kind": rule.get("life_kind"), "life_why": rule.get("life_why"),
        }
        if rule.get("action") and what_if:
            result = what_if([rule["action"]])
            protected = result["services_protected"]
            suggestion["impact"] = {
                "services_protected": protected,
                # the widest service that is saved, not a sum: the same residents use several services
                "residents_protected": max(
                    [services.get(s, {}).get("population_served") or 0 for s in protected] or [0]),
                "harm_avoided_pct": result["harm_avoided_pct"],
            }
        suggestions.append(suggestion)
    return suggestions
