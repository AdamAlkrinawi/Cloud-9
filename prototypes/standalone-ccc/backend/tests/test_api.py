import os

os.environ["CCC_FORCE_MOCK"] = "1"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app, sim  # noqa: E402

client = TestClient(app)


def token(role):
    return {"Authorization": "Bearer " + client.post("/api/auth/demo-login", json={"role": role}).json()["token"]}


def test_requires_auth():
    assert client.get("/api/state").status_code == 401
    assert client.get("/api/state", headers={"Authorization": "Bearer forged.token"}).status_code == 401


def test_login_and_wrong_password():
    assert client.post("/api/auth/login", json={"username": "commander", "password": "nope-nope"}).status_code == 401
    r = client.post("/api/auth/login", json={"username": "commander", "password": "cmd-2026"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "commander"


def test_role_permissions():
    mayor = token("mayor")
    assert client.get("/api/state", headers=mayor).status_code == 200
    assert client.post("/api/sim/control", json={"action": "play"}, headers=mayor).status_code == 403
    assert client.post("/api/redteam/injection", headers=mayor).status_code == 403


def test_input_validation():
    cmd = token("commander")
    bad = {"source": "x; DROP", "severity": 9, "confidence": 2, "raw_text": ""}
    assert client.post("/api/events", json=bad, headers=cmd).status_code == 422


def test_decision_flow_and_audit():
    cmd = token("commander")
    client.post("/api/sim/control", json={"action": "reset"}, headers=cmd)
    for _ in range(15):
        client.post("/api/sim/control", json={"action": "step"}, headers=cmd)
    inc = next(i for i in sim.state["incidents"] if "MUNI-NET" in i["assets"])
    sim_r = client.post("/api/decisions/simulate", json={"incident_id": inc["id"], "option_id": "isolate_ot"}, headers=cmd).json()
    assert sim_r["after"]["risk"]["score"] < sim_r["before"]["risk"]["score"]
    assert client.post("/api/decisions", json={"incident_id": inc["id"], "option_id": "isolate_ot", "rationale": ""}, headers=cmd).status_code == 422
    d = client.post("/api/decisions", json={"incident_id": inc["id"], "option_id": "isolate_ot", "rationale": "עצירת התפשטות"}, headers=cmd).json()
    assert d["id"].startswith("D-")
    a = client.get("/api/audit", headers=cmd).json()
    assert a["verify"]["valid"] and any(e["action"] == "decision.made" for e in a["entries"])


def test_assistant_and_reports():
    cmd = token("commander")
    r = client.post("/api/assistant", json={"question": "מה המצב?"}, headers=cmd).json()
    assert r["mode"] == "mock" and r["answer"]
    assert client.get("/api/reports/sitrep", headers=cmd).json()["simulation"] is True
    assert client.get("/api/reports/aar", headers=cmd).json()["audit"]["valid"]


def test_rate_limit_on_redteam():
    cmd = token("commander")
    codes = [client.post("/api/redteam/false_report", headers=cmd).status_code for _ in range(25)]
    assert 429 in codes
