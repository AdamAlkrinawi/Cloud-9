"""Real 911 data for the triage model: totals per call type from San Francisco's dispatch records.

    python3 -m ml.triage.fetch        # ~1 minute, a few small queries, writes ml/triage/sf_aggregates.json

Source: "Fire Department and Emergency Medical Services Dispatched Calls for Service"
(dataset nuek-vuh3, https://data.sf.gov, public). One row per unit sent to a call. We never download
the rows: the city's API sums them for us, per call type and initial priority:
- calls        rows where the unit is the 1st sent       = one per call
- emergency    the same, with final priority 3 (lights and siren)
- large        rows where the unit is the 5th sent       = calls that needed 5 or more units
- units        all rows                                  = units sent in total
Training years 2019-2022, validation 2023 (choices are made here), test 2024 (never seen until the
final report). Same years as ml/sf911.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://data.sf.gov/resource/nuek-vuh3.json"
OUT = Path(__file__).with_name("sf_aggregates.json")
PERIODS = {
    "train": "call_date >= '2019-01-01T00:00:00' AND call_date < '2023-01-01T00:00:00'",
    "val": "call_date >= '2023-01-01T00:00:00' AND call_date < '2024-01-01T00:00:00'",
    "test": "call_date >= '2024-01-01T00:00:00' AND call_date < '2025-01-01T00:00:00'",
}


def query(select: str, where: str, group: str) -> list:
    url = API + "?" + urllib.parse.urlencode({"$select": select, "$where": where, "$group": group, "$limit": "5000"})
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "cloud9-hackathon-ml/1.0"})
            with urllib.request.urlopen(req, timeout=300) as response:
                return json.load(response)
        except OSError as error:
            print("retrying after:", error)
            time.sleep(5 * (attempt + 1))
    raise SystemExit("the SF open-data API did not answer")


def main() -> int:
    out = {"source": "data.sf.gov nuek-vuh3 (SF Fire/EMS dispatched calls), fetched {}".format(time.strftime("%Y-%m-%d")),
           "periods": PERIODS}
    for name, when in PERIODS.items():
        out[name] = {
            "calls": query("call_type, original_priority, count(*) AS n",
                           "unit_sequence_in_call_dispatch = 1 AND " + when, "call_type, original_priority"),
            "emergency": query("call_type, original_priority, count(*) AS n",
                               "unit_sequence_in_call_dispatch = 1 AND final_priority = '3' AND " + when,
                               "call_type, original_priority"),
            "large": query("call_type, original_priority, count(*) AS n",
                           "unit_sequence_in_call_dispatch = 5 AND " + when, "call_type, original_priority"),
            "units": query("call_type, count(*) AS n", when, "call_type"),
        }
        print(name, "done")
    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
