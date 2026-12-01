"""FastAPI app: REST + WebSocket. Serves the built React UI from frontend/dist."""
from __future__ import annotations

import asyncio
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import assistant, auth, reports, scenario_gen
from .audit import AuditLog
from .engine import Simulation

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "frontend" / "dist"
TICK_S = 0.25
DEMO = os.environ.get("CCC_DEMO", "1") == "1"

audit_log = AuditLog(ROOT / "backend" / "runtime" / "audit.jsonl")
sim = Simulation(audit=audit_log)
limiter = auth.RateLimiter()
clients: set[WebSocket] = set()


async def broadcast():
    if not clients:
        return
    msg = json.dumps({"type": "state", "state": sim.state}, ensure_ascii=False)
    dead = []
    for ws in list(clients):
        try:
            await ws.send_text(msg)
        except Exception:
            dead.append(ws)
    for ws in dead:
        clients.discard(ws)


async def ticker():
    n = 0
    while True:
        await asyncio.sleep(TICK_S)
        n += 1
        if sim.running:
            sim.advance(TICK_S * sim.speed)
        if sim.running or n % 8 == 0:
            await broadcast()


@asynccontextmanager
async def lifespan(_app):
    task = asyncio.create_task(ticker())
    yield
    task.cancel()


app = FastAPI(title="Unified Crisis Command Center (Simulation)", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security(request: Request, call_next):
    if int(request.headers.get("content-length") or 0) > 64_000:
        return JSONResponse({"detail": "בקשה גדולה מדי"}, status_code=413)
    ip = request.client.host if request.client else "?"
    if request.url.path.startswith("/api/") and not limiter.allow(f"ip:{ip}", 600):
        return JSONResponse({"detail": "יותר מדי בקשות – נסה שוב בעוד דקה"}, status_code=429)
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:"
    return resp


# ------------------------------------------------------------------ auth helpers
def current_user(request: Request) -> dict:
    h = request.headers.get("authorization", "")
    user = auth.read_token(h[7:] if h.lower().startswith("bearer ") else None)
    if not user:
        raise HTTPException(401, "נדרשת התחברות")
    return user


def need(perm: str, limit: int | None = None):
    def dep(user: dict = Depends(current_user)) -> dict:
        if perm not in user["perms"]:
            audit_log.append(user["username"], "authz.denied", {"perm": perm}, sim.clock())
            raise HTTPException(403, f"לתפקיד {user['role_name']} אין הרשאה לפעולה זו")
        if limit and not limiter.allow(f"{user['username']}:{perm}", limit):
            raise HTTPException(429, "חרגת ממגבלת הקצב לפעולה זו")
        return user
    return dep


# ------------------------------------------------------------------ models (input validation)
class LoginIn(BaseModel):
    username: str = Field(min_length=2, max_length=32, pattern=r"^[a-z_]+$")
    password: str = Field(min_length=4, max_length=128)


class DemoLoginIn(BaseModel):
    role: Literal["commander", "mayor", "police", "fire", "it", "observer"]


class ControlIn(BaseModel):
    action: Literal["play", "pause", "reset", "speed", "step"]
    speed: float | None = Field(default=None, ge=1, le=120)


class LocationIn(BaseModel):
    x: float = Field(ge=0, le=1000)
    y: float = Field(ge=0, le=640)
    label: str = Field(default="", max_length=80)


class EventIn(BaseModel):
    source: str = Field(min_length=2, max_length=32, pattern=r"^[a-z0-9_]+$")
    asset: str | None = Field(default=None, max_length=32, pattern=r"^[A-Z0-9\-]+$")
    severity: int = Field(ge=1, le=5)
    confidence: float = Field(ge=0, le=1)
    raw_text: str = Field(min_length=3, max_length=1000)
    location: LocationIn | None = None
    indicators: dict[str, str] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list, max_length=8)

    @field_validator("raw_text")
    @classmethod
    def strip_ctrl(cls, v: str) -> str:
        return "".join(ch for ch in v if ch.isprintable() or ch in "\n\t").strip()

    @field_validator("indicators")
    @classmethod
    def small(cls, v: dict) -> dict:
        if len(v) > 6 or any(len(k) > 16 or len(x) > 128 for k, x in v.items()):
            raise ValueError("indicators too large")
        return v


