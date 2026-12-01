#!/bin/sh
# Start the Cloud-9 backend on http://localhost:8000 (macOS / Linux).
# Creates the virtual environment and installs dependencies on the first run.
#   ./dev.sh            only this computer can connect
#   ./dev.sh --lan      teammates on the same network can connect to http://<your-ip>:8000
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/uvicorn ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r backend/requirements.txt
fi
HOST=127.0.0.1
[ "$1" = "--lan" ] && HOST=0.0.0.0
echo "API docs: http://localhost:8000/docs"
echo "Load the demo scenario: curl -X POST \"http://localhost:8000/scenario/start?speed=20\""
echo "Dashboard and 3D simulator: cd frontend && npm install && npm run dev  ->  http://localhost:5173"
if curl -s -m 1 http://localhost:11434/api/tags >/dev/null 2>&1; then
  echo "Local AI: Ollama is running (model: ${CLOUD9_LLM_MODEL:-gemma4:latest})"
else
  echo "Local AI: Ollama is not running, the briefing will be the fallback (install: ollama pull gemma4)"
fi
exec .venv/bin/uvicorn backend.main:app --reload --host "$HOST" --port 8000
