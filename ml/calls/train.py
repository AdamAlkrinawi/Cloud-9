"""Train the real-calls link model and the timing numbers; save ml/call_model.json.

    python3 -m ml.calls.download && python3 -m ml.calls.prepare && python3 -m ml.calls.train

Needs scikit-learn and numpy (training only; the runtime reads the JSON with the standard library).

- Model: a logistic regression on what is known when the later of two calls comes in: how far apart, how long
  apart, how many reports came in between, how busy that place was in the last hour, whether the earlier call is
  still open, whether both are the same kind of event (ml/realcalls.py, FEATURES).
- Labels: the dispatchers' own marks. A pair is "same incident" when one call was marked a repeat of the other
  (directly or through other repeat calls).
- Split by time: fit on 2022-2024, choose the regularization and the threshold on January-June 2025, test once
  on July-December 2025. "Different incident" pairs were sampled (config.NEGATIVE_KEEP) and are weighted back,
  so probabilities and precision are those of all the pairs the join produced.
- Baselines on the same test pairs: a fixed rule ("same spot, 30 minutes"), the same model with place and time
  only, and the place-and-time part of the link model Cloud-9 had before (learned from simulated scenarios).
"""
from __future__ import annotations

import csv
import json
import math
import sys
from datetime import date

from . import config
from .. import realcalls
from ..realcalls import FAMILY_CATEGORY, FEATURES, features

SF_POPULATION = 827_526        # US Census Bureau, Vintage 2024 estimate, 1 July 2024 (city and county)
PLACE_TIME = ["same_spot", "within_150", "within_500", "log_metres", "log_minutes", "within_10_min", "near_soon"]
VARIANTS = {
    "place and time": PLACE_TIME,
    "+ still open": PLACE_TIME + ["open"],
    "+ same kind": PLACE_TIME + ["open", "same_category"],
    "+ pace of calls": PLACE_TIME + ["log_between", "log_busy"],
}
# The pace of calls is measured and reported, but not shipped in the link decision: on normal days many calls in a
# few minutes are mostly unrelated incidents (it helps there, see `pace_in_bursts`), while in a disaster many calls in
# a few minutes are mostly about the same few sites. San Francisco has almost no disasters to learn that from, so the
# pace is used live instead (ml/pace.py: surge alerts, the inference loop), and the link decision keeps time in minutes.
NOT_SHIPPED = ("log_between", "log_busy")
# real_calls is given to the link model relative to two reports this far and this long apart (so its weight, and
# the link model's intercept, read as "closer or sooner than that")
REFERENCE = {"metres": 500.0, "minutes": 30.0}
# with ~500 same-incident pairs in the validation months, differences in average precision below this are noise
PARSIMONY_AP = 0.01
SURGE_WINDOW_MIN = 10
SURGE_SHARE = 0.001            # in normal operations, about one 10-minute window in a thousand may look like a surge


def load(split: str):
    import numpy as np
    rows, labels, weights, raw = [], [], [], []
    with (config.PREPARED_DIR / "{}.csv".format(split)).open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            same = FAMILY_CATEGORY.get(r["family_a"], "other") == FAMILY_CATEGORY.get(r["family_b"], "other")
            metres, minutes = float(r["metres"]), float(r["minutes"])
            rows.append(features(metres, minutes, int(r["between"]), int(r["busy"]), r["a_open"] == "1", same))
            labels.append(int(r["label"]))
            weights.append(float(r["weight"]))
            raw.append((metres, minutes))
    return np.array(rows), np.array(labels), np.array(weights), raw


