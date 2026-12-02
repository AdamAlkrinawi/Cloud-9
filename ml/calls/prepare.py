"""Join every 911 call with the calls before it, by place and time, and label each pair from the
dispatchers' own marks: "this call repeats that call" (`dup_cad_number`) = one incident.

    python3 -m ml.calls.prepare

Reads _data/raw/YYYY-MM.csv, writes for each split (train, validation, test):
    _data/prepared/<split>.csv          one row per candidate pair, with what was known when the later call came in
    _data/prepared/<split>-stats.json   how calls arrive: the delays of repeat calls, calls per hour, 10-minute counts

Standard library only. Everything a pair row holds is known at the moment the later call is received:
how far apart, how long apart, how many calls came in between, how busy that place was in the last hour,
whether the earlier call was still open. Nothing that is decided later (final call type, disposition).
"""
from __future__ import annotations

import bisect
import csv
import json
import math
import random
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone
from typing import Dict, List, Optional

from . import config
from .download import months

FIELDS = ["label", "weight", "metres", "minutes", "between", "busy", "same_type", "same_family", "a_open",
          "family_a", "family_b"]

# Coarse families of call types, from the call type's own description (the first match wins).
FAMILIES = (
    ("fire", r"FIRE|EXPLOS|BOMB|HAZ|GAS LEAK|SMOKE|WIRES"),
    ("violence", r"FIGHT|ASSAULT|BATTERY|ADW|STAB|SHOOT|SHOTS|W/GUN|W/KNIFE|ROBBERY|HOLDUP|THREAT|KIDNAP|RAPE|HOMICIDE|"
                 r"STRONGARM|CARJACK|SHOT SPOTTER|SHOTSPOTTER|BRANDISH"),
    ("traffic", r"VEH ACCIDENT|COLLISION|HIT & RUN|HIT AND RUN|TRAFFIC|RECKLESS|DUI|DRIVING|VEHICLE BLOCK|STALLED"),
    ("medical", r"SUICIDE|MENTALLY|WELL BEING|INJUR|MISSING|DECEASED|MEDICAL|OVERDOSE|UNKNOWN PROB|SICK|PERSON DOWN|5150"),
    ("alarm", r"ALARM"),
    ("property", r"BURGLAR|THEFT|STOLEN|VANDAL|BREAKING IN|BOOST|STRIP|FRAUD|SHOPLIFT|PROWL|TRESPASS|GRAFFITI|LOOT"),
    ("suspicious", r"SUSPICIOUS"),
    ("disturbance", r"NOISE|SCREAM|DISTURB|DRUNK|HOMELESS|AGGRESS|NUISANCE|PARTY|DOORBELL|INDECENT|JUVENILE|"
                    r"PANHANDL|FIREWORK|MUSIC|ARGUMENT|COMPLAINT"),
)
_FAMILY_RE = [(name, re.compile(pattern)) for name, pattern in FAMILIES]


def family(description: str) -> str:
    text = (description or "").upper()
    for name, pattern in _FAMILY_RE:
        if pattern.search(text):
            return name
    return "other"


def _epoch(value: str) -> Optional[float]:
    if not value:
        return None
    return datetime.fromisoformat(value[:19]).replace(tzinfo=timezone.utc).timestamp()


_POINT = re.compile(r"POINT \(([-\d.]+) ([-\d.]+)\)")


def _point(value: str):
    m = _POINT.match(value or "")
    return (float(m.group(2)), float(m.group(1))) if m else None


def distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(min(1.0, h)))


