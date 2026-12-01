"""Run the trained models on a few REAL calls from the held-out year and show the result in the
hackathon's terms: most dangerous event, priority order, which events are linked, root cause vs
symptoms, units to send. Next to each prediction: what really happened.

    python -m ml.sf911.demo                      # window starts at a random real large-response call
    python -m ml.sf911.demo --random-start       # window starts at a random real call
    python -m ml.sf911.demo --at "2024-05-03 10:20" --n 4

The calls come from 2024 (the test year): no model was trained on them, and calibration and cut-offs
were chosen on 2023. The window is consecutive calls as they arrived city-wide. Inputs are exactly the
intake fields the models were trained on (call type, call group, original priority, time, real
city-wide load at that moment, place for the link model). There is no free text anywhere, no keyword
matching and no language model.

By default the window starts at a randomly chosen call that turned out to need 5+ units, so there is
something to prioritise; the models are not told this. Use --random-start for a fully random window.

Models used:
- Triage (ml/sf911, trained on real SF Fire/EMS calls 2019-2022).
- Link: OFF by default. No link model is trained on city-scale labels, so every call is its own
  incident. The NOAA (weather) model learned "same storm", far larger than a city, and links unrelated
  calls kilometres apart; --weather-link runs it anyway, to show that (see ml/storms/README.md).
- Allocation (allocate.py): rules, not trained; the pool of free units is simulated.

This is a demo output, not the Cloud-9 state object: it does not change the API contract.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import pandas as pd
import torch

from ml.storms import config as storms_config
from ml.storms.train import PAIR_FIELDS, EventEncoder, pair_features

from . import config
from .allocate import plan, risk
from .features import NBHD, Encoder
from .metrics import apply_group_thresholds, platt_apply, sigmoid
from .models import LinkModel, TriageModel
from .prepare import haversine_m

# Free units at the moment. Simulated: the data does not record which units were free.
AVAILABLE_UNITS = {"ENGINE": 3, "MEDIC": 2, "TRUCK": 1, "CHIEF": 1, "RESCUE": 1, "PRIVATE": 1, "OTHER": 0}


# ---------------------------------------------------------------- picking real calls

def pick_calls(test: pd.DataFrame, n: int, seed: int, at: str | None, random_start: bool):
    test = test.sort_values("received").reset_index(drop=True)
    rng = np.random.default_rng(seed)
    if at:
        start = int(test["received"].searchsorted(pd.Timestamp(at)))
        how = f"first {n} calls received from {at}"
    elif random_start:
        start = int(rng.integers(0, len(test) - n))
        how = f"{n} consecutive calls from a random point in 2024 (seed {seed})"
    else:
        large = np.flatnonzero(test["y_large"].to_numpy() > 0.5)
        start = int(rng.choice(large[large < len(test) - n]))
        how = (f"{n} consecutive calls starting at a randomly chosen call that needed 5+ units "
               f"(seed {seed}); the models are not told this")
    ev = test.iloc[start:start + n].reset_index(drop=True)
    ev.insert(0, "id", [f"E{k + 1}" for k in range(len(ev))])
    return ev, how


# ---------------------------------------------------------------- triage

def load_triage(name: str):
    ckpt = torch.load(config.ARTIFACT_DIR / f"{name}.pt", weights_only=False)
    enc = Encoder.from_state(ckpt["encoder"])
    model = TriageModel(enc.cardinalities, len(enc.num_fields), len(ckpt["unit_groups"]))
    model.load_state_dict(ckpt["model"])
    model.eval()
    return ckpt, enc, model


def run_triage(name: str, ev: pd.DataFrame, train: pd.DataFrame) -> pd.DataFrame:
    ckpt, enc, model = load_triage(name)
    cats, nums = enc.transform(ev)
    with torch.no_grad():
        out = model(torch.from_numpy(cats), torch.from_numpy(nums))
    th = ckpt["thresholds"]
    res = ev[["id"]].copy()
    res["p_emergency"] = platt_apply(out["emergency"].numpy(), ckpt["calibration"]["emergency"])
    res["p_large"] = platt_apply(out["large"].numpy(), ckpt["calibration"]["large"])
    res["emergency_flag"] = res["p_emergency"] >= th["emergency"]
    res["large_flag"] = res["p_large"] >= apply_group_thresholds(
        ev["call_type"], th.get("large_by_call_type", {}), th["large"])
    usual = train.groupby("call_type")["y_large"].mean()
    res["large_vs_usual_for_type"] = res["p_large"] / ev["call_type"].map(usual).fillna(train["y_large"].mean())
    units = np.exp(out["units_log_rate"].numpy())
    res["units_expected"] = [dict(zip(ckpt["unit_groups"], np.round(u, 2))) for u in units]
    res["unit_minutes_typical"] = np.expm1(out["minutes_mu"].numpy())
    res["risk"] = [risk({"p_emergency": a, "p_large": b}) for a, b in zip(res["p_emergency"], res["p_large"])]
    return res


# ---------------------------------------------------------------- link

def load_link(name: str):
    path = storms_config.ARTIFACT_DIR / f"{name}.pt"
    if not path.exists():
        return None
    ckpt = torch.load(path, weights_only=False)
    e = ckpt["encoder"]
    enc = EventEncoder(e["use_location"])
    enc.vocabs, enc.stats = e["vocabs"], e["stats"]
    model = LinkModel(enc.cardinalities, len(enc.num_fields), len(PAIR_FIELDS))
    model.load_state_dict(ckpt["model"])
    model.eval()
    return ckpt, enc, model


def run_link(name: str, ev: pd.DataFrame):
    loaded = load_link(name)
    if loaded is None:
        return None, f"link model '{name}' not trained: run python -m ml.storms.train --no-location"
    ckpt, enc, model = loaded
    # The calls in the form the NOAA model read: one county (San Francisco), reported through 911,
    # no magnitude. SF call types are not in its weather vocabulary, so it sees them as "unknown type".
    storm = pd.DataFrame({
        "event_type": ev["call_type"], "cz_type": "C", "source": "911 CALL CENTER", "magnitude_type": "",
        "state": "CALIFORNIA", "wfo": "MTR", "begin_local": ev["received"], "magnitude": np.nan,
        "lat": ev["lat"], "lon": ev["lng"],
    })
    cats, nums = enc.transform(storm)
    rows = []
    for j in range(len(ev)):
        for i in range(j):
            hours = (ev["received"][j] - ev["received"][i]).total_seconds() / 3600
            if hours > storms_config.PAIR_WINDOW_H:
                continue
            km = haversine_m(ev["lat"][i], ev["lng"][i], ev["lat"][j], ev["lng"][j]) / 1000
            rows.append({"i": i, "j": j, "km": km, "hours": hours,
                         "same_type": float(ev["call_type"][i] == ev["call_type"][j]),
                         "same_cz": 1.0, "same_state": 1.0, "same_source": 1.0})
    if not rows:
        return pd.DataFrame(), None
    pairs = pd.DataFrame(rows)
    pf = torch.from_numpy(pair_features(pairs))
    a, b = pairs["i"].to_numpy(), pairs["j"].to_numpy()
    with torch.no_grad():
        logits = model(torch.from_numpy(cats[a]), torch.from_numpy(nums[a]),
                       torch.from_numpy(cats[b]), torch.from_numpy(nums[b]), pf)
    pairs["p_same_cause"] = sigmoid(logits.numpy())
    pairs["linked"] = pairs["p_same_cause"] >= ckpt["threshold"]
    pairs["threshold"] = ckpt["threshold"]
    return pairs, None


def incidents_from_links(ev: pd.DataFrame, pairs: pd.DataFrame) -> dict:
    """Linked events form one incident; its earliest event is treated as the root cause."""
    parent = list(range(len(ev)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    if len(pairs):
        for i, j in pairs.loc[pairs["linked"], ["i", "j"]].itertuples(index=False):
            parent[find(j)] = find(i)
    groups: dict = {}
    for k in range(len(ev)):
        groups.setdefault(find(k), []).append(k)
    return {ev["id"][min(m, key=lambda k: ev["received"][k])]: [ev["id"][k] for k in sorted(m)]
            for m in groups.values()}


# ---------------------------------------------------------------- main

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--triage", default="triage-noloc")
    ap.add_argument("--weather-link", metavar="NAME", nargs="?", const="link-noloc", default=None,
                    help="also run the NOAA (weather) link model, e.g. to see why it is off: it links "
                         "unrelated city calls kilometres apart. Off by default.")
    ap.add_argument("--n", type=int, default=3, help="number of consecutive calls")
    ap.add_argument("--seed", type=int, default=config.SEED)
    ap.add_argument("--at", help="start at the first call received from this time (2024)")
    ap.add_argument("--random-start", action="store_true", help="start at a random 2024 call")
    args = ap.parse_args()

    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet")
    train = calls[calls["split"] == "train"]
    test = calls[calls["split"] == "test"]
    ev, how = pick_calls(test, args.n, args.seed, args.at, args.random_start)

    tri = run_triage(args.triage, ev, train)
    if args.weather_link:
        pairs, link_note = run_link(args.weather_link, ev)
    else:
        # No link model has been trained on city-scale labels. Without one, every call is its own
        # incident, so no call loses its units by being wrongly treated as a symptom of another.
        pairs, link_note = None, ("not available for city events: no link model is trained on city-scale "
                                  "labels, so every call is treated as its own incident. The NOAA (weather) "
                                  "model is off because it links unrelated calls kilometres apart "
                                  "(see ml/storms/README.md); --weather-link turns it on.")
    groups = incidents_from_links(ev, pairs if pairs is not None else pd.DataFrame())
    lead_of = {m: lead for lead, members in groups.items() for m in members}

    for_plan = [{"id": r.id, "p_emergency": r.p_emergency, "p_large": r.p_large,
                 "units": r.units_expected, "assigned": {}, "received": str(t)}
                for r, t in zip(tri.itertuples(), ev["received"])]
    allocation = plan(for_plan, AVAILABLE_UNITS, lead_of)

    # Priority order = the planner's service order (risk; near-ties go to whoever called first),
    # and inside a linked incident its reports by risk. Most dangerous = highest risk.
    risk_of = dict(zip(tri["id"], tri["risk"]))
    served = [i["lead"] for i in allocation["incidents"]]
    order = tri.set_index("id").loc[[m for lead in served
                                     for m in sorted(groups[lead], key=lambda x: -risk_of[x])]].reset_index()
    top = tri.loc[tri["risk"].idxmax()]
    top_call = ev.loc[ev["id"] == top.id].iloc[0]
    actual_order = ev.assign(severity=ev["n_units"] + 100 * ev["y_large"] + 10 * ev["y_emergency"]) \
        .sort_values(["severity", "received"], ascending=[False, True])["id"].tolist()
    r2 = lambda x: round(float(x), 3)

    output = {
        "note": "REAL calls from 2024 (held-out test year). Demo output, not the Cloud-9 state object.",
        "selection": how,
        "most_dangerous_event": {
            "id": top.id, "call_type": top_call["call_type"], "risk": r2(top.risk),
            "why": f"P(emergency) {top.p_emergency:.0%}, P(5+ units) {top.p_large:.0%} "
                   f"({top.large_vs_usual_for_type:.1f}x the usual rate for this call type)",
        },
        "priority_order": [r.id for r in order.itertuples()],
        "events": [],
        "correlations": link_note if pairs is None else [{
            "a": ev["id"][p.i], "b": ev["id"][p.j],
            "km_apart": None if pd.isna(p.km) else round(p.km, 2),
            "minutes_apart": round(p.hours * 60, 1), "p_same_cause": r2(p.p_same_cause),
            "linked": bool(p.linked), "threshold": r2(p.threshold),
            "really_same_incident": bool(ev["incident_number"][p.i] == ev["incident_number"][p.j]),
        } for p in pairs.itertuples()],
        "incidents": [{"root_cause": lead, "symptoms": [m for m in members if m != lead]}
                      for lead, members in groups.items()],
        "resource_plan": {"available_simulated": AVAILABLE_UNITS, **allocation},
        "what_really_happened": {
            "order_by_actual_response": actual_order,
            "note": "actual = final priority, 5+ units or not, units actually sent, unit-minutes",
        },
        "what_happens_next": "not available: the demand model is not trained",
        "models": {"triage": args.triage, "link": args.weather_link if pairs is not None else None,
                   "allocation": "rules (allocate.py), risk weights not trained"},
    }
    for r, (_, c) in zip(tri.itertuples(), ev.iterrows()):
        output["events"].append({
            "id": r.id, "call_number": c["call_number"], "received": str(c["received"]),
            "call_type": c["call_type"], "call_type_group": c["call_type_group"],
            "original_priority": c["original_priority"], "neighborhood": c[NBHD],
            "calls_citywide_last_hour": int(c["city_load"]),
            "predicted": {
                "p_emergency": r2(r.p_emergency), "emergency_flag": bool(r.emergency_flag),
                "p_large_response": r2(r.p_large), "large_vs_usual_for_type": r2(r.large_vs_usual_for_type),
                "large_response_flag": bool(r.large_flag),
                "units_expected": {k: float(v) for k, v in r.units_expected.items() if v >= 0.05},
                "unit_minutes_typical": round(float(r.unit_minutes_typical)),
                "risk": r2(r.risk),
            },
            "actual": {
                "final_priority": c["final_priority"], "emergency": bool(c["y_emergency"] > 0.5),
                "large_response": bool(c["y_large"] > 0.5), "units_sent": int(c["n_units"]),
                "units_sent_by_type": {g: int(c[f"units_{g}"]) for g in config.UNIT_GROUPS if c[f"units_{g}"] > 0},
                "unit_minutes": None if pd.isna(c["unit_minutes"]) else round(float(c["unit_minutes"])),
            },
        })

    text = json.dumps(output, indent=2, ensure_ascii=False, default=float)
    print(text)
    out = config.ARTIFACT_DIR / "demo-output.json"
    out.write_text(text, encoding="utf-8")
    print(f"\nsaved {out}")


if __name__ == "__main__":
    main()
