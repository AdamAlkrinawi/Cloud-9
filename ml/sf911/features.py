"""Turn a table of calls into model inputs. Fitted on the training years only."""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config

NBHD = "neighborhoods_analysis_boundaries"

CAT_FIELDS = ["call_type", "call_type_group", "original_priority", NBHD, "station_area",
              "battalion", "box", "supervisor_district"]
LOCATION_CATS = {NBHD, "station_area", "battalion", "box", "supervisor_district"}

NUM_FIELDS = ["hour_sin", "hour_cos", "dow_sin", "dow_cos", "log_city_load",
              "log_nbhd_load", "lat_z", "lng_z", "has_location"]
LOCATION_NUMS = {"log_nbhd_load", "lat_z", "lng_z", "has_location"}


class Encoder:
    """Category vocabularies and number scaling. Index 0 means unknown or rare."""

    def __init__(self, use_location: bool = True):
        self.use_location = use_location
        self.cat_fields = [f for f in CAT_FIELDS if use_location or f not in LOCATION_CATS]
        self.num_fields = [f for f in NUM_FIELDS if use_location or f not in LOCATION_NUMS]
        self.vocabs: dict = {}
        self.stats: dict = {}

    def fit(self, train_calls: pd.DataFrame) -> "Encoder":
        for f in self.cat_fields:
            counts = train_calls[f].fillna("").value_counts()
            keep = sorted(counts[counts >= config.MIN_CATEGORY_COUNT].index)
            self.vocabs[f] = {v: i + 1 for i, v in enumerate(keep)}
        self.stats = {
            "lat_mean": float(train_calls["lat"].mean()), "lat_std": float(train_calls["lat"].std() or 1.0),
            "lng_mean": float(train_calls["lng"].mean()), "lng_std": float(train_calls["lng"].std() or 1.0),
        }
        return self

    @property
    def cardinalities(self) -> list:
        return [len(self.vocabs[f]) + 1 for f in self.cat_fields]

    def transform(self, calls: pd.DataFrame):
        cats = np.stack([calls[f].fillna("").map(self.vocabs[f]).fillna(0).to_numpy(np.int64)
                         for f in self.cat_fields], axis=1)
        received = calls["received"]
        hour = received.dt.hour + received.dt.minute / 60.0
        dow = received.dt.dayofweek
        has_loc = calls["lat"].notna() & calls["lng"].notna()
        s = self.stats
        cols = {
            "hour_sin": np.sin(2 * np.pi * hour / 24), "hour_cos": np.cos(2 * np.pi * hour / 24),
            "dow_sin": np.sin(2 * np.pi * dow / 7), "dow_cos": np.cos(2 * np.pi * dow / 7),
            "log_city_load": np.log1p(calls["city_load"]),
            "log_nbhd_load": np.log1p(calls["nbhd_load"]),
            "lat_z": ((calls["lat"] - s["lat_mean"]) / s["lat_std"]).fillna(0.0),
            "lng_z": ((calls["lng"] - s["lng_mean"]) / s["lng_std"]).fillna(0.0),
            "has_location": has_loc.astype(float),
        }
        nums = np.stack([np.asarray(cols[f], dtype=np.float32) for f in self.num_fields], axis=1)
        return cats, nums

    def state(self) -> dict:
        return {"use_location": self.use_location, "vocabs": self.vocabs, "stats": self.stats}

    @classmethod
    def from_state(cls, state: dict) -> "Encoder":
        enc = cls(state["use_location"])
        enc.vocabs, enc.stats = state["vocabs"], state["stats"]
        return enc


PAIR_FIELDS = ["log_metres", "metres_missing", "minutes_scaled", "same_type", "same_group",
               "same_station", "same_box"]
PAIR_LOCATION = {"log_metres", "metres_missing", "same_station", "same_box"}


def pair_features(pairs: pd.DataFrame, use_location: bool = True) -> np.ndarray:
    metres = pairs["metres"]
    cols = {
        "log_metres": np.log1p(metres.fillna(0.0)) / np.log1p(config.LINK_MAX_METRES),
        "metres_missing": metres.isna().astype(float),
        "minutes_scaled": pairs["minutes"] / config.LINK_WINDOW_MIN,
        "same_type": pairs["same_type"], "same_group": pairs["same_group"],
        "same_station": pairs["same_station"], "same_box": pairs["same_box"],
    }
    fields = [f for f in PAIR_FIELDS if use_location or f not in PAIR_LOCATION]
    return np.stack([np.asarray(cols[f], dtype=np.float32) for f in fields], axis=1)