def _metrics(y, score, w, threshold=None) -> dict:
    import numpy as np
    from sklearn.metrics import average_precision_score, roc_auc_score
    out = {"auc": round(float(roc_auc_score(y, score, sample_weight=w)), 4),
           "average_precision": round(float(average_precision_score(y, score, sample_weight=w)), 4)}
    if threshold is not None:
        flagged = score >= threshold
        tp = float(np.sum(w[flagged & (y == 1)]))
        fp = float(np.sum(w[flagged & (y == 0)]))
        fn = float(np.sum(w[~flagged & (y == 1)]))
        p = tp / (tp + fp) if tp + fp else 0.0
        r = tp / (tp + fn) if tp + fn else 0.0
        out.update(precision=round(p, 4), recall=round(r, 4), f1=round(2 * p * r / (p + r), 4) if p + r else 0.0)
    return out


def _best_threshold(y, prob, w) -> float:
    import numpy as np
    best = (0.0, 0.5)
    for t in np.unique(np.round(prob, 3)):
        flagged = prob >= t
        tp = float(np.sum(w[flagged & (y == 1)]))
        fp = float(np.sum(w[flagged & (y == 0)]))
        fn = float(np.sum(w[~flagged & (y == 1)]))
        if tp == 0:
            continue
        p, r = tp / (tp + fp), tp / (tp + fn)
        best = max(best, (2 * p * r / (p + r), float(t)))
    return best[1]


def _calibration(y, prob, w, bins=10) -> float:
    import numpy as np
    total, err = float(np.sum(w)), 0.0
    edges = np.quantile(prob, np.linspace(0, 1, bins + 1))
    for lo, hi in zip(edges[:-1], edges[1:]):
        inside = (prob >= lo) & (prob <= hi)
        if np.any(inside):
            ww = w[inside]
            err += float(np.sum(ww)) / total * abs(float(np.average(prob[inside], weights=ww)) -
                                                    float(np.average(y[inside], weights=ww)))
    return round(err, 4)


def _bootstrap(y, scores: dict, w, reps: int = 100, seed: int = config.SEED) -> dict:
    """95% ranges of AUC and average precision for each score, over the same resampled pairs."""
    import numpy as np
    from sklearn.metrics import average_precision_score, roc_auc_score
    rng = np.random.default_rng(seed)
    out = {name: {"auc": [], "average_precision": []} for name in scores}
    for _ in range(reps):
        idx = rng.integers(0, len(y), len(y))
        for name, score in scores.items():
            out[name]["auc"].append(roc_auc_score(y[idx], score[idx], sample_weight=w[idx]))
            out[name]["average_precision"].append(average_precision_score(y[idx], score[idx], sample_weight=w[idx]))
    return {name: {k: [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)]
                   for k, v in m.items()} for name, m in out.items()}


def _pace_in_bursts(x_tr, y_tr, w_tr, x_va, y_va, w_va, variants) -> dict:
    """Validation only: place and time against place, time and pace, on all pairs and on pairs reported in a burst
    (at least twice the normal pace of reports between them)."""
    import numpy as np
    from sklearn.metrics import average_precision_score
    between = FEATURES.index("log_between")
    minutes = FEATURES.index("log_minutes")

    def pace(x):
        return np.expm1(x[:, between]) / np.maximum(np.expm1(x[:, minutes]), 0.5)

    normal = float(np.median(pace(x_tr)))
    burst = pace(x_va) >= 2 * normal
    out = {"normal_reports_per_minute": round(normal, 3), "burst_pairs": int(burst.sum()),
           "burst_same_incident": int(y_va[burst].sum())}
    for name in ("place and time", "+ pace of calls"):
        idx = [FEATURES.index(c) for c in VARIANTS[name]]
        with np.errstate(all="ignore"):
            score = _fit(x_tr[:, idx], y_tr, w_tr, variants[name]["C"]).decision_function(x_va[:, idx])
        out[name] = {"all": variants[name]["average_precision"],
                     "bursts": round(float(average_precision_score(y_va[burst], score[burst], sample_weight=w_va[burst])), 4)}
    return out


def _fit(x, y, w, c):
    from sklearn.linear_model import LogisticRegression
    model = LogisticRegression(C=c, max_iter=5000)
    model.fit(x, y, sample_weight=w)
    return model


