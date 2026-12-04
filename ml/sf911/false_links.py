"""Replay real 2024 SF calls through Cloud-9's grouping model and count the links it makes.

    python -m ml.sf911.false_links                  # text as the system reads it today
    python -m ml.sf911.false_links --text same-type # stress test: same call type = identical wording
    python -m ml.sf911.false_links --every 1        # every day of 2024 (slow); default every 7th day

Why links here are (almost all) false: in the SF data every call has its own incident number, and
repeat calls about one occurrence seem to be folded into the first call before they are numbered
(see README, "What the first month showed"). So two separate calls are, as a rule, two separate
incidents, and a link between them is a false merge. The exception is two different calls about one
occurrence, e.g. a fire and a patient from it at the same address minutes apart; those are counted
separately as "could be real" (same spot, minutes apart) and are not called errors.

What is fed to the model, per call: time received, coordinates, category "emergency" (all SF Fire/EMS
calls), the call type as the title, no description and no affected services (SF has none). This runs
the team's code path unchanged: ml.grouping.pair_evidence, the trained ml/link_model.json and its
threshold, then ml.grouping.build_incidents over each day.

Text: SF call types are English, so the team's Hebrew keyword lexicon finds no shared domain and the
text features are 0 (--text lexicon, the default). --text same-type is an upper bound: every pair of
calls with the same call type counts as identical wording (similarity 1), as if an operator always
titled them the same way.
"""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

from ml import config as ml_cfg
from ml.grouping import ServiceGraph, build_incidents, pair_evidence
from ml.link_model import FEATURES, LinkModel

try:                                    # present since the link model read real 911 calls (ml/realcalls.py)
    from ml.grouping import ReportContext
except ImportError:
    ReportContext = None

from . import config

DIST_BANDS = [(0, 150, "0-150 m"), (150, 700, "150-700 m"), (700, 1500, "0.7-1.5 km"), (1500, 1e9, "over 1.5 km")]
TIME_BANDS = [(0, 5, "0-5 min"), (5, 30, "5-30 min"), (30, ml_cfg.TIME_MAX_MIN + 1e-9, "30-120 min")]
COULD_BE_REAL_M, COULD_BE_REAL_MIN = 150, 10


class SameTypeText:
    """Stress test: identical titles (same call type) are identical wording, anything else unrelated."""

    def similarity(self, text_a: str, text_b: str) -> float:
        return 1.0 if text_a == text_b else 0.0


def band(value, bands):
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return "no location"
    for lo, hi, name in bands:
        if lo <= value < hi:
            return name
    return bands[-1][2]