class DecisionIn(BaseModel):
    incident_id: str = Field(pattern=r"^INC-\d{3}$")
    option_id: str = Field(pattern=r"^[a-z_]{2,40}$")
    rationale: str = Field(default="", max_length=500)


class AssignIn(BaseModel):
    team: str = Field(pattern=r"^[A-Z]{2,12}$")


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    mode: Literal["auto", "mock", "claude"] = "auto"


class GenIn(BaseModel):
    text: str = Field(min_length=3, max_length=500)


# ------------------------------------------------------------------ routes
@app.get("/api/health")
def health():
    return {"ok": True, "simulation": True, "assistant": "claude" if assistant.claude_available() else "mock", "demo_login": DEMO}


@app.post("/api/auth/login")
def login(body: LoginIn, request: Request):
    ip = request.client.host if request.client else "?"
    if not limiter.allow(f"login:{ip}", 10):
        raise HTTPException(429, "יותר מדי ניסיונות התחברות")
    u = auth.verify_password(body.username, body.password)
    audit_log.append(body.username, "auth.login" if u else "auth.failed", {"ip": ip}, sim.clock())
    if not u:
        raise HTTPException(401, "שם משתמש או סיסמה שגויים")
    return {"token": auth.issue_token(u), "user": auth.read_token(auth.issue_token(u))}


@app.post("/api/auth/demo-login")
def demo_login(body: DemoLoginIn):
    if not DEMO:
        raise HTTPException(404)
    u = auth.verify_password(body.role, auth.DEMO_PASSWORDS[body.role])
    tok = auth.issue_token(u)
    audit_log.append(u["username"], "auth.demo_login", {}, sim.clock())
    return {"token": tok, "user": auth.read_token(tok)}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return user


@app.get("/api/city")
def city(user: dict = Depends(need("view"))):
    g = sim.graph
    return {"name": g.raw["name"], "map": g.raw["map"], "districts": g.raw["districts"], "sectors": g.sectors,
            "assets": list(g.assets.values()), "edges": [{"key": e.key, "from": e.src, "to": e.dst, "kind": e.kind, "delay": e.delay, "prob": e.prob, "label": e.label} for e in g.edges],
            "sources": sim.scenario["sources"], "teams": sim.scenario["teams"], "roles": {k: v["name"] for k, v in auth.ROLES.items()}}


@app.get("/api/state")
def state(user: dict = Depends(need("view"))):
    return sim.state


@app.get("/api/state/at")
def state_at(minute: int, user: dict = Depends(need("view"))):
    snap = sim.state_at(max(0, min(minute, 600)))
    if not snap:
        raise HTTPException(404, "אין נתונים לנקודת זמן זו")
    return snap


@app.post("/api/sim/control")
async def control(body: ControlIn, user: dict = Depends(need("control", 120))):
    if body.action == "play":
        if sim.t >= sim.duration_s:
            sim.reset(user["username"])
        sim.running = True
    elif body.action == "pause":
        sim.running = False
    elif body.action == "reset":
        sim.reset(user["username"])
    elif body.action == "speed" and body.speed:
        sim.speed = body.speed
    elif body.action == "step":
        sim.advance(60)
    audit_log.append(user["username"], f"sim.{body.action}", {"speed": body.speed}, sim.clock())
    sim.compute()
    await broadcast()
    return sim.state["sim"]


@app.post("/api/events")
async def inject(body: EventIn, user: dict = Depends(need("inject", 30))):
    raw = body.model_dump()
    if raw["location"] is None:
        raw.pop("location")
    ev = sim.ingest(raw, origin="manual", actor=user["username"])
    audit_log.append(user["username"], "event.inject", {"event": ev["id"], "status": ev["status"]}, sim.clock())
    sim.compute()
    await broadcast()
    return sim._public(ev)


