"""Train and evaluate one of the three models on the prepared SF data.

    python -m ml.sf911.train --task triage [--no-location]
    python -m ml.sf911.train --task link   [--no-location]
    python -m ml.sf911.train --task demand

Train on the training years, pick the epoch and threshold on validation, report on test.
Every task is compared with a simple baseline. Results go to _artifacts/<task>[-noloc].json.
"""
from __future__ import annotations

import argparse
import copy
import json
import math

import numpy as np
import pandas as pd
import torch
import torch.nn.functional as F

from . import config
from .features import NBHD, Encoder, pair_features
from .metrics import (apply_group_thresholds, auroc, average_precision, best_f1_threshold, brier,
                      ece, group_report, platt_apply, platt_fit, poisson_deviance, prf, sigmoid,
                      thresholds_by_group)
from .models import DemandModel, LinkModel, TriageModel, triage_loss


# ---------------------------------------------------------------- shared loop

def fit(model, loss_on, train_idx, val_idx, args, device):
    """Mini-batch training with early stopping on validation loss. loss_on(idx) -> scalar."""
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    gen = torch.Generator().manual_seed(config.SEED)
    best, best_state, bad = math.inf, copy.deepcopy(model.state_dict()), 0
    for epoch in range(args.epochs):
        model.train()
        perm = train_idx[torch.randperm(len(train_idx), generator=gen)]
        if args.steps_per_epoch:
            perm = perm[: args.steps_per_epoch * args.batch]
        total, n = 0.0, 0
        for b in perm.split(args.batch):
            b = b.to(device)
            opt.zero_grad()
            loss = loss_on(b)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            total += loss.item() * len(b)
            n += len(b)
        val = mean_loss(model, loss_on, val_idx, args.batch * 4, device)
        print(f"epoch {epoch + 1}: train {total / max(n, 1):.4f}  val {val:.4f}")
        if val < best - 1e-4:
            best, best_state, bad = val, copy.deepcopy(model.state_dict()), 0
        else:
            bad += 1
            if bad >= args.patience:
                break
    model.load_state_dict(best_state)
    return best


@torch.no_grad()
def mean_loss(model, loss_on, idx, batch, device) -> float:
    model.eval()
    total, n = 0.0, 0
    for b in idx.split(batch):
        total += loss_on(b.to(device)).item() * len(b)
        n += len(b)
    return total / max(n, 1)


def split_index(split_values: np.ndarray) -> dict:
    return {s: torch.from_numpy(np.flatnonzero(split_values == s)) for s in ["train", "val", "test"]}


def suffix(args) -> str:
    return "" if args.location else "-noloc"


def save(task: str, args, model, extra_state: dict, results: dict) -> None:
    config.ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    name = f"{task}{suffix(args)}"
    torch.save({"model": model.state_dict(), "args": vars(args), **extra_state},
               config.ARTIFACT_DIR / f"{name}.pt")
    path = config.ARTIFACT_DIR / f"{name}.json"
    path.write_text(json.dumps(results, indent=2, default=float), encoding="utf-8")
    print(f"\nsaved {path}")


# ---------------------------------------------------------------- triage

