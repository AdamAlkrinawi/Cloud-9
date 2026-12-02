"""Why does large-response recall differ between neighborhoods?

    python -m ml.sf911.analyze_gaps [--model triage-noloc] [--target large]

Loads a trained triage model, predicts the test year, and asks three questions about the recall gap
(the share of real large responses the model flags, per neighborhood):

1. Is it noise? Many neighborhoods have only a few dozen large responses in a year. A permutation test
   shuffles neighborhood labels among the real large responses: if a gap this big appears by chance
   often, the gap is mostly noise.
2. Is it the call-type mix? Each neighborhood gets an "expected recall": the city-wide recall for each call
   type, weighted by that neighborhood's own large responses. If actual recall follows expected recall,
   the neighborhood differs because its emergencies are different kinds of calls.
3. What is left after the mix? The same permutation, but shuffling only within each call type. A gap that
   survives this is linked to the neighborhood itself, beyond call type.

Writes _artifacts/<model>-gaps.json and prints a summary.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import pandas as pd
import torch

from . import config
from .features import NBHD, Encoder
from .metrics import apply_group_thresholds, auroc, average_precision, platt_apply
from .models import TriageModel

MIN_POSITIVES = 30   # neighborhoods with fewer real large responses are listed but not compared
CITY_WIDE = False    # set by --city-wide: ignore per-call-type cut-offs saved with the model


def predict_test(name: str, target: str):
    ckpt = torch.load(config.ARTIFACT_DIR / f"{name}.pt", weights_only=False)
    enc = Encoder.from_state(ckpt["encoder"])
    calls = pd.read_parquet(config.PREPARED_DIR / "calls.parquet")
    test = calls[calls["split"] == "test"].reset_index(drop=True)
    cats, nums = enc.transform(test)
    model = TriageModel(enc.cardinalities, nums.shape[1], len(ckpt["unit_groups"]))
    model.load_state_dict(ckpt["model"])
    model.eval()
    head = "emergency" if target == "emergency" else "large"
    logits = []
    with torch.no_grad():
        for s in range(0, len(test), 8192):
            out = model(torch.from_numpy(cats[s:s + 8192]), torch.from_numpy(nums[s:s + 8192]))
            logits.append(out[head].numpy())
    p = platt_apply(np.concatenate(logits), ckpt["calibration"][head])
    th = ckpt["thresholds"]
    if head == "large" and th.get("large_by_call_type") and not CITY_WIDE:
        thr = apply_group_thresholds(test["call_type"], th["large_by_call_type"], th["large"])
    else:
        thr = th[head]
    return calls, test, p, thr


def within_type(calls: pd.DataFrame, test: pd.DataFrame, p: np.ndarray, y: np.ndarray,
                min_positives: int = 30) -> pd.DataFrame:
    """For each call type: does the model rank calls *within* that type better than chance?

    AUROC 0.5 = no better than random order inside the type. Lift = average precision / base rate
    (1 = no better than random). Compared with the training-years rate for each original priority
    inside the same call type, the simplest thing a dispatcher already knows.
    """
    train = calls[calls["split"] == "train"]
    target = "y_large"
    rows = []
    for ct, part in test.assign(p=p, y=y).groupby("call_type"):
        k = int(part["y"].sum())
        if k < min_positives:
            continue
        tr = train[train["call_type"] == ct]
        prio_rate = tr.groupby("original_priority")[target].mean()
        base_p = part["original_priority"].map(prio_rate).fillna(tr[target].mean()).to_numpy()
        rate = float(part["y"].mean())
        ap = average_precision(part["y"], part["p"])
        rows.append({
            "call_type": ct, "calls": int(len(part)), "large": k, "rate": rate,
            "mean_predicted": float(part["p"].mean()), "max_predicted": float(part["p"].max()),
            "auroc": auroc(part["y"], part["p"]), "ap_lift": ap / rate if rate else float("nan"),
            "auroc_original_priority": auroc(part["y"], base_p),
        })
    return pd.DataFrame(rows).sort_values("large", ascending=False)


def wilson(k: int, n: int, z: float = 1.96):
    if n == 0:
        return (float("nan"), float("nan"))
    phat = k / n
    denom = 1 + z * z / n
    centre = (phat + z * z / (2 * n)) / denom
    half = z * np.sqrt(phat * (1 - phat) / n + z * z / (4 * n * n)) / denom
    return (float(centre - half), float(centre + half))


def recall_gap(nbhd: np.ndarray, hit: np.ndarray, eligible: set) -> float:
    df = pd.DataFrame({"g": nbhd, "hit": hit})
    r = df[df["g"].isin(eligible)].groupby("g")["hit"].mean()
    return float(r.max() - r.min()) if len(r) >= 2 else float("nan")


def permutation_gaps(nbhd, hit, eligible, strata=None, n_perm: int = 1000, seed: int = config.SEED):
    """Gaps from shuffling neighborhood labels (within strata if given). Group sizes stay the same."""
    rng = np.random.default_rng(seed)
    nbhd = np.asarray(nbhd)
    out = np.empty(n_perm)
    if strata is None:
        for k in range(n_perm):
            out[k] = recall_gap(rng.permutation(nbhd), hit, eligible)
        return out
    strata = np.asarray(strata)
    groups = [np.flatnonzero(strata == s) for s in np.unique(strata)]
    for k in range(n_perm):
        shuffled = nbhd.copy()
        for idx in groups:
            shuffled[idx] = nbhd[rng.permutation(idx)]
        out[k] = recall_gap(shuffled, hit, eligible)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", default="triage-noloc")
    ap.add_argument("--target", choices=["large", "emergency"], default="large")
    ap.add_argument("--permutations", type=int, default=1000)
    ap.add_argument("--city-wide", action="store_true",
                    help="use the single city-wide cut-off even if per-call-type cut-offs were saved")
    args = ap.parse_args()
    global CITY_WIDE
    CITY_WIDE = args.city_wide

    calls, test, p, thr = predict_test(args.model, args.target)
    y = test["y_large" if args.target == "large" else "y_emergency"].to_numpy() > 0.5
    flagged = p >= thr
    pos = test[y].copy()
    pos["hit"] = flagged[y].astype(float)

    # City-wide recall per call type, then each neighborhood's expected recall from its own mix.
    type_recall = pos.groupby("call_type")["hit"].mean()
    pos["expected"] = pos["call_type"].map(type_recall)

    per = pos.groupby(NBHD).agg(positives=("hit", "size"), hits=("hit", "sum"),
                                recall=("hit", "mean"), expected=("expected", "mean"))
    per["calls"] = test.groupby(NBHD).size().reindex(per.index)
    per["ci_low"], per["ci_high"] = zip(*[wilson(int(h), int(n)) for h, n in zip(per["hits"], per["positives"])])
    per["fire_share"] = pos.assign(fire=pos["call_type_group"].eq("FIRE"))\
        .groupby(NBHD)["fire"].mean().reindex(per.index)
    per = per.sort_values("recall")

    eligible = set(per.index[per["positives"] >= MIN_POSITIVES])
    cmp = per.loc[per.index.isin(eligible)]
    observed = recall_gap(pos[NBHD].to_numpy(), pos["hit"].to_numpy(), eligible)
    null_all = permutation_gaps(pos[NBHD], pos["hit"].to_numpy(), eligible, n_perm=args.permutations)
    null_type = permutation_gaps(pos[NBHD], pos["hit"].to_numpy(), eligible, strata=pos["call_type"],
                                 n_perm=args.permutations)
    corr = float(np.corrcoef(cmp["recall"], cmp["expected"])[0, 1]) if len(cmp) > 2 else float("nan")
    resid = cmp["recall"] - cmp["expected"]

    by_type = (pos.groupby(["call_type_group", "call_type"])["hit"].agg(["size", "mean"])
               .rename(columns={"size": "large_responses", "mean": "recall"})
               .sort_values("large_responses", ascending=False).head(12))

    result = {
        "model": args.model, "target": args.target,
        "threshold": float(thr) if np.ndim(thr) == 0 else "per call type",
        "test_positives": int(y.sum()), "overall_recall": float(pos["hit"].mean()),
        "neighborhoods_compared": len(eligible), "min_positives": MIN_POSITIVES,
        "observed_gap": observed,
        "noise": {
            "gap_by_chance_median": float(np.median(null_all)),
            "gap_by_chance_p95": float(np.quantile(null_all, 0.95)),
            "p_value": float((null_all >= observed).mean()),
        },
        "call_type_mix": {
            "correlation_actual_vs_expected": corr,
            "expected_recall_range": [float(cmp["expected"].min()), float(cmp["expected"].max())],
            "residual_range": [float(resid.min()), float(resid.max())],
        },
        "beyond_call_type": {
            "gap_by_chance_within_type_median": float(np.median(null_type)),
            "gap_by_chance_within_type_p95": float(np.quantile(null_type, 0.95)),
            "p_value": float((null_type >= observed).mean()),
        },
        "recall_by_call_type": by_type.reset_index().to_dict(orient="records"),
        "ranking_within_call_type": (within_type(calls, test, p, y).to_dict(orient="records")
                                     if args.target == "large" else []),
        "per_neighborhood": per.reset_index().to_dict(orient="records"),
    }
    out = config.ARTIFACT_DIR / f"{args.model}-gaps-{args.target}{'-citywide' if CITY_WIDE else ''}.json"
    out.write_text(json.dumps(result, indent=2, default=float), encoding="utf-8")

    print(json.dumps({k: v for k, v in result.items()
                      if k not in ("per_neighborhood", "recall_by_call_type", "ranking_within_call_type")},
                     indent=2, default=float))
    if result["ranking_within_call_type"]:
        print("\nranking inside each call type (AUROC 0.5 / lift 1 = no better than random):")
        print(pd.DataFrame(result["ranking_within_call_type"]).to_string(
            index=False, float_format=lambda v: f"{v:.3f}"))
    print("\nrecall by call type (most common large responses):")
    print(by_type.to_string(float_format=lambda v: f"{v:.2f}"))
    print(f"\nneighborhoods with {MIN_POSITIVES}+ large responses, lowest and highest recall:")
    cols = ["positives", "recall", "ci_low", "ci_high", "expected", "fire_share"]
    show = cmp[cols]
    print(pd.concat([show.head(6), show.tail(6)]).to_string(float_format=lambda v: f"{v:.2f}"))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    main()