@app.post("/api/redteam/{kind}")
async def redteam(kind: Literal["false_report", "deepfake", "injection", "flood"], user: dict = Depends(need("redteam", 20))):
    evs = sim.red_team(kind, user["username"])
    await broadcast()
    statuses = {}
    for e in evs:
        statuses[e["status"]] = statuses.get(e["status"], 0) + 1
    return {"kind": kind, "count": len(evs), "statuses": statuses, "first": sim._public(evs[0])}


@app.post("/api/decisions/simulate")
def simulate(body: DecisionIn, user: dict = Depends(need("view", 120))):
    try:
        return sim.simulate(body.incident_id, body.option_id)
    except ValueError as e:
        raise HTTPException(404, str(e))


@app.post("/api/decisions")
async def decide(body: DecisionIn, user: dict = Depends(need("decide", 30))):
    if not body.rationale.strip():
        raise HTTPException(422, "יש לתעד נימוק להחלטה")
    try:
        d = sim.decide(body.incident_id, body.option_id, body.rationale.strip(), user["username"])
    except ValueError as e:
        raise HTTPException(404, str(e))
    await broadcast()
    return d


@app.post("/api/tasks/auto-assign")
async def auto_assign(user: dict = Depends(need("assign", 30))):
    r = sim.auto_assign(user["username"])
    await broadcast()
    return r


@app.post("/api/tasks/{task_id}/assign")
async def assign(task_id: str, body: AssignIn, user: dict = Depends(need("assign", 60))):
    try:
        r = sim.assign(task_id, body.team, user["username"])
    except ValueError as e:
        raise HTTPException(404, str(e))
    await broadcast()
    return r


@app.post("/api/tasks/{task_id}/done")
async def task_done(task_id: str, user: dict = Depends(need("assign", 60))):
    try:
        sim.complete_task(task_id, user["username"])
    except ValueError as e:
        raise HTTPException(404, str(e))
    await broadcast()
    return {"ok": True}


@app.post("/api/assistant")
async def ask(body: AskIn, user: dict = Depends(need("assistant", 20))):
    audit_log.append(user["username"], "assistant.ask", {"question": body.question[:200], "mode": body.mode}, sim.clock())
    res = await asyncio.to_thread(assistant.answer, sim, body.question, body.mode)
    audit_log.append("assistant", "assistant.answer", {"mode": res["mode"], "tools": [c["tool"] for c in res["tool_calls"]], "fallback": res.get("fallback_reason")}, sim.clock())
    return res


@app.get("/api/reports/sitrep")
def get_sitrep(user: dict = Depends(need("report"))):
    audit_log.append(user["username"], "report.sitrep", {}, sim.clock())
    return reports.sitrep(sim)


@app.get("/api/reports/aar")
def get_aar(user: dict = Depends(need("report"))):
    audit_log.append(user["username"], "report.aar", {}, sim.clock())
    return reports.aar(sim)


@app.get("/api/audit")
def get_audit(limit: int = 200, user: dict = Depends(need("audit"))):
    return {"entries": audit_log.entries(min(max(limit, 1), 1000)), "verify": audit_log.verify()}


@app.post("/api/scenario/generate")
async def generate(body: GenIn, user: dict = Depends(need("control", 10))):
    base = json.loads(Path(sim.scenario_path).read_text(encoding="utf-8"))
    sc = await asyncio.to_thread(scenario_gen.build, base, body.text)
    sim.load_scenario(sc)
    audit_log.append(user["username"], "scenario.generate", {"text": body.text[:200], "plan": sc["_plan"]}, sim.clock())
    await broadcast()
    return {"name": sc["name"], "plan": sc["_plan"], "events": len(sc["events"])}


@app.post("/api/scenario/default")
async def default_scenario(user: dict = Depends(need("control", 10))):
    sim.reset(user["username"])
    await broadcast()
    return {"name": sim.scenario["name"]}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    user = auth.read_token(ws.query_params.get("token"))
    await ws.accept()
    if not user:
        await ws.close(code=4401)
        return
    clients.add(ws)
    try:
        await ws.send_text(json.dumps({"type": "state", "state": sim.state}, ensure_ascii=False))
        while True:
            await ws.receive_text()  # keepalive only; commands go through authenticated REST
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)


# ------------------------------------------------------------------ static UI
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = DIST / path
        if path and f.is_file() and DIST in f.resolve().parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