def train_triage(args, device):
    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet")
    split = split_index(calls["split"].to_numpy())
    enc = Encoder(args.location).fit(calls[calls["split"] == "train"])
    cats_np, nums_np = enc.transform(calls)
    cats, nums = torch.from_numpy(cats_np).to(device), torch.from_numpy(nums_np).to(device)
    unit_cols = [f"units_{g}" for g in config.UNIT_GROUPS]
    y = {
        "emergency": torch.tensor(calls["y_emergency"].to_numpy(np.float32), device=device),
        "large": torch.tensor(calls["y_large"].to_numpy(np.float32), device=device),
        "units": torch.tensor(calls[unit_cols].to_numpy(np.float32), device=device),
        "minutes": torch.tensor(calls["unit_minutes"].to_numpy(np.float32), device=device),
    }
    large_rate = float(calls.loc[calls["split"] == "train", "y_large"].mean())
    pos_weight = torch.tensor(min(100.0, (1 - large_rate) / max(large_rate, 1e-6)), device=device)

    model = TriageModel(enc.cardinalities, nums.shape[1], len(unit_cols)).to(device)

    def loss_on(b):
        out = model(cats[b], nums[b])
        return triage_loss(out, {k: v[b] for k, v in y.items()}, pos_weight)

    fit(model, loss_on, split["train"], split["val"], args, device)

    @torch.no_grad()
    def predict(idx):
        model.eval()
        parts = [model(cats[b.to(device)], nums[b.to(device)]) for b in idx.split(args.batch * 4)]
        return {k: torch.cat([p[k] for p in parts]).cpu().numpy() for k in parts[0]}

    pv, pt = predict(split["val"]), predict(split["test"])
    val, test = calls.iloc[split["val"].numpy()], calls.iloc[split["test"].numpy()]
    # Recalibrate on the validation year (Platt scaling): the training loss, and pos_weight for the
    # rare class, leave the raw probabilities off. The test year is not used to fit anything.
    cal_e = platt_fit(pv["emergency"], val["y_emergency"].to_numpy())
    cal_m = platt_fit(pv["large"], val["y_large"].to_numpy())
    raw_e_test, raw_m_test = sigmoid(pt["emergency"]), sigmoid(pt["large"])
    pe_val, pe_test = platt_apply(pv["emergency"], cal_e), platt_apply(pt["emergency"], cal_e)
    pm_val, pm_test = platt_apply(pv["large"], cal_m), platt_apply(pt["large"], cal_m)

    # Baselines: the dispatcher's own original priority; rates and mean units per call type in training.
    base_emergency = (test["original_priority"] == "3").astype(float).to_numpy()
    train = calls[calls["split"] == "train"]
    type_means = train.groupby("call_type")[unit_cols].mean()
    base_units = type_means.reindex(test["call_type"]).fillna(train[unit_cols].mean()).to_numpy()

    thr_e = best_f1_threshold(val["y_emergency"], pe_val)
    thr_m = best_f1_threshold(val["y_large"], pm_val)
    # One large-response cut-off per call type, chosen on validation. A single city-wide cut-off
    # flagged no medical calls at all (see README, "Where the neighborhood recall gap comes from").
    thr_m_types = thresholds_by_group(val["call_type"], val["y_large"], pm_val)
    thr_m_test = apply_group_thresholds(test["call_type"], thr_m_types, thr_m)
    results = {
        "task": "triage", "location_features": args.location,
        "n": {k: int(len(v)) for k, v in split.items()},
        "calibration": {"emergency": cal_e, "large_response": cal_m},
        "emergency": {
            "auroc": auroc(test["y_emergency"], pe_test),
            "average_precision": average_precision(test["y_emergency"], pe_test),
            "brier": brier(test["y_emergency"], pe_test), "ece": ece(test["y_emergency"], pe_test),
            "ece_before_calibration": ece(test["y_emergency"], raw_e_test),
            "at_val_threshold": prf(test["y_emergency"], pe_test, thr_e),
            "baseline_original_priority": {
                "auroc": auroc(test["y_emergency"], base_emergency),
                **prf(test["y_emergency"], base_emergency, 0.5),
            },
            "baseline_call_type_alone": call_type_baseline(train, val, test, "y_emergency"),
        },
        "large_response": {
            "rate": float(test["y_large"].mean()),
            "auroc": auroc(test["y_large"], pm_test),
            "average_precision": average_precision(test["y_large"], pm_test),
            "brier": brier(test["y_large"], pm_test), "ece": ece(test["y_large"], pm_test),
            "ece_before_calibration": ece(test["y_large"], raw_m_test),
            "predicted_rate": float(pm_test.mean()),
            "at_val_threshold": prf(test["y_large"], pm_test, thr_m),
            "at_per_call_type_thresholds": {
                **prf(test["y_large"], pm_test, thr_m_test),
                "call_types_with_own_threshold": len(thr_m_types),
                "thresholds": thr_m_types,
            },
            "baseline_call_type_alone": call_type_baseline(train, val, test, "y_large"),
        },
        "units_needed": {
            "poisson_deviance": poisson_deviance(test[unit_cols].to_numpy(), np.exp(pt["units_log_rate"])),
            "baseline_mean_by_call_type": poisson_deviance(test[unit_cols].to_numpy(), base_units),
        },
        "unit_minutes": {
            "mae_log1p": float(np.nanmean(np.abs(np.log1p(test["unit_minutes"].to_numpy()) - pt["minutes_mu"]))),
        },
        "by_neighborhood": {
            "emergency": group_report(test[NBHD], test["y_emergency"], pe_test, thr_e),
            "large_response": group_report(test[NBHD], test["y_large"], pm_test, thr_m),
            "large_response_per_type_thresholds": group_report(test[NBHD], test["y_large"], pm_test, thr_m_test),
        },
    }
    print_summary(results)
    save("triage", args, model, {"encoder": enc.state(), "unit_groups": config.UNIT_GROUPS,
                                 "calibration": {"emergency": cal_e, "large": cal_m},
                                 "thresholds": {"emergency": thr_e, "large": thr_m,
                                                "large_by_call_type": thr_m_types}}, results)