# The place-and-time weights of the link model Cloud-9 had before this one (ml/link_model.json at commit 1758253,
# learned on simulated scenarios), kept here so the comparison can always be run again.
PREVIOUS_PLACE_TIME = {"near": 5.9621, "same_area": -0.2123, "far": -2.8592, "recent": 3.1837, "near_recent": 6.5344}


def _previous_place_time(raw):
    """The place-and-time terms of the link model Cloud-9 had before (learned on simulated scenarios)."""
    import numpy as np
    w = PREVIOUS_PLACE_TIME
    out = []
    for metres, minutes in raw:
        near = math.exp(-0.5 * (metres / 150.0) ** 2)
        same_area = math.exp(-0.5 * (metres / 700.0) ** 2)
        recent = math.exp(-minutes / 10.0)
        out.append(w["near"] * near + w["same_area"] * same_area + w["far"] * (1.0 if metres > 1500 else 0.0)
                   + w["recent"] * recent + w["near_recent"] * near * recent)
    return np.array(out)


def _timing(stats: dict) -> dict:
    """How repeat calls arrive, the normal pace per 100,000 residents by hour, from the training years."""
    by_category = {}
    for fam, values in stats["repeat_call_delay_min_by_family"].items():
        by_category.setdefault(FAMILY_CATEGORY.get(fam, "other"), []).append(values)
    per_hour = [0.0] * 24
    counts = [0] * 24
    for key, value in stats["calls_per_hour"].items():
        hour = int(key.split("-")[1])
        per_hour[hour] += value
        counts[hour] += 1
    per_100k = [round(per_hour[h] / max(1, counts[h]) / (SF_POPULATION / 100_000), 3) for h in range(24)]
    return {
        "repeat_delay_min": {k: stats["repeat_call_delay_min"][k] for k in ("p25", "p50", "p75", "p90", "p95")},
        # an incident is expected to draw repeat calls for this long after its first report
        "listen_min": stats["repeat_call_delay_min"]["p90"],
        "repeat_calls_per_incident": stats["calls_per_joined_incident"],
        "reports_per_100k_by_hour": per_100k,
    }


