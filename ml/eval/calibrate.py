"""Choose the parameters of the hand-written grouping rules (the fallback scorer) by trying
many combinations on simulated scenarios. The trained model is tuned by ml/train.py instead.

    python3 -m ml.eval.calibrate            # random search, prints the best combinations
    python3 -m ml.eval.calibrate --samples 400

A combination is only eligible if the hand-written scenario (scenario-1020) still gives its
expected clusters, also when its timestamps and locations are jittered. Among the eligible
ones, the best is the one with the highest pairwise F1 on the tuning scenarios. The winner
is then checked once on held-out scenarios that the search never saw.

The search does not write anything: copy the chosen values into ml/config.py by hand.
"""
from __future__ import annotations

import random
import sys

from .. import config as cfg
from ..engine import Engine
from .__main__ import HELD_OUT
from .metrics import grouping_report, robustness_report

SPACE = {
    "GEO_SIGMA_M": [100.0, 150.0, 200.0, 250.0, 300.0, 400.0],
    "W_GEO": [0.7, 0.8, 0.9],
    "W_SEMANTIC": [0.5, 0.6, 0.7],
    "LINK_THRESHOLD": [0.45, 0.5, 0.55, 0.6],
    "LOCAL_REACH_M": [300.0, 500.0, 800.0, 1000.0],
    "TIME_FULL_MIN": [5.0, 10.0, 15.0],
    "TIME_HALFLIFE_MIN": [5.0, 10.0, 20.0],
}
SEARCH_SEEDS = range(0, 150)


def RULES(scenario):
    """The search tunes the hand-written rules, so the trained model is switched off."""
    return Engine.from_scenario(scenario, link_model=None)


def apply(params: dict) -> None:
    for key, value in params.items():
        setattr(cfg, key, value)


def current() -> dict:
    return {key: getattr(cfg, key) for key in SPACE}


def evaluate(params: dict) -> dict:
    apply(params)
    robust = robustness_report(runs=40, seed=1, engine_factory=RULES)
    report = grouping_report(SEARCH_SEEDS, RULES)
    return {"params": params, "f1": report["grouping"]["f1"], "precision": report["grouping"]["precision"],
            "recall": report["grouping"]["recall"], "exact": report["exact_match"],
            "eligible": robust["clusters_ok"] == 1.0}


def main(argv) -> int:
    samples = int(argv[argv.index("--samples") + 1]) if "--samples" in argv else 250
    rng = random.Random(7)
    start = current()
    tried, results = set(), [dict(evaluate(start), label="current")]
    while len(results) <= samples:
        params = {key: rng.choice(values) for key, values in SPACE.items()}
        key = tuple(sorted(params.items()))
        if key in tried:
            continue
        tried.add(key)
        results.append(evaluate(params))
    eligible = sorted((r for r in results if r["eligible"]), key=lambda r: (-r["f1"], -r["exact"]))
    print("tried {} combinations, {} keep scenario-1020 correct under jitter".format(len(results), len(eligible)))
    print("current: F1 {:.1%}  P {:.1%}  R {:.1%}  exact {:.1%}".format(
        results[0]["f1"], results[0]["precision"], results[0]["recall"], results[0]["exact"]))
    for r in eligible[:8]:
        print("  F1 {:.1%}  P {:.1%}  R {:.1%}  exact {:.1%}  {}".format(
            r["f1"], r["precision"], r["recall"], r["exact"], r["params"]))
    if eligible:
        apply(eligible[0]["params"])
        held = grouping_report(HELD_OUT, RULES)
        print("best on held-out: F1 {:.1%}  P {:.1%}  R {:.1%}  exact {:.1%}".format(
            held["grouping"]["f1"], held["grouping"]["precision"], held["grouping"]["recall"],
            held["exact_match"]))
    apply(start)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
