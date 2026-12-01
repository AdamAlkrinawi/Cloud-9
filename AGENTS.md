# Instructions for AI coding agents

Read [docs/integration.md](docs/integration.md) before writing any code. It is the contract between the sub-teams.

## Rules

1. **There is one server: `backend/` (FastAPI, port 8000). Do not create another backend, API server or mock server.** If you need a new endpoint, add it to `backend/main.py`.
2. **There is one state object:** what `GET /state` returns and what `WS /live` pushes. Read from it. Do not recompute scores, clusters or forecasts elsewhere.
3. **There is one event schema:** `data/schema/event.schema.json`. Do not add or rename event fields without a decision in `docs/decisions.md`.
4. Correlation, risk score and the cascade forecast live in `ml/`. Call them through the backend; do not reimplement them.
5. The AI briefing is one function, `build_briefing(state) -> dict` in `ai/briefing.py`. The backend serves it at `GET /briefing`.
6. Do not rename or remove existing fields in the state object. Adding a field is fine.
7. Secrets go in `.env` only, never in git.

## Where things are

| Folder | Owner | Contains |
|---|---|---|
| `backend/` | backend | FastAPI app (`main.py`), in-memory state (`store.py`), API tests |
| `ml/` | ml | grouping, scoring, cascade forecast, what-if; standard library only |
| `ai/` | ai | `briefing.py` (LLM briefing built from the state object) |
| `frontend/` | frontend | React + Leaflet dashboard; reads `WS /live` |
| `data/` | data | event schema, demo scenarios |
| `docs/` | everyone | `integration.md` (the contract), `decisions.md`, `event-schema.md` |

## Run

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
curl -X POST "http://localhost:8000/scenario/start?speed=20"
```

API docs with schemas: http://localhost:8000/docs

## Tests (run before every pull request)

```bash
python3 -m unittest discover -s ml/tests -t .
.venv/bin/python -m unittest discover -s backend/tests -t .
```

## Git

- Never commit or push to `main`. Work on your team's branch: `team/backend`, `team/ml`, `team/ai`, `team/frontend`, `team/data`.
- Stay inside your team's folder. Changing a shared file (`data/schema/`, `docs/`, the state object) needs a heads-up to the other teams.
- Open a pull request to `main` when something works, and pull `main` into your branch after other teams merge.
