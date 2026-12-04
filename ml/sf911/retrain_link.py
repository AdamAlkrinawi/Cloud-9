"""Retrain the team's link model with real negatives from SF 911 calls next to the generated pairs.

    python -m ml.sf911.retrain_link        # writes ml/sf911/_artifacts/link_model.real-negatives.json

Everything the team's ml/train.py does stays the same: the 14 features (ml/link_model.py), logistic
regression with C=1.0, the generated training pairs (seeds 2000-2999), and the threshold rule (best
grouping F1 on validation seeds 0-299, with scenario-1020 still correct under jitter). The only change:
real pairs of SF calls are added as negatives ("not the same incident").

Which real pairs, and why:
- 2019-2022 only. 2023 is used to report, and 2024 is the replay test in false_links.py.
- Every 7th day; pairs received within 120 minutes of each other (the team's TIME_MAX_MIN).
- Left out: pairs within 150 m and 10 minutes. SF folds repeat calls about one occurrence into one call,
  but we cannot be sure every such pair is two occurrences, so only labels we trust are used.
- Kept: a sample of pairs up to 700 m apart (the hard cases), and a smaller sample of pairs farther apart.
- Wording: calls of the same type count as identical wording (as in false_links.py --text same-type),
  because Hebrew reports of the same kind share domain words. So the model sees that matching wording
  alone does not make two local events hundreds of metres apart one incident.

It does not touch ml/link_model.json. Needs scikit-learn and pandas (training only).
"""
from __future__ import annotations

import argparse
import json
import math
from datetime import date

import numpy as np
import pandas as pd

from ml import config as ml_cfg
from ml.engine import Engine
from ml.eval.__main__ import HELD_OUT, TUNE
from ml.eval.metrics import grouping_report, robustness_report
from ml.grouping import ServiceGraph, pair_evidence
from ml.link_model import FEATURES, LinkModel, features
from ml.train import TRAIN, labelled_pairs

from . import config
from .false_links import SameTypeText, to_events
from .prepare import haversine_m

AMBIGUOUS_M, AMBIGUOUS_MIN = 150, 10
HARD_M = 700
OUT = config.ARTIFACT_DIR / "link_model.real-negatives.json"


def real_pairs(split: str, every: int, hard_keep: float, far_keep: float, keep_ambiguous: bool, seed: int):
    """pair_evidence for real SF call pairs of one split, sampled as described above."""
    rng = np.random.default_rng(seed)
    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet",
                            columns=["call_number", "received", "call_type", "lat", "lng", "split"])
    part_all = calls[calls["split"] == split].sort_values("received")
    dates = part_all["received"].dt.date
    days = sorted(dates.unique())[::every]
    graph, sem = ServiceGraph([], []), SameTypeText()
    out = []
    for day in days:
        part = part_all[dates == day]
        events = to_events(part)
        t = part["received"].to_numpy().astype("datetime64[s]").astype(np.int64) / 60.0
        lat, lng = part["lat"].to_numpy(float), part["lng"].to_numpy(float)
        starts = np.searchsorted(t, t - ml_cfg.TIME_MAX_MIN, side="left")
        for j in range(len(events)):
            if starts[j] == j:
                continue
            idx = np.arange(starts[j], j)
            d = haversine_m(lat[idx], lng[idx], lat[j], lng[j])
            dt = t[j] - t[idx]
            ambiguous = (d <= AMBIGUOUS_M) & (dt <= AMBIGUOUS_MIN)
            near = (d <= HARD_M) & (keep_ambiguous | ~ambiguous)
            r = rng.random(len(idx))
            take = (near & (r < hard_keep)) | ((d > HARD_M) & (r < far_keep))   # NaN distance: never taken
            for i in idx[take]:
                ev = pair_evidence(events[i], events[j], graph, sem)
                ev["_ambiguous"] = bool(d[i - starts[j]] <= AMBIGUOUS_M and dt[i - starts[j]] <= AMBIGUOUS_MIN)
                out.append(ev)
    return out, len(days)


def real_link_counts(model: LinkModel, evs: list) -> dict:
    p = np.array([model.probability(ev) for ev in evs])
    amb = np.array([ev["_ambiguous"] for ev in evs])
    metres = np.array([ev["metres"] for ev in evs], dtype=float)
    linked = p >= model.threshold
    return {"pairs": len(evs), "linked": int(linked.sum()),
            "linked_within_150m_10min": int((linked & amb).sum()),
            "linked_150_700m": int((linked & (metres > AMBIGUOUS_M) & (metres <= HARD_M)).sum()),
            "linked_beyond_700m": int((linked & (metres > HARD_M)).sum())}


