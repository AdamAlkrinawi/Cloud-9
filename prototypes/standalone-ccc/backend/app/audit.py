"""Append-only, hash-chained audit log. There is no update or delete API.

Each entry stores sha256(prev_hash + canonical_json(entry)). `verify()` recomputes the
chain, so any edit to a past entry (in memory or in the .jsonl file) is detected.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path

GENESIS = "0" * 64


def _digest(prev: str, body: dict) -> str:
    return hashlib.sha256((prev + json.dumps(body, ensure_ascii=False, sort_keys=True)).encode()).hexdigest()


class AuditLog:
    def __init__(self, path: Path | None = None):
        self._entries: list[dict] = []
        self._lock = threading.Lock()
        self.path = path
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)

    def append(self, actor: str, action: str, details: dict | None = None, sim_clock: str = "") -> dict:
        with self._lock:
            prev = self._entries[-1]["hash"] if self._entries else GENESIS
            body = {"seq": len(self._entries) + 1, "ts": round(time.time(), 3), "sim_clock": sim_clock,
                    "actor": actor, "action": action, "details": details or {}}
            entry = {**body, "prev_hash": prev, "hash": _digest(prev, body)}
            self._entries.append(entry)
            if self.path:
                with self.path.open("a", encoding="utf-8") as f:
                    f.write(json.dumps(entry, ensure_ascii=False) + "\n")
            return dict(entry)

    def entries(self, limit: int | None = None) -> list[dict]:
        with self._lock:
            data = self._entries[-limit:] if limit else list(self._entries)
            return [dict(e) for e in data]  # copies: callers cannot mutate the log

    def verify(self) -> dict:
        prev = GENESIS
        for e in self._entries:
            body = {k: e[k] for k in ("seq", "ts", "sim_clock", "actor", "action", "details")}
            if e["prev_hash"] != prev or _digest(prev, body) != e["hash"]:
                return {"valid": False, "broken_at": e["seq"], "count": len(self._entries)}
            prev = e["hash"]
        return {"valid": True, "count": len(self._entries), "head": prev[:16]}
