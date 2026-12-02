#!/usr/bin/env bash
# One command: installs what's missing, builds the UI, runs the server on http://localhost:8000
set -e
cd "$(dirname "$0")"
PY=${PYTHON:-python3}
if [ ! -x .venv/bin/python ]; then
  echo "▶ creating Python venv"; $PY -m venv .venv
fi
.venv/bin/pip install -q -r backend/requirements.txt
if [ ! -d frontend/node_modules ]; then
  echo "▶ installing UI packages"; (cd frontend && npm install --no-audit --no-fund)
fi
if [ ! -f frontend/dist/index.html ] || [ -n "$(find frontend/src -newer frontend/dist/index.html -print -quit)" ]; then
  echo "▶ building UI"; (cd frontend && npx vite build >/dev/null)
fi
echo "▶ Crisis Command Center (SIMULATION) → http://localhost:${PORT:-8000}"
[ -z "$ANTHROPIC_API_KEY" ] && echo "  (no ANTHROPIC_API_KEY: assistant runs in Mock mode)"
cd backend && exec ../.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT:-8000}"
