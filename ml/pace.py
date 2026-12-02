"""How fast reports are coming in, live, against a normal hour for a city this size: the "average time between
calls" the system keeps in real time.

What is normal comes from real calls (ml/call_model.json `timing`, learned from San Francisco's police calls,
2022-2024, see ml/calls):
- reports per hour per 100,000 residents, for each hour of the day: the normal pace for a city of this size;
- the surge test: this many reports in the last 10 minutes would happen by chance less often than `alpha` at the
  normal pace (alpha chosen on 2025 data so that a normal day raises it in about 1 ten-minute window in 1,000);
- the listening window: 90% of the repeat calls about one incident come within `listen_min` of its first call.
  An incident inside its window may still draw calls about the same thing.

It decides nothing. The inference loop (backend/inference.py) runs again as soon as fresh reports come in and
shows this next to each run.
"""
from __future__ import annotations

from datetime import datetime
from typing import List, Optional

from .grouping import parse_time

SURGE_WINDOW_MIN = 10
LAST_GAPS = 10            # the mean gap is over the last this many reports
LISTENING_SHOWN = 12

_TIMING = {}


def timing() -> dict:
    """The learned timing numbers, or {} when the real-calls model is missing."""
    if "t" not in _TIMING:
        from .grouping import real_calls_model
        model = real_calls_model()
        _TIMING["t"] = dict(model.timing) if model is not None else {}
    return _TIMING["t"]


def measure_pace(events: List[dict], incidents: List[dict], now: Optional[datetime], population: Optional[int]) -> dict:
    learned = timing()
    surge_cfg = learned.get("surge") or {}
    listen_min = learned.get("listen_min")
    out = {"reports": len(events), "last_10_min": 0, "mean_gap_s": None, "normal_per_hour": None,
           "normal_gap_s": None, "times_normal": None, "surge": False, "p_value": None,
           "alpha": surge_cfg.get("alpha"), "listen_min": listen_min, "listening": [],
           "learned": bool(learned)}
    if now is None or not events:
        return out
    from .realcalls import poisson_tail

    times = sorted(parse_time(e["timestamp"]) for e in events)
    window = SURGE_WINDOW_MIN * 60
    recent = sum(1 for t in times if 0 <= (now - t).total_seconds() <= window)
    last = times[-LAST_GAPS:]
    gaps = [(b - a).total_seconds() for a, b in zip(last, last[1:])]
    out["last_10_min"] = recent
    out["mean_gap_s"] = round(sum(gaps) / len(gaps), 1) if gaps else None

    per_100k = learned.get("reports_per_100k_by_hour")
    if per_100k and population:
        per_hour = per_100k[now.hour] * population / 100_000
        expected = per_hour * SURGE_WINDOW_MIN / 60
        p = poisson_tail(recent, expected)
        out.update(normal_per_hour=round(per_hour, 1),
                   normal_gap_s=round(3600 / per_hour) if per_hour > 0 else None,
                   times_normal=round(recent / expected, 1) if expected > 0 else None,
                   p_value=float("{:.2g}".format(p)),
                   surge=bool(surge_cfg.get("alpha") is not None and p <= surge_cfg["alpha"]))

    if listen_min is not None:
        at = {e["id"]: parse_time(e["timestamp"]) for e in events}
        rows = []
        for incident in incidents:
            stamps = sorted(at[i] for i in incident["event_ids"] if i in at)
            if not stamps:
                continue
            since_first = (now - stamps[0]).total_seconds() / 60
            if since_first > listen_min:
                continue
            rows.append({"incident_id": incident["id"], "reports": len(stamps),
                         "since_first_min": round(since_first, 1),
                         "since_last_min": round((now - stamps[-1]).total_seconds() / 60, 1),
                         "listen_left_min": round(listen_min - since_first, 1)})
        rows.sort(key=lambda r: r["since_last_min"])
        out["listening"] = rows[:LISTENING_SHOWN]
        out["listening_count"] = len(rows)
    return out
