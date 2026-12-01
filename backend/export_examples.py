"""Write real API responses to docs/examples/, so people and AI agents can see the exact
shapes without running the server.

    .venv/bin/python -m backend.export_examples

Run it again whenever a response changes. The language model is off here, so the files are the
same on every machine; `briefing-ai.json` and `advice-ai.json` are recorded from a real run of
the local model (python -m backend.export_examples --record-ai, with Ollama running).
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

os.environ["CLOUD9_AI"] = "off"     # the files must not depend on a model; --record-ai calls it directly
os.environ["CLOUD9_RADIO_SIM"] = "off"   # no simulated radio: the messages below are sent by hand

from fastapi.testclient import TestClient

from .main import app, store

OUT = Path(__file__).resolve().parent.parent / "docs" / "examples"


def write(name: str, data) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("wrote docs/examples/" + name)


def main() -> None:
    client = TestClient(app)
    events = sorted(store.scenario["events"], key=lambda e: e["timestamp"])

    client.post("/scenario/reset")
    write("event-request.json", events[0])
    write("event-response.json", client.post("/events", json=events[0]).json())
    with client.websocket_connect("/live") as socket:
        socket.receive_json()
        client.post("/events", json=events[1])
        write("live-message.json", socket.receive_json())

    client.post("/scenario/start", params={"speed": 0})
    write("state.json", client.get("/state").json())
    write("briefing-fallback.json", client.get("/briefing").json())
    cyber = next(i["id"] for i in client.get("/clusters").json() if "E2" in i["event_ids"])
    write("advice-procedures.json", client.get("/incidents/{}/advice".format(cyber)).json())
    if "--record-ai" in sys.argv:
        record_ai(client, cyber)
    action = {"actions": [{"type": "backup", "service_id": "svc-water-pump-d"}]}
    write("what-if-request.json", action)
    write("what-if-response.json", client.post("/what-if", json=action).json())

    suggestion = next(s for s in client.get("/tasks/suggested").json() if s["action"])
    approve = {"suggestion_id": suggestion["id"], "resource_id": suggestion["suggested_resource_id"]}
    write("task-approve-request.json", approve)
    task = client.post("/tasks", json=approve).json()
    write("task-response.json", task)
    client.patch("/tasks/" + task["id"], json={"status": "done"})
    write("state-after-task-done.json", client.get("/state").json())

    # the earthquake, as the 3D simulator sends it: switch city, then the reports one by one
    client.post("/scenario/reset", params={"scenario_id": "scenario-quake"})
    quake = client.get("/scenarios/scenario-quake").json()
    for event in sorted(quake["events"], key=lambda e: e["timestamp"]):
        client.post("/events", json=event)
    write("state-quake.json", client.get("/state").json())
    write("briefing-quake-fallback.json", client.get("/briefing").json())

    # units in the field: the rescue company is sent, says on the radio it is on its way, then that it arrived
    client.post("/tasks", json={"suggestion_id": "rescue-collapse:INC-Q2", "resource_id": "res-rescue-hfc"})
    client.post("/tasks", json={"suggestion_id": "mass-casualty:INC-Q9", "resource_id": "res-mda-2"})
    radio = {"text": "פלוגת חילוץ — פיקוד העורף: קיבלנו. יוצאים אל שכונה ב׳, זמן הגעה משוער 5 דקות.", "source": "radio"}
    write("field-report-request.json", radio)
    write("field-report-response.json", client.post("/field-reports", json=radio).json())
    client.post("/field-reports", json={"text": "צוות מד״א 2: הגענו לסורוקה, מתחילים לטפל.", "source": "radio"})
    client.post("/field-reports", json={"text": "הגענו, יש פה הרבה עשן", "source": "radio"})   # which unit? not said
    write("state-quake-field.json", client.get("/state").json())
    write("arrival-request.json", {"confirmed": True})
    client.post("/scenario/reset", params={"scenario_id": "scenario-1020"})


def record_ai(client, incident_id: str) -> None:
    """Save what the local model really writes for this state (needs Ollama running)."""
    from ai.advice import build_advice
    from ai.briefing import build_briefing
    state = client.get("/state").json()
    write("briefing-ai.json", build_briefing(state))
    write("advice-ai.json", build_advice(state, incident_id))


if __name__ == "__main__":
    main()