def summary(report: dict) -> dict:
    g = report["grouping"]
    return {"precision": round(g["precision"], 4), "recall": round(g["recall"], 4),
            "f1": round(g["f1"], 4), "exact_match": round(report["exact_match"], 4)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--every", type=int, default=7)
    ap.add_argument("--hard-keep", type=float, default=0.1, help="share of real pairs within 700 m kept")
    ap.add_argument("--far-keep", type=float, default=0.002, help="share of real pairs beyond 700 m kept")
    args = ap.parse_args()
    import sklearn
    from sklearn.linear_model import LogisticRegression

    print("generated pairs (ml.train.labelled_pairs, seeds 2000-2999) ...", flush=True)
    x_gen, y_gen = labelled_pairs(TRAIN)
    print(f"  {len(y_gen):,} pairs, {sum(y_gen):,} same-incident", flush=True)

    print("real SF negatives, 2019-2022 ...", flush=True)
    real_train, n_days = real_pairs("train", args.every, args.hard_keep, args.far_keep, False, seed=1)
    x_real = [features(ev) for ev in real_train]
    print(f"  {len(x_real):,} pairs from {n_days} days", flush=True)

    x = np.array(x_gen + x_real)
    y = np.array(y_gen + [0] * len(x_real))
    clf = LogisticRegression(C=1.0, max_iter=5000)
    with np.errstate(all="ignore"):
        clf.fit(x, y)
    weights = {n: round(float(w), 4) for n, w in zip(FEATURES, clf.coef_[0])}
    intercept = round(float(clf.intercept_[0]), 4)
    if not all(math.isfinite(v) for v in list(weights.values()) + [intercept]):
        raise SystemExit("non-finite weights; nothing saved")

    old = LinkModel.load()
    print("real SF pairs within 700 m, 2023 (all of them, every 7th day) ...", flush=True)
    real_val, _ = real_pairs("val", args.every, 1.0, 0.0, True, seed=2)

    # Threshold: the team's rule, unchanged. 2023 real links are printed for each, not used to choose.
    best = None
    for step in range(6, 19):
        thr = step / 20
        m = LinkModel(weights, intercept, thr)
        factory = lambda s, m=m: Engine.from_scenario(s, link_model=m)
        if robustness_report(runs=60, seed=1, engine_factory=factory)["clusters_ok"] < 1.0:
            print(f"  threshold {thr:.2f}: scenario-1020 breaks under jitter, skipped", flush=True)
            continue
        rep = grouping_report(TUNE, factory)
        real = real_link_counts(m, real_val)
        print(f"  threshold {thr:.2f}: validation F1 {rep['grouping']['f1']:.1%}  exact {rep['exact_match']:.1%}"
              f"  | 2023 real links {real['linked']} ({real['linked_150_700m']} at 150-700 m)", flush=True)
        key = (round(rep["grouping"]["f1"], 4), rep["exact_match"], -abs(thr - 0.5))
        if best is None or key > best[0]:
            best = (key, thr, rep)
    if best is None:
        raise SystemExit("no threshold keeps scenario-1020 correct; nothing saved")
    _, thr, validation = best
    new = LinkModel(weights, intercept, thr)

    print("held-out generated scenarios (seeds 1000-1299), old vs new ...", flush=True)
    test_new = grouping_report(HELD_OUT, lambda s: Engine.from_scenario(s, link_model=new))
    test_old = grouping_report(HELD_OUT, lambda s: Engine.from_scenario(s, link_model=old))
    robust = robustness_report(runs=200, engine_factory=lambda s: Engine.from_scenario(s, link_model=new))

    comparison = {
        "generated_test_seeds_1000_1299": {"old": summary(test_old), "new": summary(test_new)},
        "real_2023_pairs_within_700m_same_type_wording": {"old": real_link_counts(old, real_val),
                                                          "new": real_link_counts(new, real_val)},
        "scenario_1020_correct_under_jitter_new": robust["both_ok"],
        "threshold": {"old": old.threshold, "new": thr},
        "weights": {"old": dict(zip(FEATURES, [round(w, 3) for w in old.weights])), "new": weights},
        "intercept": {"old": round(old.intercept, 3), "new": intercept},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "model": "logistic regression", "features": FEATURES, "weights": weights,
        "intercept": intercept, "threshold": thr,
        "meta": {
            "trained_on": "simulated scenarios (ml/eval/generator.py), seeds {}-{}, plus real negatives: "
                          "{:,} pairs of SF 911 calls 2019-2022 (ml/sf911/retrain_link.py)".format(
                              TRAIN[0], TRAIN[-1], len(x_real)),
            "training_pairs": int(len(y)), "same_incident_pairs": int(sum(y_gen)),
            "real_negative_pairs": len(x_real),
            "real_negative_rule": "every {}th day, within 120 min, not within 150 m and 10 min; "
                                  "{:.0%} of pairs within 700 m, {:.1%} beyond; same call type = same wording".format(
                                      args.every, args.hard_keep, args.far_keep),
            "trained": date.today().isoformat(), "scikit_learn": sklearn.__version__,
            "validation": summary(validation), "test": summary(test_new),
            "scenario_1020_correct_under_jitter": robust["both_ok"],
            "comparison": comparison,
        },
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in comparison.items() if k not in ("weights", "intercept")}, indent=2))
    print("weights (old -> new):")
    for n in FEATURES:
        print(f"  {n:<16} {comparison['weights']['old'][n]:+7.2f} -> {weights[n]:+7.2f}")
    print(f"  {'(intercept)':<16} {comparison['intercept']['old']:+7.2f} -> {intercept:+7.2f}")
    print(f"saved {OUT}")


if __name__ == "__main__":
    main()
