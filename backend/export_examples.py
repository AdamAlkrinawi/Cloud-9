"""Write real API responses to docs/examples/, so people and AI agents can see the exact
shapes without running the server.

    .venv/bin/python -m backend.export_examples

Run it again whenever a response changes.
"""
from __future__ import annotations

import json
from pathlib import Path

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
    client.post("/scenario/reset")


if __name__ == "__main__":
    main()