def call_type_baseline(train, val, test, target: str, smoothing: float = 20.0) -> dict:
    """Predict the training-years rate of the target for the call's type (smoothed toward the overall
    rate for rare types). Threshold chosen on validation, like the model's."""
    overall = float(train[target].mean())
    stats = train.groupby("call_type")[target].agg(["sum", "count"])
    rate = (stats["sum"] + smoothing * overall) / (stats["count"] + smoothing)
    pv = rate.reindex(val["call_type"]).fillna(overall).to_numpy()
    pt = rate.reindex(test["call_type"]).fillna(overall).to_numpy()
    thr = best_f1_threshold(val[target], pv)
    return {
        "auroc": auroc(test[target], pt),
        "average_precision": average_precision(test[target], pt),
        "ece": ece(test[target], pt),
        **prf(test[target], pt, thr),
    }


# ---------------------------------------------------------------- link

def train_link(args, device):
    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet")
    pairs = pd.read_parquet(config.PREPARED_DIR / "pairs.parquet")
    if pairs["y"].sum() == 0:
        raise SystemExit("No same-incident pairs in the data: the link model has nothing to learn from.")
    enc = Encoder(args.location).fit(calls[calls["split"] == "train"])
    cats_np, nums_np = enc.transform(calls)
    cats, nums = torch.from_numpy(cats_np).to(device), torch.from_numpy(nums_np).to(device)
    pf = torch.from_numpy(pair_features(pairs, args.location)).to(device)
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

    # Negatives were sampled at LINK_NEG_KEEP, so each kept negative stands for 1/LINK_NEG_KEEP pairs.
    w = 1.0 / config.LINK_NEG_KEEP
    pv, pt = predict(split["val"]), predict(split["test"])
    yv = pairs["y"].to_numpy()[split["val"].numpy()]
    test = pairs.iloc[split["test"].numpy()]
    thr = best_f1_threshold(yv, pv, neg_weight=w)
    baseline = ((test["same_box"] > 0) & (test["same_group"] > 0) & (test["minutes"] <= 10)).astype(float)
    results = {
        "task": "link", "location_features": args.location,
        "n_pairs": {k: int(len(v)) for k, v in split.items()},
        "test_positive_share_stored": float(test["y"].mean()),
        "note": "precision is corrected for the sampled negatives (weight 1/LINK_NEG_KEEP)",
        "average_precision": average_precision(test["y"], pt, neg_weight=w),
        "at_val_threshold": prf(test["y"], pt, thr, neg_weight=w),
        "baseline_same_box_same_group_10min": prf(test["y"], baseline, 0.5, neg_weight=w),
    }
    print_summary(results)
    save("link", args, model, {"encoder": enc.state(), "threshold": thr}, results)


# ---------------------------------------------------------------- demand

