"""Turn the raw dispatch rows (one row per unit sent) into the tables the models train on.

    python -m ml.sf911.prepare

Writes to ml/sf911/_data/prepared/:
  calls.parquet   one row per 911 call: intake-time inputs, targets, split
  pairs.parquet   candidate pairs of calls for the link model, labelled "same incident"
  hourly.npz      calls per neighborhood, hour and call group, for the demand model
  report.json     counts to check before training (read it: see README "Known limits")
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import config

DT_COLS = ["received_dttm", "entry_dttm", "dispatch_dttm", "response_dttm",
           "on_scene_dttm", "available_dttm"]

# What is known when the call comes in. Everything else about a call is a target.
CALL_STATIC = ["incident_number", "call_type", "call_type_group", "original_priority",
               "final_priority", "neighborhoods_analysis_boundaries", "station_area",
               "battalion", "box", "supervisor_district", "lat", "lng"]

NBHD = "neighborhoods_analysis_boundaries"


# ---------------------------------------------------------------- load

def load_raw(raw_dir: Path = config.RAW_DIR) -> pd.DataFrame:
    files = sorted(Path(raw_dir).glob("*.csv"))
    if not files:
        raise SystemExit(f"No CSV files in {raw_dir}. Run: python -m ml.sf911.download --start ... --end ...")
    df = pd.concat((pd.read_csv(f, dtype=str) for f in files), ignore_index=True)
    df = df.drop_duplicates("rowid")
    for col in DT_COLS:
        df[col] = pd.to_datetime(df[col], errors="coerce")
    pts = df["case_location"].str.extract(r"POINT \(([-\d.]+) ([-\d.]+)\)")
    df["lng"] = pd.to_numeric(pts[0], errors="coerce")
    df["lat"] = pd.to_numeric(pts[1], errors="coerce")
    df["number_of_alarms"] = pd.to_numeric(df["number_of_alarms"], errors="coerce")
    for col in ["call_type", "call_type_group", "original_priority", "final_priority",
                NBHD, "station_area", "battalion", "box", "supervisor_district", "unit_type"]:
        df[col] = df[col].fillna("").str.strip().str.upper()
    return df[df["received_dttm"].notna() & df["call_number"].notna()]


def unit_group(unit_type: str) -> str:
    if unit_type.startswith("RESCUE"):
        return "RESCUE"
    return unit_type if unit_type in config.UNIT_GROUPS else "OTHER"


# ---------------------------------------------------------------- calls

def build_calls(units: pd.DataFrame) -> pd.DataFrame:
    units = units.copy()
    units["unit_group"] = units["unit_type"].map(unit_group)
    busy = (units["available_dttm"] - units["dispatch_dttm"]).dt.total_seconds() / 60.0
    units["busy_min"] = busy.where(busy >= 0).clip(upper=24 * 60)

    g = units.sort_values("received_dttm").groupby("call_number", sort=False)
    calls = g[CALL_STATIC].first()
    calls["received"] = g["received_dttm"].min()
    calls["max_alarms"] = g["number_of_alarms"].max()
    calls["n_units"] = g.size()
    calls["unit_minutes"] = g["busy_min"].sum(min_count=1)

    counts = (units.pivot_table(index="call_number", columns="unit_group", values="rowid",
                                aggfunc="count", fill_value=0)
              .reindex(index=calls.index, columns=config.UNIT_GROUPS, fill_value=0))
    for grp in config.UNIT_GROUPS:
        calls[f"units_{grp}"] = counts[grp].astype("float32")

    # Targets
    calls["y_emergency"] = (calls["final_priority"] == "3").astype("float32")
    # Large response: the call needed LARGE_RESPONSE_UNITS or more units. (2+ alarms was the first
    # choice, but in January 2024 only 1 call in 15,136 reached it: too rare to learn.)
    calls["y_large"] = (calls["n_units"] >= config.LARGE_RESPONSE_UNITS).astype("float32")

    calls = calls.sort_values("received").reset_index()
    calls[NBHD] = calls[NBHD].replace("", "UNKNOWN")

    # Real-time load at intake: calls received in the last window, city-wide and per neighborhood.
    window = np.int64(config.LOAD_WINDOW_MIN * 60 * 1_000_000_000)
    t = calls["received"].values.astype("datetime64[ns]").astype(np.int64)
    calls["city_load"] = _rolling_count(t, window)
    calls["nbhd_load"] = (calls.groupby(NBHD)["received"]
                          .transform(lambda s: _rolling_count(
                              s.values.astype("datetime64[ns]").astype(np.int64), window)))

    calls["split"] = split_of(calls["received"])
    return calls


def _rolling_count(sorted_ns: np.ndarray, window_ns: np.int64) -> np.ndarray:
    """For each time, how many earlier times fall within the window (times must be sorted)."""
    return np.arange(len(sorted_ns)) - np.searchsorted(sorted_ns, sorted_ns - window_ns, side="left")


def split_of(ts: pd.Series) -> pd.Series:
    out = pd.Series("train", index=ts.index)
    out[ts >= pd.Timestamp(config.VAL_START)] = "val"
    out[ts >= pd.Timestamp(config.TEST_START)] = "test"
    return out


# ---------------------------------------------------------------- pairs

def haversine_m(lat1, lng1, lat2, lng2):
    r = 6_371_000.0
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp, dl = p2 - p1, np.radians(lng2 - lng1)
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 2 * r * np.arcsin(np.sqrt(a))


def build_pairs(calls: pd.DataFrame, seed: int = config.SEED) -> pd.DataFrame:
    """Each call against the earlier calls within LINK_WINDOW_MIN and LINK_MAX_METRES.

    A pair with an unknown distance is kept. All same-incident pairs are kept; other pairs are
    sampled at LINK_NEG_KEEP, so the stored positive rate is higher than the real one.
    """
    rng = np.random.default_rng(seed)
    t = calls["received"].values.astype("datetime64[s]").astype(np.int64)
    lat, lng = calls["lat"].to_numpy(float), calls["lng"].to_numpy(float)
    inc = calls["incident_number"].fillna("").to_numpy()
    starts = np.searchsorted(t, t - config.LINK_WINDOW_MIN * 60, side="left")

    out_i, out_j, out_d = [], [], []
    for j in range(len(calls)):
        i0 = starts[j]
        if i0 == j:
            continue
        idx = np.arange(i0, j)
        d = haversine_m(lat[idx], lng[idx], lat[j], lng[j])
        keep = ~(d > config.LINK_MAX_METRES)          # NaN (unknown distance) is kept
        idx, d = idx[keep], d[keep]
        if not len(idx):
            continue
        same = (inc[idx] == inc[j]) & (inc[j] != "")
        sel = same | (rng.random(len(idx)) < config.LINK_NEG_KEEP)
        out_i.append(idx[sel])
        out_j.append(np.full(sel.sum(), j))
        out_d.append(d[sel])

    i = np.concatenate(out_i) if out_i else np.array([], dtype=np.int64)
    j = np.concatenate(out_j) if out_j else np.array([], dtype=np.int64)
    d = np.concatenate(out_d) if out_d else np.array([], dtype=float)
    c = calls
    pairs = pd.DataFrame({
        "i": i, "j": j,
        "metres": d,
        "minutes": (t[j] - t[i]) / 60.0,
        "same_type": (c["call_type"].to_numpy()[i] == c["call_type"].to_numpy()[j]),
        "same_group": (c["call_type_group"].to_numpy()[i] == c["call_type_group"].to_numpy()[j]),
        "same_station": (c["station_area"].to_numpy()[i] == c["station_area"].to_numpy()[j]),
        "same_box": (c["box"].to_numpy()[i] == c["box"].to_numpy()[j]),
        "y": ((inc[i] == inc[j]) & (inc[j] != "")),
        "split": c["split"].to_numpy()[j],
    })
    for col in ["same_type", "same_group", "same_station", "same_box", "y"]:
        pairs[col] = pairs[col].astype("float32")
    return pairs


# ---------------------------------------------------------------- hourly counts

def build_hourly(calls: pd.DataFrame) -> dict:
    groups = sorted(g for g in calls["call_type_group"].unique() if g) + ["NONE"]
    grp = calls["call_type_group"].replace("", "NONE")
    hour = calls["received"].dt.floor("h")
    hours = pd.date_range(hour.min(), hour.max(), freq="h")
    nbhds = sorted(calls[NBHD].unique())

    tab = (pd.DataFrame({"n": calls[NBHD], "h": hour, "g": grp})
           .value_counts().rename("count").reset_index())
    counts = np.zeros((len(nbhds), len(hours), len(groups)), dtype=np.float32)
    ni = pd.Index(nbhds).get_indexer(tab["n"])
    hi = hours.get_indexer(tab["h"])
    gi = pd.Index(groups).get_indexer(tab["g"])
    counts[ni, hi, gi] = tab["count"].to_numpy(np.float32)
    return {"counts": counts, "hours": hours.values.astype("datetime64[ns]").astype(np.int64),
            "nbhds": np.array(nbhds), "groups": np.array(groups)}


# ---------------------------------------------------------------- report

def report(units: pd.DataFrame, calls: pd.DataFrame, pairs: pd.DataFrame) -> dict:
    calls_per_incident = calls.loc[calls["incident_number"] != "", "incident_number"].value_counts()
    return {
        "unit_rows": int(len(units)),
        "calls": int(len(calls)),
        "received_range": [str(calls["received"].min()), str(calls["received"].max())],
        "calls_per_split": calls["split"].value_counts().to_dict(),
        "incidents": int(len(calls_per_incident)),
        "incidents_with_2plus_calls": int((calls_per_incident >= 2).sum()),
        "calls_in_multi_call_incidents": int(calls_per_incident[calls_per_incident >= 2].sum()),
        "final_priority_values": calls["final_priority"].value_counts().head(10).to_dict(),
        "original_priority_values": calls["original_priority"].value_counts().head(10).to_dict(),
        "emergency_rate": float(calls["y_emergency"].mean()),
        "large_response_rate": float(calls["y_large"].mean()),
        "two_plus_alarm_rate": float((calls["max_alarms"].fillna(1) >= 2).mean()),
        "units_per_call": calls["n_units"].value_counts().sort_index().to_dict(),
        "disposition_duplicate": int((units.drop_duplicates("call_number")["call_final_disposition"]
                                      .fillna("").str.upper() == "DUPLICATE").sum()),
        "unit_type_values": units["unit_type"].value_counts().head(20).to_dict(),
        "missing_location_share": float(calls["lat"].isna().mean()),
        "pairs": int(len(pairs)),
        "pair_positive_share": float(pairs["y"].mean()) if len(pairs) else 0.0,
    }


def main() -> None:
    units = load_raw()
    calls = build_calls(units)
    pairs = build_pairs(calls)
    hourly = build_hourly(calls)

    config.PREPARED_DIR.mkdir(parents=True, exist_ok=True)
    calls.to_parquet(config.PREPARED_DIR / "calls.parquet", index=False)
    pairs.to_parquet(config.PREPARED_DIR / "pairs.parquet", index=False)
    np.savez_compressed(config.PREPARED_DIR / "hourly.npz", **hourly)
    rep = report(units, calls, pairs)
    (config.PREPARED_DIR / "report.json").write_text(json.dumps(rep, indent=2, default=str), encoding="utf-8")
    print(json.dumps(rep, indent=2, default=str))
    if rep["incidents_with_2plus_calls"] < 0.01 * max(rep["incidents"], 1):
        print("\nWARNING: under 1% of incidents have more than one call. "
              "The link model has very few real positive pairs; see README 'Known limits'.")


if __name__ == "__main__":
    main()
