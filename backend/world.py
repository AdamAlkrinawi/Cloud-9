"""The simulated world's clock. Part of the simulation (like the scenario replay and RadioSim), not of the product.

In the demo the world runs faster than real time (`speed`, set by POST /scenario/start). The simulation stamps
what it sends (radio messages, unit positions) with this clock, the way a real radio log or tracking device
stamps its messages. The product never computes the time itself: it shows the time of the latest information it
received (backend/store.py `latest`).
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta
from typing import Optional

DEFAULT_SPEED = 20.0


class WorldClock:
    def __init__(self, speed: float = DEFAULT_SPEED):
        self.speed = speed
        self._base: Optional[tuple] = None          # (world time, monotonic seconds then)

    def reset(self) -> None:
        self._base = None

    def follow(self, at: str) -> None:
        """Something happened in the world at `at` (a report): the clock is at least there."""
        moment = datetime.fromisoformat(at)
        now = self.now()
        if now is None or moment > now:
            self._base = (moment, time.monotonic())

    def now(self) -> Optional[datetime]:
        if self._base is None:
            return None
        at, then = self._base
        return at + timedelta(seconds=(time.monotonic() - then) * self.speed)

    def now_iso(self) -> Optional[str]:
        now = self.now()
        return now.isoformat(timespec="seconds") if now else None
