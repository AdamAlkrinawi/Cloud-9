#!/bin/sh
# Start the Cloud-9 backend on http://localhost:8000 (macOS / Linux).
# Creates the virtual environment and installs dependencies on the first run.
#   ./dev.sh            only this computer can connect
#   ./dev.sh --lan      teammates on the same network can connect to http://<your-ip>:8000
#   ./dev.sh --ui       also build the dashboard and the 3D simulator, so everything is served
#                       from http://localhost:8000 (needs Node.js; for UI work use npm run dev)
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/uvicorn ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r backend/requirements.txt
fi
HOST=127.0.0.1
UI=0
for arg in "$@"; do
  [ "$arg" = "--lan" ] && HOST=0.0.0.0
  [ "$arg" = "--ui" ] && UI=1
done
if [ "$UI" = 1 ]; then
  (cd frontend && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run build)
  echo "Dashboard: http://localhost:8000   3D simulator: http://localhost:8000/simulator.html"
else
  echo "Dashboard and 3D simulator: cd frontend && npm install && npm run dev  ->  http://localhost:5173"
fi
echo "API docs: http://localhost:8000/docs   Cyber-attack pages: http://localhost:8000/simulations/"
echo "Load the demo scenario: curl -X POST \"http://localhost:8000/scenario/start?speed=20\""
if curl -s -m 1 http://localhost:11434/api/tags >/dev/null 2>&1; then
  echo "Local AI: Ollama is running (model: ${CLOUD9_LLM_MODEL:-the first installed of gemma4:e2b, gemma4:latest})"
else
  echo "Local AI: Ollama is not running, the briefing will be the fallback (install: ollama pull gemma4:e2b)"
fi
exec .venv/bin/uvicorn backend.main:app --reload --host "$HOST" --port 8000
