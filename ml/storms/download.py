"""Download NOAA Storm Events "details" files, the newest version of each year.

    python -m ml.storms.download --start 2015 --end 2024

Files go to ml/storms/_data/raw/details_YYYY.csv.gz unchanged (gzipped CSV, about 10-16 MB each),
with manifest.json recording the NOAA file name of each. No account needed.
"""
from __future__ import annotations

import argparse
import json
import re

import requests

from . import config


def newest_files(listing_html: str, start: int, end: int) -> dict:
    """{year: filename} with the latest creation date per year."""
    best: dict = {}
    for name, year, created in re.findall(f"({config.FILE_PATTERN})", listing_html):
        year = int(year)
        if start <= year <= end and (year not in best or created > best[year][1]):
            best[year] = (name, created)
    return {y: n for y, (n, _) in sorted(best.items())}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", type=int, required=True)
    ap.add_argument("--end", type=int, required=True)
    args = ap.parse_args()

    config.RAW_DIR.mkdir(parents=True, exist_ok=True)
    # Files are saved as details_YYYY.csv.gz: NOAA's own names are long enough to pass the Windows
    # path limit in deep folders. The manifest records which NOAA file each one came from.
    manifest_path = config.RAW_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    with requests.Session() as s:
        listing = s.get(config.LISTING_URL, timeout=60)
        listing.raise_for_status()
        files = newest_files(listing.text, args.start, args.end)
        missing = sorted(set(range(args.start, args.end + 1)) - set(files))
        if missing:
            print(f"no file listed for: {missing}")
        for year, name in files.items():
            out = config.RAW_DIR / f"details_{year}.csv.gz"
            if out.exists() and manifest.get(str(year)) == name:
                print(f"{year}: already downloaded ({name})", flush=True)
                continue
            resp = s.get(config.LISTING_URL + name, timeout=300)
            resp.raise_for_status()
            tmp = out.with_name(out.name + ".part")
            tmp.write_bytes(resp.content)
            tmp.replace(out)
            manifest[str(year)] = name
            manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True))
            print(f"{year}: {name} ({len(resp.content) / 1e6:.1f} MB)", flush=True)


if __name__ == "__main__":
    main()
