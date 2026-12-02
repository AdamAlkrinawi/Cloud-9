"""Download SF Fire/EMS dispatch rows from the city's open-data API, one CSV per month.

    python -m ml.sf911.download --start 2024-01 --end 2024-01

Months that are already on disk are skipped (use --force to fetch them again).
No account or key is needed.
"""
from __future__ import annotations

import argparse
import csv
import io
from datetime import date
from pathlib import Path

import requests

from . import config


def months(start: str, end: str):
    y, m = map(int, start.split("-"))
    y_end, m_end = map(int, end.split("-"))
    while (y, m) <= (y_end, m_end):
        yield date(y, m, 1)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def next_month(d: date) -> date:
    return date(d.year + 1, 1, 1) if d.month == 12 else date(d.year, d.month + 1, 1)


def download_month(first: date, out_dir: Path, session: requests.Session) -> int:
    """Fetch every row received in the month starting at `first`. Returns the number of rows."""
    out = out_dir / f"{first:%Y-%m}.csv"
    tmp = out.with_suffix(".part")
    where = (f"received_dttm >= '{first:%Y-%m-%d}T00:00:00' "
             f"AND received_dttm < '{next_month(first):%Y-%m-%d}T00:00:00'")
    rows = 0
    offset = 0
    with tmp.open("w", encoding="utf-8", newline="") as fh:
        while True:
            params = {
                "$select": ",".join(config.API_COLUMNS),
                "$where": where,
                "$order": "rowid",
                "$limit": config.API_PAGE,
                "$offset": offset,
            }
            resp = session.get(config.API_URL, params=params, timeout=120)
            resp.raise_for_status()
            # Every page starts with the header. Count records with the csv module, because a
            # quoted field may contain a newline.
            header, _, body = resp.text.partition("\n")
            got = sum(1 for _ in csv.reader(io.StringIO(body)))
            if got == 0:
                break
            if offset == 0:
                fh.write(header.rstrip("\r") + "\n")
            fh.write(body if body.endswith("\n") else body + "\n")
            rows += got
            offset += got
            if got < config.API_PAGE:
                break
    tmp.replace(out)
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", required=True, help="first month, YYYY-MM")
    ap.add_argument("--end", required=True, help="last month, YYYY-MM (inclusive)")
    ap.add_argument("--force", action="store_true", help="download months that already exist")
    args = ap.parse_args()

    config.RAW_DIR.mkdir(parents=True, exist_ok=True)
    with requests.Session() as session:
        for first in months(args.start, args.end):
            out = config.RAW_DIR / f"{first:%Y-%m}.csv"
            if out.exists() and not args.force:
                print(f"{first:%Y-%m}: already downloaded")
                continue
            n = download_month(first, config.RAW_DIR, session)
            print(f"{first:%Y-%m}: {n:,} rows")


if __name__ == "__main__":
    main()
