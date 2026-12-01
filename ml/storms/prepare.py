"""Turn NOAA Storm Events details files into events and labelled event pairs.

    python -m ml.storms.prepare

Label: two events belong together when the NWS put them in the same EPISODE_ID (one storm system).
Writes to ml/storms/_data/prepared/: events.parquet, pairs.parquet, report.json.

Inputs are only what is known when an event starts: type, place, time, who reported it, magnitude.
Deaths, damage and end times are known later and are not used. EPISODE_NARRATIVE is never read:
it is the same text for every event of an episode, so it would give the answer away.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import config

COLUMNS = ["EPISODE_ID", "EVENT_ID", "STATE", "STATE_FIPS", "EVENT_TYPE", "CZ_TYPE", "CZ_FIPS",
           "WFO", "BEGIN_YEARMONTH", "BEGIN_DAY", "BEGIN_TIME", "CZ_TIMEZONE", "SOURCE",
           "MAGNITUDE", "MAGNITUDE_TYPE", "BEGIN_LAT", "BEGIN_LON"]


def tz_offset_hours(tz: pd.Series) -> pd.Series:
    """'EST-5' -> -5, 'CST-6' -> -6. Unknown -> NaN."""
    return pd.to_numeric(tz.fillna("").str.extract(r"([+-]?\d+)\s*$")[0], errors="coerce")


def load_raw(raw_dir: Path = config.RAW_DIR) -> pd.DataFrame:
    files = sorted(Path(raw_dir).glob("details_*.csv.gz"))
    if not files:
        raise SystemExit(f"No files in {raw_dir}. Run: python -m ml.storms.download --start ... --end ...")
    have = set(pd.read_csv(files[0], nrows=0).columns)
    missing = [c for c in COLUMNS if c not in have]
    if missing:
        raise SystemExit(f"Columns missing from {files[0].name}: {missing}")
    df = pd.concat((pd.read_csv(f, usecols=COLUMNS, dtype=str, low_memory=False) for f in files),
                   ignore_index=True)

    ym = df["BEGIN_YEARMONTH"].str.zfill(6)
    hhmm = df["BEGIN_TIME"].fillna("0").str.zfill(4)
    local = pd.to_datetime(ym + df["BEGIN_DAY"].str.zfill(2) + hhmm, format="%Y%m%d%H%M", errors="coerce")
    offset = tz_offset_hours(df["CZ_TIMEZONE"])

    ev = pd.DataFrame({
        "event_id": df["EVENT_ID"],
        "episode_id": df["EPISODE_ID"].fillna(""),
        "begin_local": local,
        "begin_utc": local - pd.to_timedelta(offset, unit="h"),
        "event_type": df["EVENT_TYPE"].fillna("").str.strip().str.upper(),
        "state": df["STATE"].fillna("").str.strip().str.upper(),
        "cz_type": df["CZ_TYPE"].fillna("").str.strip().str.upper(),
        "cz_key": df["STATE_FIPS"].fillna("") + "-" + df["CZ_TYPE"].fillna("") + "-" + df["CZ_FIPS"].fillna(""),
        "wfo": df["WFO"].fillna("").str.strip().str.upper(),
        "source": df["SOURCE"].fillna("").str.strip().str.upper(),
        "magnitude": pd.to_numeric(df["MAGNITUDE"], errors="coerce"),
        "magnitude_type": df["MAGNITUDE_TYPE"].fillna("").str.strip().str.upper(),
        "lat": pd.to_numeric(df["BEGIN_LAT"], errors="coerce"),
        "lon": pd.to_numeric(df["BEGIN_LON"], errors="coerce"),
    })
    ev = ev[ev["begin_utc"].notna() & (ev["episode_id"] != "")]
    ev = ev.drop_duplicates("event_id").sort_values("begin_utc").reset_index(drop=True)
    year = ev["begin_utc"].dt.year
    ev["split"] = np.where(year >= config.TEST_YEAR, "test", np.where(year >= config.VAL_YEAR, "val", "train"))
    return ev


def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp, dl = p2 - p1, np.radians(lon2 - lon1)
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(a))


def build_pairs(ev: pd.DataFrame, seed: int = config.SEED) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    t = ev["begin_utc"].values.astype("datetime64[s]").astype(np.int64)
    lat, lon = ev["lat"].to_numpy(float), ev["lon"].to_numpy(float)
    epi = ev["episode_id"].to_numpy()
    window = config.PAIR_WINDOW_H * 3600

    groups = ev.groupby("wfo").indices.values() if config.PAIRS_SAME_WFO_ONLY else [np.arange(len(ev))]
    out_i, out_j = [], []
    for pos in groups:
        pos = np.sort(pos)
        tt = t[pos]
        starts = np.searchsorted(tt, tt - window, side="left")
        for k in range(len(pos)):
            if starts[k] == k:
                continue
            cand = pos[starts[k]:k]
            j = pos[k]
            same = epi[cand] == epi[j]
            sel = same | (rng.random(len(cand)) < config.PAIR_NEG_KEEP)
            out_i.append(cand[sel])
            out_j.append(np.full(sel.sum(), j))
    i = np.concatenate(out_i) if out_i else np.array([], dtype=np.int64)
    j = np.concatenate(out_j) if out_j else np.array([], dtype=np.int64)

    col = lambda c: ev[c].to_numpy()
    pairs = pd.DataFrame({
        "i": i, "j": j,
        "km": haversine_km(lat[i], lon[i], lat[j], lon[j]),
        "hours": (t[j] - t[i]) / 3600.0,
        "same_type": col("event_type")[i] == col("event_type")[j],
        "same_cz": col("cz_key")[i] == col("cz_key")[j],
        "same_state": col("state")[i] == col("state")[j],
        "same_source": col("source")[i] == col("source")[j],
        "y": epi[i] == epi[j],
        "split": col("split")[j],
    })
    for c in ["same_type", "same_cz", "same_state", "same_source", "y"]:
        pairs[c] = pairs[c].astype("float32")
    return pairs


def report(ev: pd.DataFrame, pairs: pd.DataFrame) -> dict:
    per_episode = ev.groupby("episode_id")
    wfos = per_episode["wfo"].nunique()
    span_h = (per_episode["begin_utc"].max() - per_episode["begin_utc"].min()).dt.total_seconds() / 3600
    size = per_episode.size()
    return {
        "events": int(len(ev)),
        "episodes": int(len(size)),
        "range": [str(ev["begin_utc"].min()), str(ev["begin_utc"].max())],
        "events_per_split": ev["split"].value_counts().to_dict(),
        "events_per_episode": {"median": float(size.median()), "p90": float(size.quantile(0.9)),
                               "max": int(size.max()), "share_single": float((size == 1).mean())},
        "episodes_spanning_2plus_wfo": float((wfos > 1).mean()),
        "episode_span_hours": {"median": float(span_h.median()), "p90": float(span_h.quantile(0.9)),
                               "share_over_window": float((span_h > config.PAIR_WINDOW_H).mean())},
        "missing_location_share": float(ev["lat"].isna().mean()),
        "cz_type_values": ev["cz_type"].value_counts().to_dict(),
        "top_event_types": ev["event_type"].value_counts().head(15).to_dict(),
        "top_sources": ev["source"].value_counts().head(10).to_dict(),
        "pairs": int(len(pairs)),
        "pair_positive_share": float(pairs["y"].mean()) if len(pairs) else 0.0,
        "pairs_per_split": pairs["split"].value_counts().to_dict() if len(pairs) else {},
        "same_wfo_only": config.PAIRS_SAME_WFO_ONLY,
    }


def main() -> None:
    ev = load_raw()
    pairs = build_pairs(ev)
    config.PREPARED_DIR.mkdir(parents=True, exist_ok=True)
    ev.to_parquet(config.PREPARED_DIR / "events.parquet", index=False)
    pairs.to_parquet(config.PREPARED_DIR / "pairs.parquet", index=False)
    rep = report(ev, pairs)
    (config.PREPARED_DIR / "report.json").write_text(json.dumps(rep, indent=2, default=str), encoding="utf-8")
    print(json.dumps(rep, indent=2, default=str))
    if config.PAIRS_SAME_WFO_ONLY and rep["episodes_spanning_2plus_wfo"] > 0.05:
        print("\nNOTE: more than 5% of episodes span several offices. Consider PAIRS_SAME_WFO_ONLY = False.")


if __name__ == "__main__":
    main()
