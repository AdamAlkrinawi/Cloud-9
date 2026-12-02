# Instructions for AI coding agents

Read [docs/integration.md](docs/integration.md) before writing any code. It is the contract between the sub-teams.

## Rules

1. **There is one server: `backend/` (FastAPI, port 8000). Do not create another backend, API server or mock server.** If you need a new endpoint, add it to `backend/main.py`.
2. **There is one state object:** what `GET /state` returns and what `WS /live` pushes. Read from it. Do not recompute scores, clusters or forecasts elsewhere.
3. **There is one event schema:** `data/schema/event.schema.json`. Do not add or rename event fields without a decision in `docs/decisions.md`.
4. Correlation, risk score and the cascade forecast live in `ml/`. Call them through the backend; do not reimplement them.
5. The AI is `ai/briefing.py` (`build_briefing(state)`), `ai/advice.py` (`build_advice(state, incident_id)`), `ai/field.py` (classifies radio messages from units: which unit, on its way or arrived) and the procedures database `ai/knowledge.py`. It runs on a small local model (Ollama, `gemma4:e2b`, the first installed of `PREFERRED_MODELS` in `ai/briefing.py`), in the background (`backend/assistant.py`), served at `GET /briefing` and `GET /incidents/{id}/advice`. Without the model both still answer (fallback briefing, procedures' own steps). The model only words things: every number and id is checked against the state.
6. **Do not invent sample data or response shapes.** Real responses for the demo scenario are in `docs/examples/` (`state.json`, `briefing-fallback.json`, ...). Use them for development without a server.
7. The system only suggests tasks (`suggested_tasks`). A task exists only after the commander approves it: one task with `POST /tasks`, or all of them by turning on the "שליחה אוטומטית" switch (`POST /auto-forward`, state `auto_forward`, off at the start; tasks it sends say `auto: true`, D32). Do not make anything act without one of those approvals.
8. Do not rename or remove existing fields in the state object. Adding a field is fine; then run `.venv/bin/python -m backend.export_examples` and update `docs/integration.md`.
9. Secrets go in `.env` only, never in git.

## Where things are

| Folder | Owner | Contains |
|---|---|---|
| `backend/` | backend | FastAPI app (`main.py`), in-memory state (`store.py`), task rules (`playbook.json`), fallback briefing (`briefing.py`), API tests |
| `ml/` | ml | grouping (trained link model + rule fallback; its place-and-time evidence also learned from real 911 calls, `ml/calls/`), the live pace of reports (`ml/pace.py`), scoring, danger learned from real 911 calls (`ml/triage/`), cascade forecast, what-if, evaluation (`ml/eval/`), training (`ml/train.py`, `ml/triage/train.py`); runs on the standard library only. How it works and what is learned from what: `ml/HOW_IT_WORKS.md` |
| `ai/` | ai | `briefing.py` (briefing by the local model), `advice.py` (options per incident), `knowledge.py` + `knowledge_base/` (procedures database, SQLite full-text) |
| `frontend/` | frontend | React command console (`index.html`, reads `WS /live`: full-screen map, one decision card, the pipeline rail) and the 3D earthquake simulator (`simulator.html`, three.js, sends `POST /events`) |
| `data/` | data | event schema, demo scenarios (`scenario-1020`, `scenario-quake`, `scenario-missiles`: its reports are written by the 3D simulator from what happens in it), cyber-attack pages (`simulations/`), the real Beer Sheva map builder (`maps/fetch_beersheva.py`, OpenStreetMap, ODbL: always show "© OpenStreetMap contributors") |
| `docs/` | everyone | `integration.md` (the contract), `examples/` (real API responses), `decisions.md`, `event-schema.md` |

## Run

```bash
./dev.sh                                                     # first run creates .venv and installs
curl -X POST "http://localhost:8000/scenario/start?speed=20" # in another terminal: load the demo
cd frontend && npm install && npm run dev                    # dashboard :5173, 3D simulator :5173/simulator.html
ollama pull gemma4:e2b                                       # optional, once: the local AI, small and fast (~4.6 GB)
```

Without the script (or on Windows, with `.venv\Scripts\` instead of `.venv/bin/`):

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```

API docs with schemas: http://localhost:8000/docs

## What each team builds

- **frontend:** connect to `ws://localhost:8000/live`; every message is `{type: "state", reason, state}` with the full state. Render it. Send user actions with `POST /tasks`, `PATCH /tasks/{id}`, `POST /what-if`.
- **ai:** `build_briefing(state)` and `build_advice(state, incident_id)` exist (local model). Improve the wording, the prompts and the procedures in `ai/knowledge_base/playbooks/` (one markdown file per kind of event); keep the output fields of `docs/examples/briefing-ai.json` and `advice-ai.json`. Take numbers and event ids from the state; do not compute or invent them.
- **data:** send events to `POST /events` (one per call, following the schema), or add scenario files to `data/scenarios/` and start them with `POST /scenario/start?scenario_id=...`. The 3D simulator switches city with `POST /scenario/reset?scenario_id=...` and posts the scenario's events itself.
- **backend / ml:** endpoints in `backend/main.py`, state in `backend/store.py`, the inference loop (every fresh report runs the ML again, `state.inference`) in `backend/inference.py`, task rules in `backend/playbook.json`, scoring numbers in `ml/config.py`. The link between events is scored by a trained model, `ml/link_model.json`: do not edit it by hand, retrain with `python3 -m ml.train` (needs scikit-learn; after `python3 -m ml.calls.train` when the real-calls model changes) and check with `python3 -m ml.eval`.

## Tests (run before every pull request)

```bash
python3 -m unittest discover -s ml/tests -t .
python3 -m unittest discover -s ai/tests -t .
.venv/bin/python -m unittest discover -s backend/tests -t .
cd frontend && npm run build
```

## Git

- Never commit or push to `main`. Work on your team's branch: `team/backend`, `team/ml`, `team/ai`, `team/frontend`, `team/data`.
- Stay inside your team's folder. Changing a shared file (`data/schema/`, `docs/`, the state object) needs a heads-up to the other teams.
- Open a pull request to `main` when something works, and pull `main` into your branch after other teams merge.