def to_events(part: pd.DataFrame) -> list:
    events = []
    for c in part.itertuples():
        has_loc = not (pd.isna(c.lat) or pd.isna(c.lng))
        events.append({
            "id": str(c.call_number), "timestamp": c.received.to_pydatetime(), "category": "emergency",
            "title": c.call_type, "description": "", "affected_services": [],
            "location": {"lat": float(c.lat), "lng": float(c.lng)} if has_loc else None,
        })
    return events


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--every", type=int, default=7, help="use every Nth day of 2024 (1 = all days)")
    ap.add_argument("--text", choices=["lexicon", "same-type"], default="lexicon")
    ap.add_argument("--model", help="a link model JSON to test instead of ml/link_model.json")
    args = ap.parse_args()

    model = LinkModel.load(args.model) if args.model else LinkModel.load()
    if model is None:
        raise SystemExit(f"{args.model or 'ml/link_model.json'} not found or trained on other features")
    semantic = SameTypeText() if args.text == "same-type" else None    # None = the team's lexicon
    graph = ServiceGraph([], [])

    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet",
                            columns=["call_number", "received", "call_type", "lat", "lng", "split"])
    test = calls[calls["split"] == "test"].sort_values("received")
    days = sorted(test["received"].dt.date.unique())[::args.every]
    test = test[test["received"].dt.date.isin(days)]

    pairs_by = Counter()            # (distance band, time band) -> candidate pairs
    links_by = Counter()            # same, linked
    type_pairs = Counter()
    links, sizes, largest, merged_calls, total_calls = [], Counter(), [], 0, 0
    max_gap = ml_cfg.TIME_MAX_MIN

    for day in days:
        part = test[test["received"].dt.date == day]
        events = to_events(part)
        # The stream around each pair, as the engine keeps it (reports in between, how busy the place
        # was in the hour before). Read by the real-calls feature when the code has one; older code ignores it.
        context = None
        if ReportContext is not None:
            context = ReportContext()
            for e in events:
                context.add(e)
        t = part["received"].to_numpy().astype("datetime64[s]").astype(np.int64) / 60.0
        starts = np.searchsorted(t, t - max_gap, side="left")
        day_links = []
        for j in range(len(events)):
            for i in range(starts[j], j):
                ev = (pair_evidence(events[i], events[j], graph, semantic, context) if context is not None
                      else pair_evidence(events[i], events[j], graph, semantic))
                key = (band(ev["metres"], DIST_BANDS), band(ev["minutes"], TIME_BANDS))
                pairs_by[key] += 1
                p = model.probability(ev)
                if p >= model.threshold:
                    links_by[key] += 1
                    a, b = events[i], events[j]
                    type_pairs[" + ".join(sorted([a["title"], b["title"]]))] += 1
                    day_links.append({"a": a["id"], "b": b["id"], "linked": True})
                    links.append({"day": str(day), "a": a["id"], "b": b["id"], "type_a": a["title"],
                                  "type_b": b["title"], "metres": None if ev["metres"] is None else round(ev["metres"]),
                                  "minutes": round(ev["minutes"], 1), "p": round(p, 3)})
        groups = build_incidents(events, day_links)
        total_calls += len(events)
        for g in groups:
            sizes[len(g)] += 1
            if len(g) > 1:
                merged_calls += len(g)
        largest.append(max(len(g) for g in groups))
        print(f"{day}: {len(events)} calls, {len(day_links)} links, largest incident {largest[-1]}", flush=True)

    n_pairs, n_links = sum(pairs_by.values()), sum(links_by.values())
    could_be_real = [l for l in links if l["metres"] is not None
                     and l["metres"] <= COULD_BE_REAL_M and l["minutes"] <= COULD_BE_REAL_MIN]

    def table(index_of):
        rows = {}
        for (d, m), n in pairs_by.items():
            k = index_of(d, m)
            rows.setdefault(k, [0, 0])
            rows[k][0] += n
            rows[k][1] += links_by.get((d, m), 0)
        return {k: {"pairs": v[0], "linked": v[1], "rate": round(v[1] / v[0], 5) if v[0] else None}
                for k, v in rows.items()}

    result = {
        "what": "real SF calls, 2024 (held-out year), replayed through ml.grouping with ml/link_model.json",
        "text": args.text, "days": len(days), "every_nth_day": args.every,
        "model": {"threshold": model.threshold, "trained_on": model.meta.get("trained_on"),
                  "features": len(FEATURES), "uses_real_calls": "real_calls" in FEATURES},
        "calls": total_calls,
        "candidate_pairs_within_120_min": n_pairs,
        "linked_pairs": n_links,
        "link_rate": round(n_links / n_pairs, 5) if n_pairs else None,
        "linked_could_be_real": {"rule": f"within {COULD_BE_REAL_M} m and {COULD_BE_REAL_MIN} min",
                                 "count": len(could_be_real)},
        "linked_clearly_separate": n_links - len(could_be_real),
        "by_distance": table(lambda d, m: d),
        "by_time": table(lambda d, m: m),
        "by_distance_and_time": {f"{d} | {m}": v for (d, m), v in
                                 ((k, {"pairs": n, "linked": links_by.get(k, 0)}) for k, n in sorted(pairs_by.items()))},
        "incidents": {
            "calls_merged_into_multi_call_incidents": merged_calls,
            "share_of_calls_merged": round(merged_calls / total_calls, 4) if total_calls else None,
            "incident_size_counts": {str(k): v for k, v in sorted(sizes.items())},
            "largest_incident_per_day": {"median": float(np.median(largest)), "max": int(max(largest))},
        },
        "top_linked_call_type_pairs": dict(type_pairs.most_common(10)),
        "examples": sorted(links, key=lambda l: -(l["metres"] or 0))[:5] + could_be_real[:5],
    }
    tag = ("-" + Path(args.model).stem.replace("link_model.", "") if args.model
           else "-realcalls" if "real_calls" in FEATURES else "")
    out = config.ARTIFACT_DIR / f"false-links-{args.text}{tag}.json"
    config.ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k not in ("by_distance_and_time", "examples")},
                     indent=2, ensure_ascii=False))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    main()