def _surge(train_stats: dict, check_stats: dict, alpha_from: dict) -> dict:
    """The surge test: P(this many reports in 10 minutes | the normal pace for the hour) below `alpha`.
    alpha is chosen on validation so that normal operations flag about SURGE_SHARE of the windows."""
    def expected_by_hour(stats):
        per_hour = [0.0] * 24
        counts = [0] * 24
        for key, value in stats["calls_per_hour"].items():
            hour = int(key.split("-")[1])
            per_hour[hour] += value
            counts[hour] += 1
        return [per_hour[h] / max(1, counts[h]) for h in range(24)]

    expected = expected_by_hour(train_stats)

    def tails(stats):
        out = []
        for i, n in enumerate(stats["ten_minute_counts"]):
            hour = int(((stats["start_epoch"] + 600 * i) // 3600) % 24)
            out.append(realcalls.poisson_tail(n, expected[hour] * SURGE_WINDOW_MIN / 60))
        return sorted(out)

    choose = tails(alpha_from)
    alpha = choose[max(0, int(SURGE_SHARE * len(choose)) - 1)]
    check = tails(check_stats)
    return {"window_min": SURGE_WINDOW_MIN, "alpha": float("{:.3g}".format(alpha)),
            "flagged_share_validation": round(sum(1 for p in choose if p <= alpha) / len(choose), 5),
            "flagged_share_test": round(sum(1 for p in check if p <= alpha) / len(check), 5),
            "windows_test": len(check)}


def main(argv) -> int:
    try:
        import numpy as np
        import sklearn
    except ImportError:
        print("Training needs scikit-learn and numpy:  pip install scikit-learn")
        return 1
    stats = {s: json.loads((config.PREPARED_DIR / "{}-stats.json".format(s)).read_text(encoding="utf-8"))
             for s in ("train", "validation", "test")}
    x_tr, y_tr, w_tr, _ = load("train")
    x_va, y_va, w_va, _ = load("validation")
    x_te, y_te, w_te, raw_te = load("test")
    print("pairs: train {:,} ({:,} same incident), validation {:,} ({:,}), test {:,} ({:,})".format(
        len(y_tr), int(y_tr.sum()), len(y_va), int(y_va.sum()), len(y_te), int(y_te.sum())))

    # 1. which evidence helps, chosen on validation (the test months stay unseen)
    variants = {}
    for name, cols in VARIANTS.items():
        idx = [FEATURES.index(c) for c in cols]
        best = None
        for c in (0.01, 0.1, 1.0, 10.0):
            with np.errstate(all="ignore"):
                model = _fit(x_tr[:, idx], y_tr, w_tr, c)
                score = model.decision_function(x_va[:, idx])
            m = _metrics(y_va, score, w_va)
            if best is None or m["average_precision"] > best[0]["average_precision"]:
                best = (m, c)
        variants[name] = dict(best[0], C=best[1])
        print("  validation, {:<16} AUC {:.3f}  AP {:.3f}  (C={})".format(name, best[0]["auc"],
                                                                       best[0]["average_precision"], best[1]))

    # 2. the evidence that helped most on validation is what ships; the rest get weight 0 (the runtime reads all
    #    FEATURES, so a feature that did not help simply adds nothing). Threshold chosen on validation.
    # the simplest variant within PARSIMONY_AP of the best one on validation (smaller differences are noise here)
    shippable = [name for name in variants if not set(VARIANTS[name]) & set(NOT_SHIPPED)]
    best_ap = max(variants[name]["average_precision"] for name in shippable)
    chosen = min((name for name in shippable if variants[name]["average_precision"] >= best_ap - PARSIMONY_AP),
                 key=lambda name: len(VARIANTS[name]))
    bursts = _pace_in_bursts(x_tr, y_tr, w_tr, x_va, y_va, w_va, variants)
    print("pace in bursts (validation):", bursts)
    cols = VARIANTS[chosen]
    idx = [FEATURES.index(col) for col in cols]
    c = variants[chosen]["C"]
    print("chosen on validation: {} (C={})".format(chosen, c))
    with np.errstate(all="ignore"):
        model = _fit(x_tr[:, idx], y_tr, w_tr, c)
        prob_va = model.predict_proba(x_va[:, idx])[:, 1]
        prob_te = model.predict_proba(x_te[:, idx])[:, 1]
    threshold = _best_threshold(y_va, prob_va, w_va)
    learned = dict(zip(cols, model.coef_[0]))
    weights = {name: round(float(learned.get(name, 0.0)), 4) for name in FEATURES}
    intercept = round(float(model.intercept_[0]), 4)
    own = realcalls.RealCallModel({"weights": weights, "intercept": intercept})
    z = np.array([own.intercept + sum(w * v for w, v in zip(own.weights, row)) for row in x_te])
    if np.max(np.abs(1 / (1 + np.exp(-z)) - prob_te)) > 1e-3:
        print("Saved weights disagree with scikit-learn. Model not saved.")
        return 1

    # 3. the test months, once
    test = dict(_metrics(y_te, prob_te, w_te, threshold), calibration_error=_calibration(y_te, prob_te, w_te),
                # repeat pairs the model expects in the test months, against the ones dispatchers marked
                predicted_vs_marked=round(float(np.sum(prob_te * w_te) / np.sum(y_te * w_te)), 3),
                threshold=round(threshold, 3))
    idx = [FEATURES.index(c) for c in PLACE_TIME]
    with np.errstate(all="ignore"):
        pt = _fit(x_tr[:, idx], y_tr, w_tr, variants["place and time"]["C"])
        pt_va = pt.predict_proba(x_va[:, idx])[:, 1]
        pt_te = pt.predict_proba(x_te[:, idx])[:, 1]
    pidx = [FEATURES.index(c) for c in VARIANTS["+ pace of calls"]]
    with np.errstate(all="ignore"):
        pace_model = _fit(x_tr[:, pidx], y_tr, w_tr, variants["+ pace of calls"]["C"])
        pace_va = pace_model.predict_proba(x_va[:, pidx])[:, 1]
        pace_te = pace_model.predict_proba(x_te[:, pidx])[:, 1]
    rule = np.array([1.0 if metres <= 100 and minutes <= 30 else 0.0 for metres, minutes in raw_te])
    baselines = {
        "same_spot_30_min_rule": _metrics(y_te, rule, w_te, 0.5),
        "place_and_time_only": _metrics(y_te, pt_te, w_te, _best_threshold(y_va, pt_va, w_va)),
        "with_pace_of_calls_not_shipped": _metrics(y_te, pace_te, w_te, _best_threshold(y_va, pace_va, w_va)),
    }
    previous = _previous_place_time(raw_te)
    baselines["previous_link_model_place_time"] = _metrics(y_te, previous, w_te)
    # how much of a difference is noise: the test pairs resampled (with replacement), 100 times
    test["ranges_95"] = _bootstrap(y_te, {"model": prob_te, "with_pace_of_calls_not_shipped": pace_te,
                                         "previous_link_model_place_time": previous}, w_te)
    print("test: {}".format(test))
    for name, m in baselines.items():
        print("  baseline {:<34} {}".format(name, m))

    timing = _timing(stats["train"])
    timing["surge"] = _surge(stats["train"], stats["test"], stats["validation"])
    print("timing:", json.dumps({k: v for k, v in timing.items() if k != "reports_per_100k_by_hour"}))

    realcalls.MODEL_FILE.write_text(json.dumps({
        "model": "logistic regression",
        "features": FEATURES,
        "weights": weights,
        "intercept": intercept,
        "threshold": round(threshold, 3),
        "reference": dict(REFERENCE, logit=round(own.logit(REFERENCE["metres"], REFERENCE["minutes"], 0, 0, True, True), 4)),
        "timing": timing,
        "meta": {
            "source": "San Francisco Law Enforcement Dispatched Calls for Service: Closed (data.sf.gov 2zdj-bwza)",
            "trained_on": "real 911 calls joined by place and time; label = a dispatcher marked one call a repeat of the other",
            "trained": date.today().isoformat(),
            "periods": {"train": list(config.TRAIN), "validation": list(config.VALIDATION), "test": list(config.TEST)},
            "calls": {s: stats[s]["calls"] for s in stats},
            "reports": {s: stats[s]["reports"] for s in stats},
            "pairs": {"train": int(len(y_tr)), "validation": int(len(y_va)), "test": int(len(y_te))},
            "same_incident_pairs": {"train": int(y_tr.sum()), "validation": int(y_va.sum()), "test": int(y_te.sum())},
            "join": {"minutes": config.JOIN_MINUTES, "metres": config.JOIN_METRES, "negative_keep": config.NEGATIVE_KEEP,
                     "joined_pairs_inside_window": {s: [stats[s]["joined_pairs_inside_join_window"], stats[s]["joined_pairs"]]
                                                    for s in stats}},
            "C": c,
            "chosen": chosen,
            "features_used": cols,
            "variants_validation": variants,
            "pace_in_bursts": bursts,
            "not_shipped": list(NOT_SHIPPED),
            "test": test,
            "baselines": baselines,
            "scikit_learn": sklearn.__version__,
            "sf_population": SF_POPULATION,
        },
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("weights:")
    for name, value in sorted(weights.items(), key=lambda kv: -abs(kv[1])):
        print("  {:<14} {:+.3f}".format(name, value))
    print("  {:<14} {:+.3f}".format("(intercept)", intercept))
    print("saved", realcalls.MODEL_FILE.name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
