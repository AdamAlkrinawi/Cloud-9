"""Download San Francisco's dispatched police calls, one CSV per month (standard library only).

    python3 -m ml.calls.download                       # the train, validation and test months
    python3 -m ml.calls.download --start 2025-01 --end 2025-01

Months already on disk are skipped. No account or key is needed.
"""
from __future__ import annotations

import argparse
import csv
import io
import sys
import time
import urllib.parse
import urllib.request
from datetime import date

from . import config


def months(start: str, end: str):
    y, m = map(int, start.split("-"))
    y_end, m_end = map(int, end.split("-"))
    while (y, m) <= (y_end, m_end):
        yield date(y, m, 1)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def _next(d: date) -> date:
    return date(d.year + 1, 1, 1) if d.month == 12 else date(d.year, d.month + 1, 1)


def _get(params: dict) -> str:
    url = config.API_URL + "?" + urllib.parse.urlencode(params)
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "cloud9-ml/1.0"})
            with urllib.request.urlopen(req, timeout=300) as response:
                return response.read().decode("utf-8")
        except OSError as error:
            print("  retrying after:", error, flush=True)
            time.sleep(5 * (attempt + 1))
    raise SystemExit("the SF open-data API did not answer")


def download_month(first: date) -> int:
    out = config.RAW_DIR / "{:%Y-%m}.csv".format(first)
    if out.exists():
        return -1
    where = "received_datetime >= '{:%Y-%m-%d}' AND received_datetime < '{:%Y-%m-%d}'".format(first, _next(first))
    rows, offset = [], 0
    while True:
        text = _get({"$select": ",".join(config.COLUMNS), "$where": where, "$order": "cad_number",
                     "$limit": str(config.API_PAGE), "$offset": str(offset)})
        page = list(csv.DictReader(io.StringIO(text)))
        rows += page
        if len(page) < config.API_PAGE:
            break
        offset += config.API_PAGE
    tmp = out.with_suffix(".part")
    with tmp.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=config.COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    tmp.rename(out)
    return len(rows)


def main(argv) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", default=config.TRAIN[0])
    parser.add_argument("--end", default=config.TEST[1])
    args = parser.parse_args(argv)
    config.RAW_DIR.mkdir(parents=True, exist_ok=True)
    for first in months(args.start, args.end):
        n = download_month(first)
        print("{:%Y-%m}: {}".format(first, "already on disk" if n < 0 else "{:,} calls".format(n)), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
