"""Replay a scenario through the ML layer and compare with its `expected` block.

    python3 -m ml.run_scenario                      # summary
    python3 -m ml.run_scenario --json               # full state as JSON
    python3 -m ml.run_scenario path/to/scenario.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from .engine import Engine

DEFAULT = Path(__file__).resolve().parent.parent / "data" / "scenarios" / "scenario-1020.json"


def replay(path=DEFAULT):
    scenario = json.loads(Path(path).read_text(encoding="utf-8"))
    engine = Engine.from_scenario(scenario)
    state = {}
    for event in sorted(scenario["events"], key=lambda e: e["timestamp"]):
        state = engine.add_event(event)
    return scenario, engine, state


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    scenario, engine, state = replay(args[0] if args else DEFAULT)
    if "--json" in argv:
        print(json.dumps(state, ensure_ascii=False, indent=2))
        return 0

    by_id = {e["id"]: e for e in state["events"]}
    print("PRIORITY")
    for eid in state["priority"]:
        e = by_id[eid]
        c = e["risk"]["components"]
        print("  {:<3} {:5.1f}  crit {:3.0f} life {:3.0f} pop {:3.0f} trend {:3.0f} cert {:3.0f}  conf {:.2f}  {}".format(
            eid, e["risk"]["score"], c["criticality"], c["life_safety"], c["population"],
            c["trend"], c["certainty"], e["confidence"]["value"], e["title"]))
    print("\nINCIDENTS")
    for inc in state["incidents"]:
        print("  {} {}  {}".format(inc["id"], inc["event_ids"], inc["explanation"]))
    print("\nFORECAST (next hour)")
    for item in state["forecast"]:
        print("  [{:>2} min, damage {:.2f}, conf {:.2f}] {}".format(
            item["within_minutes"], item["expected_degradation"], item["confidence"], item["text"]))

    expected = scenario.get("expected")
    if expected:
        got = sorted(sorted(i["event_ids"]) for i in state["incidents"] if not i["standalone"])
        want = sorted(sorted(c["event_ids"]) for c in expected.get("clusters", []))
        alone = sorted(i["event_ids"][0] for i in state["incidents"] if i["standalone"])
        top = state["priority"][:len(expected.get("top_priority_order", []))]
        print("\nCHECK AGAINST expected")
        print("  clusters   {}  got {}".format("OK  " if got == want else "FAIL", got))
        print("  standalone {}  got {}".format(
            "OK  " if alone == sorted(expected.get("standalone", [])) else "FAIL", alone))
        print("  priority   {}  got {}".format(
            "OK  " if top == expected.get("top_priority_order") else "FAIL", top))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
