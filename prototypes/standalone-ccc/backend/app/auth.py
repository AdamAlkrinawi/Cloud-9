"""Authentication (demo users, PBKDF2 hashes, HMAC-signed expiring tokens), role permissions
and a sliding-window rate limiter."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from collections import defaultdict, deque

def _load_secret() -> bytes:
    """Stable across restarts (so a demo survives a server restart); override with CCC_SECRET."""
    if os.environ.get("CCC_SECRET"):
        return os.environ["CCC_SECRET"].encode()
    from pathlib import Path
    f = Path(__file__).resolve().parent.parent / "runtime" / "secret.key"
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists():
        f.write_bytes(secrets.token_bytes(32))
        os.chmod(f, 0o600)
    return f.read_bytes()


SECRET = _load_secret()
TOKEN_TTL = 8 * 3600

ROLES = {
    "commander": {"name": "מנהל אירוע", "perms": {"view", "control", "decide", "assign", "inject", "redteam", "assistant", "report", "audit"}},
    "mayor": {"name": "ראש העיר", "perms": {"view", "assistant", "report"}},
    "police": {"name": "משטרה", "perms": {"view", "assign", "assistant"}},
    "fire": {"name": "כיבוי והצלה", "perms": {"view", "assign", "assistant"}},
    "it": {"name": "IT וסייבר", "perms": {"view", "assign", "assistant", "audit"}},
    "observer": {"name": "צופה", "perms": {"view"}},
}

# Demo credentials (synthetic). Passwords are stored only as salted PBKDF2 hashes.
_DEMO = {"commander": "cmd-2026", "mayor": "mayor-2026", "police": "police-2026", "fire": "fire-2026", "it": "it-2026", "observer": "view-2026"}


def _hash(pw: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 120_000).hex()


USERS: dict[str, dict] = {}
for _u, _pw in _DEMO.items():
    _salt = secrets.token_bytes(16)
    USERS[_u] = {"username": _u, "role": _u, "salt": _salt, "hash": _hash(_pw, _salt), "display": ROLES[_u]["name"]}
DEMO_PASSWORDS = dict(_DEMO)  # exposed only through the demo-login endpoint when CCC_DEMO=1


def verify_password(username: str, password: str) -> dict | None:
    u = USERS.get(username)
    if not u:
        _hash(password, b"x" * 16)  # constant-ish time
        return None
    return u if hmac.compare_digest(_hash(password, u["salt"]), u["hash"]) else None


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def issue_token(user: dict) -> str:
    body = _b64(json.dumps({"u": user["username"], "r": user["role"], "exp": int(time.time()) + TOKEN_TTL}).encode())
    sig = _b64(hmac.new(SECRET, body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def read_token(token: str | None) -> dict | None:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    exp_sig = _b64(hmac.new(SECRET, body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, exp_sig):
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except ValueError:
        return None
    if data.get("exp", 0) < time.time() or data.get("u") not in USERS:
        return None
    return {"username": data["u"], "role": data["r"], "role_name": ROLES[data["r"]]["name"], "perms": sorted(ROLES[data["r"]]["perms"])}


class RateLimiter:
    def __init__(self):
        self.hits: dict[str, deque] = defaultdict(deque)

    def allow(self, key: str, limit: int, window_s: float = 60) -> bool:
        now = time.monotonic()
        q = self.hits[key]
        while q and now - q[0] > window_s:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True