def train_demand(args, device):
    data = np.load(config.PREPARED_DIR / "hourly.npz", allow_pickle=False)
    counts = torch.from_numpy(data["counts"]).to(device)            # [N, T, G]
    hours = pd.to_datetime(data["hours"])
    hod = torch.tensor(hours.hour.to_numpy(), device=device)
    dow = torch.tensor(hours.dayofweek.to_numpy(), device=device)
    n_nbhd, n_time, n_groups = counts.shape
    L, H = config.DEMAND_LOOKBACK_H, config.DEMAND_HORIZON_H

    starts = np.arange(L, n_time - H + 1)                               # first target hour
    nn_, ss = np.meshgrid(np.arange(n_nbhd), starts, indexing="ij")
    nn_, ss = nn_.ravel(), ss.ravel()
    split_of_start = np.where(hours[ss] >= pd.Timestamp(config.TEST_START), "test",
                              np.where(hours[ss] >= pd.Timestamp(config.VAL_START), "val", "train"))
    split = split_index(split_of_start)
    nn_t, ss_t = torch.from_numpy(nn_).to(device), torch.from_numpy(ss).to(device)
    back, ahead = torch.arange(-L, 0, device=device), torch.arange(0, H, device=device)

    model = DemandModel(n_nbhd, n_groups, H).to(device)

    def batch(b):
        n, s = nn_t[b], ss_t[b]
        past, fut = s[:, None] + back, s[:, None] + ahead
        x = counts[n[:, None], past]                                   # [B, L, G]
        yy = counts[n[:, None], fut]                                   # [B, H, G]
        return n, s, past, x, yy

    def forward(b):
        n, s, past, x, yy = batch(b)
        return model(x, n, hod[past], dow[past], hod[s], dow[s]), yy

    def loss_on(b):
        out, yy = forward(b)
        return F.poisson_nll_loss(out, yy, log_input=True)

    fit(model, loss_on, split["train"], split["val"], args, device)

    @torch.no_grad()
    def evaluate(idx):
        model.eval()
        preds, ys, naive = [], [], []
        for b in idx.split(args.batch * 4):
            b = b.to(device)
            out, yy = forward(b)
            n, s = nn_t[b], ss_t[b]
            naive.append(counts[n[:, None], s[:, None] - 168 + ahead].cpu())   # same hours last week
            preds.append(out.exp().cpu())
            ys.append(yy.cpu())
        return [torch.cat(t).numpy() for t in (preds, ys, naive)]

    pred, yt, naive = evaluate(split["test"])
    results = {
        "task": "demand",
        "n_windows": {k: int(len(v)) for k, v in split.items()},
        "groups": [str(g) for g in data["groups"]],
        "model": {"mae": float(np.abs(pred - yt).mean()), "poisson_deviance": poisson_deviance(yt, pred)},
        "baseline_same_hours_last_week": {"mae": float(np.abs(naive - yt).mean()),
                                          "poisson_deviance": poisson_deviance(yt, naive + 1e-3)},
        "model_mae_per_group": dict(zip([str(g) for g in data["groups"]],
                                        np.abs(pred - yt).mean(axis=(0, 1)).tolist())),
    }
    print_summary(results)
    save("demand", args, model, {"nbhds": [str(x) for x in data["nbhds"]],
                                 "groups": [str(g) for g in data["groups"]]}, results)


# ---------------------------------------------------------------- main

def print_summary(results: dict) -> None:
    short = {k: v for k, v in results.items() if k != "by_neighborhood"}
    print(json.dumps(short, indent=2, default=float))
    for target, rep in results.get("by_neighborhood", {}).items():
        print(f"\n{target}: largest gap between neighborhoods ({rep['groups_compared']} compared): "
              + ", ".join(f"{k} {v:.3f}" for k, v in rep["gaps"].items()))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--task", choices=["triage", "link", "demand"], required=True)
    ap.add_argument("--no-location", dest="location", action="store_false",
                    help="drop every place feature (see README 'Keeping it neutral')")
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--patience", type=int, default=3)
    ap.add_argument("--steps-per-epoch", type=int, default=500, help="0 = full pass over the training data")
    args = ap.parse_args()

    torch.manual_seed(config.SEED)
    np.random.seed(config.SEED)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"device: {device}")
    {"triage": train_triage, "link": train_link, "demand": train_demand}[args.task](args, device)


if __name__ == "__main__":
    main()