class Calls:
    """The calls of some months, as parallel lists (a million dicts would not fit comfortably)."""

    def __init__(self, first: str, last: str):
        self.t: List[float] = []
        self.cad: List[str] = []
        self.dup: List[str] = []
        self.close: List[Optional[float]] = []
        self.type: List[str] = []
        self.family: List[str] = []
        self.reporter: List[str] = []
        self.lat: List[Optional[float]] = []
        self.lng: List[Optional[float]] = []
        for month in months(first, last):
            path = config.RAW_DIR / "{:%Y-%m}.csv".format(month)
            if not path.exists():
                raise SystemExit("missing {}: run python3 -m ml.calls.download".format(path.name))
            with path.open(encoding="utf-8") as fh:
                for row in csv.DictReader(fh):
                    t = _epoch(row["received_datetime"])
                    if t is None:
                        continue
                    point = _point(row["intersection_point"])
                    self.t.append(t)
                    self.cad.append(row["cad_number"])
                    self.dup.append(row["dup_cad_number"])
                    self.close.append(_epoch(row["close_datetime"]))
                    self.type.append(row["call_type_original"])
                    self.family.append(family(row["call_type_original_desc"]))
                    self.reporter.append(row["onview_flag"])
                    self.lat.append(point[0] if point else None)
                    self.lng.append(point[1] if point else None)
        order = sorted(range(len(self.t)), key=lambda i: self.t[i])
        for name in ("t", "cad", "dup", "close", "type", "family", "reporter", "lat", "lng"):
            values = getattr(self, name)
            setattr(self, name, [values[i] for i in order])

    def __len__(self) -> int:
        return len(self.t)

    def incidents(self) -> List[int]:
        """One incident id per call: calls joined by the dispatchers' repeat marks (union-find)."""
        index = {cad: i for i, cad in enumerate(self.cad)}
        parent = list(range(len(self)))

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for i, dup in enumerate(self.dup):
            j = index.get(dup)
            if dup and j is not None:
                parent[find(i)] = find(j)
        return [find(i) for i in range(len(self))]


def is_report(calls: Calls, i: int) -> bool:
    """A call about something happening, from the public or an officer: what Cloud-9 gets as a report."""
    return calls.reporter[i] in config.REPORTERS and calls.type[i] not in config.NOT_INCIDENTS


def reportable(calls: Calls, i: int) -> bool:
    """A report with a place: the calls the join by place and time works on."""
    return is_report(calls, i) and calls.lat[i] is not None


