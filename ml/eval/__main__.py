"""Measure the ML layer.

    python3 -m ml.eval                 # accuracy on simulated scenarios + robustness
    python3 -m ml.eval --failures 5    # also print the first 5 scenarios it got wrong
    python3 -m ml.eval --show 17       # print simulated scenario 17 and what the engine did
"""
from __future__ import annotations

import sys

from ..engine import Engine
from ..link_model import LinkModel
from .generator import generate
from .metrics import forecast_report, grouping_report, ranking_report, robustness_report, run

# Scenarios 0-299 are used when choosing parameters and the model's threshold (validation);
# 1000-1299 are only ever used to check; 2000-2999 train the link model (see ml/train.py).
TUNE = range(0, 300)
HELD_OUT = range(1000, 1300)


def _line(name: str, report: dict) -> str:
    g, d = report["grouping"], report["duplicates"]
    return ("{:<10} scenarios {:>3}  exact {:5.1%}  grouping P {:5.1%} R {:5.1%} F1 {:5.1%}"
            "   duplicates P {:5.1%} R {:5.1%}").format(
        name, report["scenarios"], report["exact_match"], g["precision"], g["recall"], g["f1"],
        d["precision"], d["recall"])


def show(seed: int) -> None:
    scenario = generate(seed)
    state = run(scenario)
    member = {e: i["id"] for i in state["incidents"] for e in i["event_ids"]}
    truth = {e: "+".join(group) for group in scenario["truth"]["incidents"] for e in group}
    for event in scenario["events"]:
        loc = event.get("location", {})
        print("{:<4} {} {:<18} {:<14} {:<8} got {:<8} truth {:<16} {}".format(
            event["id"], event["timestamp"][11:16], event["source"], event["category"],
            loc.get("area", "-"), member[event["id"]], truth[event["id"]], event["title"]))


def main(argv) -> int:
    if "--show" in argv:
        show(int(argv[argv.index("--show") + 1]))
        return 0
    rules = lambda scenario: Engine.from_scenario(scenario, link_model=None)
    held = grouping_report(HELD_OUT)
    model = LinkModel.load()
    print("GROUPING ON SIMULATED SCENARIOS (held-out: never used for training or tuning)")
    if model:
        print(_line("trained", held))
        print(_line("rules", grouping_report(HELD_OUT, rules)))
        print("  trained model: {} from {}, {:,} pairs, threshold {}".format(
            model.meta.get("trained"), model.meta.get("trained_on"), model.meta.get("training_pairs", 0),
            model.threshold))
    else:
        print(_line("rules", held))
        print("  no trained model found (ml/link_model.json); run python3 -m ml.train")
    if "--failures" in argv:
        count = int(argv[argv.index("--failures") + 1])
        for failure in held["failures"][:count]:
            print("  seed {seed}: wrongly joined {wrongly_joined}  missed {missed}".format(**failure))
    rank = ranking_report(HELD_OUT)
    print("\nPRIORITY ORDER ON SIMULATED SCENARIOS (held-out)")
    print("  routine report (severity 1-2) scored above a severe life-safety event: {:.1%} of pairs".format(
        rank["routine_above_severe"]))
    print("  scenarios with a severe life-safety event where something else is ranked first: {:.1%} of {}".format(
        rank["severe_not_first"], rank["scenarios_with_severe"]))
    fc = forecast_report(HELD_OUT)
    print("\nFORECAST ON SIMULATED SCENARIOS (held-out)")
    print("  services warned about before a report on them arrived: {:.1%} of {} foreseeable".format(
        fc["warned_before_report"], fc["foreseeable"]))
    print("  median warning time before the report: {:.1f} minutes".format(fc["median_lead_min"]))
    r = robustness_report()
    print("\nROBUSTNESS ON scenario-1020 ({} runs: shuffled order, +-60 s, +-60 m)".format(r["runs"]))
    print("  order shuffled only: expected answer in {:.1%} of runs".format(r["order_only_ok"]))
    print("  with jitter: clusters {:.1%}  priority {:.1%}  both {:.1%}".format(
        r["clusters_ok"], r["priority_ok"], r["both_ok"]))
    print("  smallest gap between neighbours in the top 5: {} points".format(r["smallest_priority_gap"]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
