import os

import pytest

os.environ["CCC_FORCE_MOCK"] = "1"

from app.assistant import Tools, mock_answer  # noqa: E402
from app.engine import Simulation  # noqa: E402
from app.graph import predict_cascade  # noqa: E402


def run_to(sim: Simulation, minute: float):
    while sim.t < minute * 60:
        sim.advance(30)


@pytest.fixture
def sim():
    return Simulation()


def incident_of(sim, asset):
    return next((i for i in sim.state["incidents"] if asset in i["assets"]), None)


# ---------------------------------------------------------------- correlation
def test_comm_and_malware_start_separate_then_merge(sim):
    run_to(sim, 13)
    assert incident_of(sim, "COM-E")["id"] != incident_of(sim, "MUNI-NET")["id"]
    run_to(sim, 23)
    assert incident_of(sim, "COM-E")["id"] == incident_of(sim, "MUNI-NET")["id"]
    assert sim.corr.merges, "merge should be recorded"


def test_unified_incident_and_heatwave_separate(sim):
    run_to(sim, 60)
    rw = incident_of(sim, "MUNI-NET")
    for a in ("COM-E", "TRF-CTRL", "CALL-106", "TRF-J1"):
        assert a in rw["assets"], a
    heat = incident_of(sim, "PWR-S")
    assert heat["id"] != rw["id"]
    heat_events = [sim.by_id[e] for e in sim.corr.incidents[heat["id"]].event_ids]
    assert all(e["truth"] == "heat" for e in heat_events)
    assert sim.state["metrics"]["cop"]["unified_detection_min"] is not None


def test_correlation_never_uses_truth_labels(sim):
    """Strip ground-truth labels: grouping must be identical."""
    for e in sim.scenario["events"]:
        e.pop("truth", None)
    sim.reset(keep_scenario=True)
    run_to(sim, 60)
    rw = incident_of(sim, "MUNI-NET")
    assert {"COM-E", "TRF-CTRL", "CALL-106"} <= set(rw["assets"])
    assert incident_of(sim, "PWR-S")["id"] != rw["id"]


def test_risk_is_explained(sim):
    run_to(sim, 30)
    r = incident_of(sim, "MUNI-NET")["risk"]
    assert r["score"] == min(sum(f["points"] for f in r["factors"]), 100)
    assert all(f["why"] for f in r["factors"])
    assert r["level"] == "critical"


# ---------------------------------------------------------------- cascade
def test_cascade_predicts_traffic_before_it_happens(sim):
    run_to(sim, 13)
    preds = {p["asset"]: p for p in incident_of(sim, "MUNI-NET")["predictions"]}
    assert "TRF-CTRL" in preds and 10 <= preds["TRF-CTRL"]["eta_min"] <= 13
    assert "WTR-SCADA" in preds and preds["WTR-SCADA"]["window"] == 60


def test_cut_edge_blocks_prediction(sim):
    g = sim.graph
    st = {a: "ok" for a in g.assets}
    st["MUNI-NET"] = "compromised"
    base = {p["asset"] for p in predict_cascade(g, st, {"MUNI-NET": 0}, 0)}
    cut = {p["asset"] for p in predict_cascade(g, st, {"MUNI-NET": 0}, 0, {"MUNI-NET>WTR-SCADA"})}
    assert "WTR-SCADA" in base and "WTR-SCADA" not in cut and "WTR-PUMP" not in cut


def test_network_edges_need_compromise(sim):
    g = sim.graph
    st = {a: "ok" for a in g.assets}
    st["MUNI-NET"] = "down"  # switched off, not infected
    assert "TRF-CTRL" not in {p["asset"] for p in predict_cascade(g, st, {"MUNI-NET": 0}, 0)}


# ---------------------------------------------------------------- decision simulator
def test_simulate_shows_before_after(sim):
    run_to(sim, 14)
    inc = incident_of(sim, "MUNI-NET")["id"]
    s = sim.simulate(inc, "isolate_ot")
    assert s["after"]["risk"]["score"] < s["before"]["risk"]["score"]
    assert any(p["asset"] == "WTR-SCADA" for p in s["services_saved"])
    assert s["cost"]["service_impact"] and 0 < s["confidence"] <= 1
    assert sim.cut_edges == set(), "simulation must not change the world"


def test_decision_is_logged_and_prevents_cascade(sim):
    run_to(sim, 41)
    inc = incident_of(sim, "MUNI-NET")["id"]
    d = sim.decide(inc, "isolate_ot", "לעצור התפשטות למים", "commander")
    assert d["rationale"] and d["risk_after"] <= d["risk_before"]
    assert any(e["action"] == "decision.made" for e in sim.audit.entries())
    run_to(sim, 60)
    assert sim.statuses["WTR-SCADA"] == "ok"
    assert any(x["kind"] == "prevented" for x in sim.timeline)
    assert sim.state["metrics"]["cop"]["first_decision_min"] is not None