def _cell(lat: float, lng: float):
    # about GRID_METRES per cell around San Francisco's latitude
    return (int(lat * 111_000 // config.GRID_METRES), int(lng * 88_000 // config.GRID_METRES))


def _percentiles(values: List[float], points=(10, 25, 50, 75, 90, 95, 99)) -> Dict[str, float]:
    if not values:
        return {}
    values = sorted(values)
    return {"p{}".format(p): round(values[min(len(values) - 1, int(p / 100 * len(values)))], 2) for p in points}


def prepare(split: str, first: str, last: str, seed: int = config.SEED) -> dict:
    calls = Calls(first, last)
    incident = calls.incidents()
    rng = random.Random(seed)
    # every report, located or not, counts for "how many calls came in between" (the centre's load)
    citizen_times = [calls.t[i] for i in range(len(calls)) if is_report(calls, i)]
    keep = [i for i in range(len(calls)) if reportable(calls, i)]

    window_s = config.JOIN_MINUTES * 60
    reach = math.ceil(config.JOIN_METRES / config.GRID_METRES)
    grid: Dict[tuple, List[int]] = defaultdict(list)
    out_path = config.PREPARED_DIR / "{}.csv".format(split)
    config.PREPARED_DIR.mkdir(parents=True, exist_ok=True)
    pairs = positives = 0
    with out_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(FIELDS)
        for b in keep:
            tb, lat_b, lng_b = calls.t[b], calls.lat[b], calls.lng[b]
            cy, cx = _cell(lat_b, lng_b)
            near: List[tuple] = []
            busy = 0
            for dy in range(-reach, reach + 1):
                for dx in range(-reach, reach + 1):
                    bucket = grid.get((cy + dy, cx + dx))
                    if not bucket:
                        continue
                    # drop calls that left the time window (the bucket is in time order)
                    cut = 0
                    while cut < len(bucket) and tb - calls.t[bucket[cut]] > window_s:
                        cut += 1
                    if cut:
                        del bucket[:cut]
                    for a in bucket:
                        metres = distance_m(calls.lat[a], calls.lng[a], lat_b, lng_b)
                        if metres > config.JOIN_METRES:
                            continue
                        minutes = (tb - calls.t[a]) / 60
                        if metres <= config.BUSY_METRES and minutes <= config.BUSY_MINUTES:
                            busy += 1
                        near.append((a, metres, minutes))
            for a, metres, minutes in near:
                label = 1 if incident[a] == incident[b] else 0
                if not label and rng.random() >= config.NEGATIVE_KEEP:
                    continue
                between = bisect.bisect_left(citizen_times, tb) - bisect.bisect_right(citizen_times, calls.t[a])
                close_a = calls.close[a]
                writer.writerow([
                    label, 1 if label else round(1 / config.NEGATIVE_KEEP, 4), round(metres, 1), round(minutes, 3),
                    max(0, between), busy - 1 if metres <= config.BUSY_METRES and minutes <= config.BUSY_MINUTES else busy,
                    int(calls.type[a] == calls.type[b]), int(calls.family[a] == calls.family[b]),
                    int(close_a is None or close_a > tb), calls.family[a], calls.family[b]])
                pairs += 1
                positives += label
            grid[(cy, cx)].append(b)

    # --- how repeat calls arrive: every incident the dispatchers joined -----------------------------
    members: Dict[int, List[int]] = defaultdict(list)
    for i in keep:
        members[incident[i]].append(i)
    delays, sizes, by_family, joined = [], [], defaultdict(list), 0
    in_window = 0
    for group in members.values():
        if len(group) < 2:
            continue
        group.sort(key=lambda i: calls.t[i])
        sizes.append(len(group))
        first_call = group[0]
        for later in group[1:]:
            minutes = (calls.t[later] - calls.t[first_call]) / 60
            delays.append(minutes)
            by_family[calls.family[first_call]].append(minutes)
        for x in range(len(group)):
            for y in range(x + 1, len(group)):
                joined += 1
                a, b = group[x], group[y]
                if (calls.t[b] - calls.t[a]) <= window_s and distance_m(
                        calls.lat[a], calls.lng[a], calls.lat[b], calls.lng[b]) <= config.JOIN_METRES:
                    in_window += 1

    # --- the pace of calls: how many come in each hour, and in each 10 minutes ------------------
    start, end = calls.t[0], calls.t[-1]
    per_hour = defaultdict(int)
    days = defaultdict(set)
    bins = defaultdict(int)
    for t in citizen_times:
        moment = datetime.fromtimestamp(t, tz=timezone.utc)
        key = "{}-{:02d}".format(moment.weekday(), moment.hour)
        per_hour[key] += 1
        days[key].add(moment.date())
        bins[int((t - start) // 600)] += 1
    stats = {
        "split": split, "months": [first, last],
        "calls": len(calls), "reports": len(citizen_times), "located_reports": len(keep),
        "pairs_written": pairs, "same_incident_pairs": positives, "negative_keep": config.NEGATIVE_KEEP,
        "joined_pairs": joined, "joined_pairs_inside_join_window": in_window,
        "repeat_call_delay_min": _percentiles(delays),
        "repeat_call_delay_min_by_family": {f: dict(_percentiles(v), n=len(v)) for f, v in sorted(by_family.items())},
        "calls_per_joined_incident": _percentiles(sizes, (50, 75, 90, 99)),
        "joined_incidents": len(sizes),
        "hours_observed": round((end - start) / 3600, 1),
        # reports per (weekday-hour) averaged over the days observed (local SF time as published)
        "calls_per_hour": {k: round(v / max(1, len(days[k])), 2) for k, v in sorted(per_hour.items())},
        "ten_minute_counts": [bins.get(i, 0) for i in range(int((end - start) // 600) + 1)],
        "start_epoch": start,
    }
    (config.PREPARED_DIR / "{}-stats.json".format(split)).write_text(json.dumps(stats), encoding="utf-8")
    return stats


def main(argv) -> int:
    for split, (first, last) in (("train", config.TRAIN), ("validation", config.VALIDATION), ("test", config.TEST)):
        stats = prepare(split, first, last)
        print("{}: {:,} calls, {:,} reports ({:,} with a place), {:,} pairs written ({:,} same incident); "
              "{:,} of {:,} joined pairs inside the join window".format(
                  split, stats["calls"], stats["reports"], stats["located_reports"], stats["pairs_written"],
                  stats["same_incident_pairs"],
                  stats["joined_pairs_inside_join_window"], stats["joined_pairs"]), flush=True)
        print("  repeat calls arrive after (min):", stats["repeat_call_delay_min"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
