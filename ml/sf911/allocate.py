"""Suggest which units go where, from the model outputs. Standard library only; no learning.

The idea from the brief: reports that belong to one incident are symptoms of the same cause.
Send units to the incident once, by its most demanding report, and free units that were sent
to the duplicate reports. Then serve incidents by risk until units run out.

Order of service: the incident with the highest risk goes first, but incidents whose risk is within
TIE_MARGIN of it count as a tie, and among those the one that has waited longest goes first.

Substitutes: when no unit of the needed type is free, a unit listed in SUBSTITUTES for that type may
cover the need, and the plan says so. A private ambulance covering a medic need may be basic life
support where the medic unit would be advanced; the commander sees that and decides.

Nothing here acts on its own: the output is a suggestion for the commander to approve.
The risk weights, the tie margin and the substitutes below are choices, not trained.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional

RISK_WEIGHTS = {"emergency": 0.6, "large": 0.4}

# Risk is on a 0-100 scale. Differences up to this are treated as a tie.
TIE_MARGIN = 1.0

# need -> unit types that may cover it when none of the needed type is free, in order of preference.
SUBSTITUTES = {"MEDIC": ["PRIVATE"]}


def risk(call: dict) -> float:
    return 100.0 * (RISK_WEIGHTS["emergency"] * call["p_emergency"]
                    + RISK_WEIGHTS["large"] * call["p_large"])


def service_order(incidents: List[dict], margin: float = TIE_MARGIN) -> List[dict]:
    """Highest risk first; within `margin` of the highest remaining risk, the earliest call first."""
    remaining = list(incidents)
    order = []
    while remaining:
        top = max(i["risk"] for i in remaining)
        tied = [i for i in remaining if i["risk"] >= top - margin]
        # Calls with a time before calls without one; then by time; then by list position.
        pick = min(tied, key=lambda i: (i["received"] == "", i["received"], i["position"]))
        order.append(pick)
        remaining.remove(pick)
    return order


def plan(calls: List[dict], available: Dict[str, int],
         lead_of: Optional[Dict[str, str]] = None) -> dict:
    """
    calls:     [{"id", "p_emergency", "p_large", "units": {group: expected count},
                 "assigned": {group: count already there}, "received": optional sortable time}]
               Calls without "received" are taken as arriving in list order.
    available: {group: free units}
    lead_of:   {call id: id of the first call of its incident}, from a link model.
               A call missing here is its own incident.

    Returns {"incidents", "assign", "release", "unmet"}, incidents in the order they are served.
    """
    lead_of = lead_of or {}
    by_id = {c["id"]: c for c in calls}
    pool = dict(available)

    # 1. Group calls into incidents.
    incidents: Dict[str, dict] = {}
    for pos, c in enumerate(calls):
        lead = lead_of.get(c["id"], c["id"])
        if lead not in by_id:
            lead = c["id"]
        received = str(c.get("received", ""))
        inc = incidents.setdefault(lead, {"lead": lead, "members": [], "risk": 0.0, "needs": {},
                                          "assigned": {}, "received": received, "position": pos})
        inc["members"].append(c["id"])
        inc["risk"] = max(inc["risk"], risk(c))
        if received and (not inc["received"] or received < inc["received"]):
            inc["received"] = received
        for g, x in c.get("units", {}).items():
            # One incident needs what its most demanding report needs, not the sum of all reports.
            inc["needs"][g] = max(inc["needs"].get(g, 0), math.ceil(x - 0.25))
        for g, n in c.get("assigned", {}).items():
            inc["assigned"][g] = inc["assigned"].get(g, 0) + n

    # 2. Free units beyond what each incident needs (typically those sent to duplicate reports).
    release = []
    for inc in incidents.values():
        for g, n in inc["assigned"].items():
            extra = n - inc["needs"].get(g, 0)
            if extra > 0:
                release.append({"incident": inc["lead"], "group": g, "count": extra,
                                "reason": "more units than the incident needs"
                                if len(inc["members"]) == 1 else
                                f"duplicate reports of incident {inc['lead']}"})
                inc["assigned"][g] = n - extra
                pool[g] = pool.get(g, 0) + extra

    # 3. Serve incidents in order: first each need from its own type, then from substitutes.
    order = service_order(list(incidents.values()))
    assign, unmet = [], []
    for inc in order:
        missing = {}
        for g, need in sorted(inc["needs"].items()):
            short = need - inc["assigned"].get(g, 0)
            if short <= 0:
                continue
            give = min(short, pool.get(g, 0))
            if give:
                assign.append({"incident": inc["lead"], "group": g, "count": give})
                pool[g] -= give
            if give < short:
                missing[g] = short - give
        for g, short in missing.items():
            for sub in SUBSTITUTES.get(g, []):
                give = min(short, pool.get(sub, 0))
                if give:
                    assign.append({"incident": inc["lead"], "group": sub, "count": give, "covers": g})
                    pool[sub] -= give
                    short -= give
                if short == 0:
                    break
            if short > 0:
                unmet.append({"incident": inc["lead"], "group": g, "count": short})

    return {
        "incidents": [{"lead": i["lead"], "members": i["members"], "risk": round(i["risk"], 1),
                       "received": i["received"] or None, "needs": i["needs"]} for i in order],
        "assign": assign, "release": release, "unmet": unmet,
        "rules": {"tie_margin": TIE_MARGIN, "substitutes": SUBSTITUTES},
    }
