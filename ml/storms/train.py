"""Train the link model on NOAA Storm Events pairs: P(two events belong to the same storm episode).

    python -m ml.storms.train [--no-location]

Uses the same LinkModel and training loop as ml/sf911. Train on years before VAL_YEAR, pick the epoch
and threshold on VAL_YEAR, report on TEST_YEAR and later.

--no-location drops absolute place (state, office, coordinates) but keeps relative place (distance
between the two events, same county or zone): how far apart two reports are is evidence; which state
they are in should not be.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F

from ml.sf911.metrics import average_precision, best_f1_threshold, group_report, prf
from ml.sf911.models import LinkModel
from ml.sf911.train import fit, split_index

from . import config

CAT_FIELDS = ["event_type", "cz_type", "source", "magnitude_type", "state", "wfo"]
LOCATION_CATS = {"state", "wfo"}
NUM_FIELDS = ["hour_sin", "hour_cos", "month_sin", "month_cos", "log_magnitude", "has_magnitude",
              "lat_z", "lon_z", "has_location"]
LOCATION_NUMS = {"lat_z", "lon_z"}
PAIR_FIELDS = ["log_km", "km_missing", "hours_scaled", "same_type", "same_cz", "same_state", "same_source"]


class EventEncoder:
    def __init__(self, use_location: bool = True):
        self.use_location = use_location
        self.cat_fields = [f for f in CAT_FIELDS if use_location or f not in LOCATION_CATS]
        self.num_fields = [f for f in NUM_FIELDS if use_location or f not in LOCATION_NUMS]
        self.vocabs, self.stats = {}, {}

    def fit(self, train: pd.DataFrame) -> "EventEncoder":
        for f in self.cat_fields:
            counts = train[f].value_counts()
            self.vocabs[f] = {v: i + 1 for i, v in enumerate(sorted(counts[counts >= config.MIN_CATEGORY_COUNT].index))}
        self.stats = {k: float(train[c].mean()) for k, c in [("lat_mean", "lat"), ("lon_mean", "lon")]}
        self.stats.update({k: float(train[c].std() or 1.0) for k, c in [("lat_std", "lat"), ("lon_std", "lon")]})
        return self

    @property
    def cardinalities(self):
        return [len(self.vocabs[f]) + 1 for f in self.cat_fields]

    def transform(self, ev: pd.DataFrame):
        cats = np.stack([ev[f].map(self.vocabs[f]).fillna(0).to_numpy(np.int64) for f in self.cat_fields], 1)
        local = ev["begin_local"]
        hour = local.dt.hour + local.dt.minute / 60.0
        month = local.dt.month - 1
        s = self.stats
        cols = {
            "hour_sin": np.sin(2 * np.pi * hour / 24), "hour_cos": np.cos(2 * np.pi * hour / 24),
            "month_sin": np.sin(2 * np.pi * month / 12), "month_cos": np.cos(2 * np.pi * month / 12),
            "log_magnitude": np.log1p(ev["magnitude"].clip(lower=0).fillna(0.0)),
            "has_magnitude": ev["magnitude"].notna().astype(float),
            "lat_z": ((ev["lat"] - s["lat_mean"]) / s["lat_std"]).fillna(0.0),
            "lon_z": ((ev["lon"] - s["lon_mean"]) / s["lon_std"]).fillna(0.0),
            "has_location": ev["lat"].notna().astype(float),
        }
        nums = np.stack([np.asarray(cols[f], dtype=np.float32) for f in self.num_fields], 1)
        return cats, nums


def pair_features(pairs: pd.DataFrame) -> np.ndarray:
    km = pairs["km"]
    cols = {
        "log_km": np.log1p(km.fillna(0.0)) / np.log1p(1000.0),
        "km_missing": km.isna().astype(float),
        "hours_scaled": pairs["hours"] / config.PAIR_WINDOW_H,
        "same_type": pairs["same_type"], "same_cz": pairs["same_cz"],
        "same_state": pairs["same_state"], "same_source": pairs["same_source"],
    }
    return np.stack([np.asarray(cols[f], dtype=np.float32) for f in PAIR_FIELDS], 1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-location", dest="location", action="store_false")
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch", type=int, default=2048)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--patience", type=int, default=3)
    ap.add_argument("--steps-per-epoch", type=int, default=500)
    args = ap.parse_args()
    torch.manual_seed(config.SEED)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"device: {device}")

    ev = pd.read_parquet(config.PREPARED_DIR / "events.parquet")
    pairs = pd.read_parquet(config.PREPARED_DIR / "pairs.parquet")
    enc = EventEncoder(args.location).fit(ev[ev["split"] == "train"])
    cats_np, nums_np = enc.transform(ev)
    cats, nums = torch.from_numpy(cats_np).to(device), torch.from_numpy(nums_np).to(device)
    pf = torch.from_numpy(pair_features(pairs)).to(device)
    pi = torch.from_numpy(pairs["i"].to_numpy(np.int64)).to(device)
    pj = torch.from_numpy(pairs["j"].to_numpy(np.int64)).to(device)
    y = torch.from_numpy(pairs["y"].to_numpy(np.float32)).to(device)
    split = split_index(pairs["split"].to_numpy())

    model = LinkModel(enc.cardinalities, nums.shape[1], pf.shape[1]).to(device)

    def logits(b):
        a, c = pi[b], pj[b]
        return model(cats[a], nums[a], cats[c], nums[c], pf[b])

    def loss_on(b):
        return F.binary_cross_entropy_with_logits(logits(b), y[b])

    fit(model, loss_on, split["train"], split["val"], args, device)

    @torch.no_grad()
    def predict(idx):
        model.eval()
        return torch.cat([torch.sigmoid(logits(b.to(device))) for b in idx.split(args.batch * 4)]).cpu().numpy()

    w = 1.0 / config.PAIR_NEG_KEEP
    pv, pt = predict(split["val"]), predict(split["test"])
    val = pairs.iloc[split["val"].numpy()]
    test = pairs.iloc[split["test"].numpy()]
    thr = best_f1_threshold(val["y"], pv, neg_weight=w)
    near = (test["same_cz"] > 0) | (test["km"] <= 50)
    baseline = ((test["hours"] <= 6) & near).astype(float)
    results = {
        "task": "link (NOAA Storm Events episodes)", "location_features": args.location,
        "same_wfo_only": config.PAIRS_SAME_WFO_ONLY,
        "n_pairs": {k: int(len(v)) for k, v in split.items()},
        "test_positive_share": float(test["y"].mean()),
        "average_precision": average_precision(test["y"], pt, neg_weight=w),
        "at_val_threshold": prf(test["y"], pt, thr, neg_weight=w),
        "baseline_6h_and_same_zone_or_50km": prf(test["y"], baseline, 0.5, neg_weight=w),
        "by_state": group_report(ev["state"].to_numpy()[test["j"].to_numpy()], test["y"], pt, thr, min_n=2000),
    }
    short = {k: v for k, v in results.items() if k != "by_state"}
    print(json.dumps(short, indent=2, default=float))
    gaps = results["by_state"]["gaps"]
    print(f"\nlargest gap between states ({results['by_state']['groups_compared']} compared): "
          + ", ".join(f"{k} {v:.3f}" for k, v in gaps.items()))

    config.ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    name = "link" + ("" if args.location else "-noloc")
    torch.save({"model": model.state_dict(), "args": vars(args), "threshold": thr,
                "encoder": {"use_location": enc.use_location, "vocabs": enc.vocabs, "stats": enc.stats}},
               config.ARTIFACT_DIR / f"{name}.pt")
    (config.ARTIFACT_DIR / f"{name}.json").write_text(json.dumps(results, indent=2, default=float), encoding="utf-8")
    print(f"\nsaved {config.ARTIFACT_DIR / (name + '.json')}")


if __name__ == "__main__":
    main()