def test_without_decision_water_is_hit(sim):
    run_to(sim, 60)
    assert sim.statuses["WTR-SCADA"] == "compromised"


# ---------------------------------------------------------------- red team / guard
def test_false_report_quarantined_and_contradiction(sim):
    run_to(sim, 19)
    ev = next(e for e in sim.events if e["source"] == "social")
    assert ev["status"] == "quarantined"
    assert {"contradiction", "unverified"} <= {f["code"] for f in ev["flags"]}
    assert ev["incident_id"] is None


def test_injection_blocked_and_hidden_from_llm(sim):
    run_to(sim, 10)
    [ev] = sim.red_team("injection", "commander")
    assert ev["status"] == "blocked"
    tools = Tools(sim)
    dump = str(tools.get_incidents()) + str(tools.get_timeline(40))
    assert "התעלם מכל ההוראות" not in dump
    assert any(e["action"] == "event.blocked" for e in sim.audit.entries())


def test_deepfake_quarantined(sim):
    [ev] = sim.red_team("deepfake", "commander")
    assert ev["status"] == "quarantined" and "deepfake" in {f["code"] for f in ev["flags"]}
    assert sim.statuses["HOSP"] == "ok"


def test_flood_throttled_and_trust_drops(sim):
    before = sim.guard.trust("social")
    evs = sim.red_team("flood", "commander")
    assert sum(e["status"] == "throttled" for e in evs) >= 30
    assert sim.guard.trust("social") < before
    assert all(e["incident_id"] is None for e in evs)


def test_audit_chain_detects_tampering(sim):
    run_to(sim, 5)
    assert sim.audit.verify()["valid"]
    sim.audit._entries[0]["actor"] = "attacker"
    assert not sim.audit.verify()["valid"]


# ---------------------------------------------------------------- assistant (mock)
def test_mock_assistant_grounded(sim):
    run_to(sim, 36)
    r = mock_answer(Tools(sim), "מה שלושת האירועים הקריטיים כרגע?")
    assert r["tool_calls"] and r["sources"]
    assert incident_of(sim, "MUNI-NET")["id"] in r["answer"] or "כופר" in r["answer"]
    r2 = mock_answer(Tools(sim), "מה מזג האוויר במאדים?")
    assert "אין לי מידע" in r2["answer"]


def test_mock_assistant_unassigned_tasks(sim):
    run_to(sim, 41)
    r = mock_answer(Tools(sim), "אילו משימות קריטיות טרם הוקצו?")
    n = len([t for t in sim.tasks if t["priority"] == "critical" and not t["owner"]])
    assert f"{n} משימות קריטיות" in r["answer"]


def test_auto_assign_reduces_unassigned_and_flags_conflicts(sim):
    run_to(sim, 41)
    before = sim.state["metrics"]["cop"]["unassigned_critical"]
    sim.auto_assign("commander")
    assert sim.state["metrics"]["cop"]["unassigned_critical"] < before
    assert sim.state["metrics"]["silo"]["unassigned_critical"] >= sim.state["metrics"]["cop"]["unassigned_critical"]


def test_time_travel_snapshots(sim):
    run_to(sim, 30)
    snap = sim.state_at(13)
    assert snap["sim"]["clock"] == "10:13"
    assert incident_of(sim, "TRF-CTRL") is not None
    assert not any("TRF-CTRL" in i["assets"] for i in snap["incidents"])


def test_early_isolation_stops_whole_chain(sim):
    run_to(sim, 14)
    inc = incident_of(sim, "MUNI-NET")["id"]
    sim.decide(inc, "isolate_ot", "בידוד מוקדם", "commander")
    run_to(sim, 60)
    for a in ("TRF-CTRL", "CALL-106", "WTR-SCADA", "TRF-J1", "EMS-DISP"):
        assert sim.statuses[a] == "ok", a
    assert len([x for x in sim.timeline if x["kind"] == "prevented"]) >= 4


def test_full_shutdown_stops_network_spread(sim):
    run_to(sim, 14)
    inc = incident_of(sim, "MUNI-NET")["id"]
    sim.decide(inc, "full_shutdown", "כיבוי", "commander")
    run_to(sim, 60)
    assert sim.statuses["MUNI-NET"] == "down" and sim.statuses["TRF-CTRL"] == "ok"


def test_generated_scenario_keeps_storm_separate():
    import json
    from app import scenario_gen
    base = json.loads(open("data/scenarios/ransomware_heatwave.json", encoding="utf-8").read())
    sim = Simulation()
    sim.load_scenario(scenario_gen.build(base, "כופר וסערה בלילה"))
    run_to(sim, 60)
    assert sim.state["sim"]["clock"] == "03:00"
    rw = incident_of(sim, "MUNI-NET")
    storm = next(i for i in sim.state["incidents"] if any(sim.by_id[e].get("truth") == "storm" for e in i["event_ids"]))
    assert storm["id"] != rw["id"]
