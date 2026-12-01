"""Scoring the grouping against known answers, and robustness checks."""
from __future__ import annotations

import copy
import itertools
import json
import random
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, Dict, List, Optional

from ..engine import Engine
from .generator import generate, offset

SCENARIO_1020 = Path(__file__).resolve().parents[2] / "data" / "scenarios" / "scenario-1020.json"


def run(scenario: dict, events: Optional[List[dict]] = None, engine_factory: Optional[Callable] = None) -> dict:
    engine = (engine_factory or Engine.from_scenario)(scenario)
    state = {}
    for event in (events if events is not None else scenario["events"]):
        state = engine.add_event(event)
    return state


def _pairs(groups: List[List[str]]) -> set:
    return {tuple(sorted(p)) for g in groups for p in itertools.combinations(g, 2)}


def prf(found: set, wanted: set) -> Dict[str, float]:
    hit = len(found & wanted)
    precision = hit / len(found) if found else 1.0
    recall = hit / len(wanted) if wanted else 1.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"precision": precision, "recall": recall, "f1": f1}


def grouping_report(seeds, engine_factory: Optional[Callable] = None) -> dict:
    """Pairwise precision/recall of "same incident" over many simulated scenarios.

    precision: of the pairs we put together, how many really belong together
    recall:    of the pairs that belong together, how many we found
    """
    found_all, wanted_all, dup_found, dup_wanted = set(), set(), set(), set()
    exact, total, failures = 0, 0, []
    for seed in seeds:
        scenario = generate(seed)
        state = run(scenario, engine_factory=engine_factory)
        got = sorted(sorted(i["event_ids"]) for i in state["incidents"])
        want = sorted(sorted(g) for g in scenario["truth"]["incidents"])
        found = {(seed,) + p for p in _pairs(got)}
        wanted = {(seed,) + p for p in _pairs(want)}
        found_all |= found
        wanted_all |= wanted
        dup_found |= {(seed,) + tuple(sorted((e["id"], d))) for e in state["events"] for d in e["duplicate_of"]}
        dup_wanted |= {(seed,) + tuple(p) for p in scenario["truth"]["duplicates"]}
        total += 1
        if got == want:
            exact += 1
        else:
            failures.append({"seed": seed, "wrongly_joined": sorted(p[1:] for p in found - wanted),
                             "missed": sorted(p[1:] for p in wanted - found)})
    return {"scenarios": total, "exact_match": exact / total if total else 0.0,
            "grouping": prf(found_all, wanted_all), "duplicates": prf(dup_found, dup_wanted),
            "failures": failures}


def ranking_report(seeds, engine_factory: Optional[Callable] = None) -> dict:
    """Sanity of the priority order on simulated scenarios. There is no "correct" order to
    compare with, so this only counts orderings that would look wrong to a commander."""
    routine_pairs = routine_wrong = with_severe = severe_not_first = 0
    for seed in seeds:
        scenario = generate(seed)
        state = run(scenario, engine_factory=engine_factory)
        score = {e["id"]: e["risk"]["score"] for e in state["events"]}
        events = {e["id"]: e for e in scenario["events"]}
        severe = [e for e in scenario["events"]
                  if e["category"] in ("security", "emergency") and e["severity_reported"] >= 4]
        routine = [e for e in scenario["events"] if e["severity_reported"] <= 2]
        for a in severe:
            for b in routine:
                routine_pairs += 1
                routine_wrong += score[b["id"]] >= score[a["id"]]
        if severe:
            with_severe += 1
            severe_not_first += events[state["priority"][0]]["category"] not in ("security", "emergency")
    return {"routine_above_severe": routine_wrong / routine_pairs if routine_pairs else 0.0,
            "scenarios_with_severe": with_severe,
            "severe_not_first": severe_not_first / with_severe if with_severe else 0.0}


def forecast_report(seeds, engine_factory: Optional[Callable] = None) -> dict:
    """Did the forecast name a service before a report about that service arrived?

    Only services that could have been foreseen are counted: a report about a service whose
    upstream service was already reported. Lead time is from the first warning to the report.
    """
    foreseeable = warned = 0
    leads: List[float] = []
    for seed in seeds:
        scenario = generate(seed)
        upstream: Dict[str, set] = {}
        for edge in scenario["dependencies"]:
            upstream.setdefault(edge["to"], set()).add(edge["from"])
        engine = (engine_factory or Engine.from_scenario)(scenario)
        first_warning: Dict[str, datetime] = {}
        reported: set = set()
        for event in scenario["events"]:
            moment = datetime.fromisoformat(event["timestamp"])
            for service_id in event.get("affected_services", []):
                if service_id in reported:
                    continue
                if upstream.get(service_id, set()) & reported:
                    foreseeable += 1
                    if service_id in first_warning:
                        warned += 1
                        leads.append((moment - first_warning[service_id]).total_seconds() / 60)
            reported |= set(event.get("affected_services", []))
            for item in engine.add_event(event)["forecast"]:
                first_warning.setdefault(item["service_id"], moment)
    leads.sort()
    return {"foreseeable": foreseeable, "warned_before_report": warned / foreseeable if foreseeable else 0.0,
            "median_lead_min": leads[len(leads) // 2] if leads else 0.0}


def robustness_report(runs: int = 200, seed: int = 0, scenario_file: Path = SCENARIO_1020,
                      engine_factory: Optional[Callable] = None) -> dict:
    """Does the hand-written scenario still give the expected answer when the input wobbles?

    Each run shuffles the arrival order, shifts every timestamp by up to a minute and every
    location by up to 60 metres.
    """
    scenario = json.loads(Path(scenario_file).read_text(encoding="utf-8"))
    expected = scenario["expected"]
    want_clusters = sorted(sorted(c["event_ids"]) for c in expected["clusters"])
    want_top = expected["top_priority_order"]
    rng = random.Random(seed)
    result = {"runs": runs, "clusters_ok": 0, "priority_ok": 0, "both_ok": 0, "order_only_ok": 0}

    base = run(scenario, engine_factory=engine_factory)
    scores = {e["id"]: e["risk"]["score"] for e in base["events"]}
    result["smallest_priority_gap"] = round(min(
        scores[a] - scores[b] for a, b in zip(base["priority"], base["priority"][1:len(want_top) + 1])), 1)

    def check(events):
        state = run(scenario, events, engine_factory)
        clusters = sorted(sorted(i["event_ids"]) for i in state["incidents"] if not i["standalone"])
        return clusters == want_clusters, state["priority"][:len(want_top)] == want_top

    for _ in range(runs):
        shuffled = scenario["events"][:]
        rng.shuffle(shuffled)
        ok_c, ok_p = check(shuffled)
        result["order_only_ok"] += ok_c and ok_p

        events = copy.deepcopy(scenario["events"])
        for event in events:
            moment = datetime.fromisoformat(event["timestamp"]) + timedelta(seconds=rng.uniform(-60, 60))
            event["timestamp"] = moment.replace(microsecond=0).isoformat()
            if "location" in event:
                event["location"].update(offset(event["location"]["lat"], event["location"]["lng"], 60, rng))
        rng.shuffle(events)
        ok_c, ok_p = check(events)
        result["clusters_ok"] += ok_c
        result["priority_ok"] += ok_p
        result["both_ok"] += ok_c and ok_p
    for key in ("clusters_ok", "priority_ok", "both_ok", "order_only_ok"):
        result[key] = result[key] / runs
    return result
