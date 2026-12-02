"""Train the link model and save it to ml/link_model.json.

    python3 -m ml.train

Needs scikit-learn and numpy (only for training; using the model needs neither).

What is trained: a logistic regression that reads the evidence about a pair of events
(distance, service dependency, text similarity, time gap) and outputs the probability that
the two belong to the same incident.

What it is trained on: pairs of reports from simulated scenarios (ml/eval/generator.py),
where we know which reports belong together. One of its features, `real_calls`, is not from the
simulator: it is what a model trained on real 911 calls says about the pair's place and time
(ml/realcalls.py, `python3 -m ml.calls.train`, run that first). The simulator still decides how
much services and wording weigh, which no real data labels.
Three separate sets of scenarios are used:
    training    seeds 2000-2999   fit the weights
    validation  seeds 0-299       choose the decision threshold
    test        seeds 1000-1299   reported once, never used for any choice
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date

from .engine import Engine
from .eval.__main__ import HELD_OUT, TUNE
from .eval.generator import generate
from .eval.metrics import grouping_report, robustness_report
from .grouping import ReportContext, ServiceGraph, pair_evidence, real_calls_model
from .link_model import FEATURES, MODEL_FILE, LinkModel, features
from . import config as cfg

TRAIN = range(2000, 3000)


def labelled_pairs(seeds):
    """Feature rows and labels (1 = same incident) for every pair of events in the scenarios.

    Reports arrive one by one, as in the engine: each new report is paired with the ones before it, with the
    stream as it was then (how many came in between, how busy the place was)."""
    rows, labels = [], []
    for seed in seeds:
        scenario = generate(seed)
        graph = ServiceGraph(scenario["services"], scenario["dependencies"])
        incident = {e: i for i, group in enumerate(scenario["truth"]["incidents"]) for e in group}
        context = ReportContext()
        seen = []
        for b in scenario["events"]:
            context.add(b)
            for a in seen:
                ev = pair_evidence(a, b, graph, context=context)
                if ev["minutes"] > cfg.TIME_MAX_MIN:
                    continue
                rows.append(features(ev))
                labels.append(1 if incident[a["id"]] == incident[b["id"]] else 0)
            seen.append(b)
    return rows, labels


def main(argv) -> int:
    try:
        import numpy as np
        import sklearn
        from sklearn.linear_model import LogisticRegression
        from sklearn.metrics import roc_auc_score
    except ImportError:
        print("Training needs scikit-learn and numpy:  pip install scikit-learn")
        return 1

    if real_calls_model() is None:
        print("The real-calls model is missing (ml/call_model.json): python3 -m ml.calls.train first.")
        return 1
    x_train, y_train = labelled_pairs(TRAIN)
    x_test, y_test = labelled_pairs(HELD_OUT)
    classifier = LogisticRegression(C=1.0, max_iter=5000)
    # numpy 2.0 on Apple Silicon prints false "divide by zero in matmul" warnings here.
    # They are silenced, and the result is checked below instead of trusted.
    with np.errstate(all="ignore"):
        classifier.fit(np.array(x_train), np.array(y_train))
        auc = float(roc_auc_score(y_test, classifier.predict_proba(np.array(x_test))[:, 1]))
    weights = {name: round(float(w), 4) for name, w in zip(FEATURES, classifier.coef_[0])}
    intercept = round(float(classifier.intercept_[0]), 4)
    if not all(math.isfinite(v) for v in list(weights.values()) + [intercept]):
        print("Training produced non-finite weights. Model not saved.")
        return 1
    # the same predictions, recomputed without numpy, must agree with scikit-learn
    own = LinkModel(weights, intercept, 0.5)
    z = [own.intercept + sum(w * x for w, x in zip(own.weights, row)) for row in x_test]
    with np.errstate(all="ignore"):
        predicted = classifier.predict(np.array(x_test))
    agree = sum((value > 0) == bool(p) for value, p in zip(z, predicted))
    if agree < 0.999 * len(z):
        print("Saved weights disagree with scikit-learn on {} test pairs. Model not saved.".format(len(z) - agree))
        return 1
    print("trained on {:,} pairs ({:,} same-incident) from {} simulated scenarios".format(
        len(y_train), sum(y_train), len(TRAIN)))
    print("test pairs: {:,}   ROC AUC {:.4f}".format(len(y_test), auc))

    # The threshold is chosen on what we actually care about: the incidents that come out
    # after linked pairs are merged, not the pairs one by one.
    best = None
    for step in range(6, 19):
        threshold = step / 20
        model = LinkModel(weights, intercept, threshold)
        factory = lambda scenario, m=model: Engine.from_scenario(scenario, link_model=m)
        if robustness_report(runs=60, seed=1, engine_factory=factory)["clusters_ok"] < 1.0:
            continue        # must keep the hand-written scenario correct, also under jitter
        report = grouping_report(TUNE, factory)
        key = (round(report["grouping"]["f1"], 4), report["exact_match"], -abs(threshold - 0.5))
        print("  threshold {:.2f}: validation F1 {:.1%}  exact {:.1%}".format(
            threshold, report["grouping"]["f1"], report["exact_match"]))
        if best is None or key > best[0]:
            best = (key, threshold, report)
    if best is None:
        print("No threshold keeps scenario-1020 correct. Model not saved.")
        return 1
    _, threshold, validation = best

    model = LinkModel(weights, intercept, threshold)
    trained = lambda scenario: Engine.from_scenario(scenario, link_model=model)
    rules = lambda scenario: Engine.from_scenario(scenario, link_model=None)
    test, test_rules = grouping_report(HELD_OUT, trained), grouping_report(HELD_OUT, rules)
    robust = robustness_report(runs=200, engine_factory=trained)

    def summary(report):
        g = report["grouping"]
        return {"precision": round(g["precision"], 4), "recall": round(g["recall"], 4),
                "f1": round(g["f1"], 4), "exact_match": round(report["exact_match"], 4)}

    MODEL_FILE.write_text(json.dumps({
        "model": "logistic regression",
        "features": FEATURES,
        "weights": weights,
        "intercept": intercept,
        "threshold": threshold,
        "meta": {
            "trained_on": "simulated scenarios (ml/eval/generator.py), seeds {}-{}".format(TRAIN[0], TRAIN[-1]),
            "real_calls_from": "real 911 calls (ml/call_model.json): the real_calls feature",
            "training_pairs": len(y_train),
            "same_incident_pairs": int(sum(y_train)),
            "trained": date.today().isoformat(),
            "scikit_learn": sklearn.__version__,
            "validation": summary(validation),
            "test": summary(test),
            "test_rules_baseline": summary(test_rules),
            "test_pair_auc": round(auc, 4),
            "scenario_1020_correct_under_jitter": robust["both_ok"],
        },
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("\nchosen threshold {:.2f}".format(threshold))
    print("test, trained model: {}".format(summary(test)))
    print("test, rules:         {}".format(summary(test_rules)))
    print("scenario-1020 correct under jitter: {:.1%} of 200 runs".format(robust["both_ok"]))
    print("weights:")
    for name, value in sorted(weights.items(), key=lambda kv: -abs(kv[1])):
        print("  {:<16} {:+.2f}".format(name, value))
    print("  {:<16} {:+.2f}".format("(intercept)", intercept))
    print("saved " + str(MODEL_FILE.name))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
