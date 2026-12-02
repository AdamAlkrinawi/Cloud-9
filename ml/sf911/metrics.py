"""Metrics with numpy only, so the numbers do not depend on an extra library."""
from __future__ import annotations

import numpy as np
import pandas as pd


def sigmoid(z):
    z = np.clip(np.asarray(z, float), -50, 50)
    return 1.0 / (1.0 + np.exp(-z))


def platt_fit(logits, y, iters: int = 50) -> dict:
    """Fit p = sigmoid(a * logit + b) by Newton's method (logistic regression on one feature)."""
    z, y = np.asarray(logits, float), np.asarray(y, float)
    X = np.stack([z, np.ones_like(z)], axis=1)
    w = np.array([1.0, 0.0])
    for _ in range(iters):
        p = sigmoid(X @ w)
        grad = X.T @ (p - y)
        hess = (X * (p * (1 - p))[:, None]).T @ X + 1e-6 * np.eye(2)
        step = np.linalg.solve(hess, grad)
        w -= step
        if np.abs(step).max() < 1e-8:
            break
    return {"a": float(w[0]), "b": float(w[1])}


def platt_apply(logits, cal: dict):
    return sigmoid(cal["a"] * np.asarray(logits, float) + cal["b"])


def auroc(y, p) -> float:
    y = np.asarray(y).astype(bool)
    n1, n0 = int(y.sum()), int((~y).sum())
    if n1 == 0 or n0 == 0:
        return float("nan")
    ranks = pd.Series(np.asarray(p, dtype=float)).rank().to_numpy()
    return float((ranks[y].sum() - n1 * (n1 + 1) / 2) / (n1 * n0))


def average_precision(y, p, neg_weight: float = 1.0) -> float:
    """Area under the precision-recall curve. neg_weight > 1 corrects for sampled negatives."""
    y = np.asarray(y).astype(bool)
    if not y.any():
        return float("nan")
    order = np.argsort(-np.asarray(p, dtype=float), kind="stable")
    ys = y[order]
    tp = np.cumsum(ys)
    fp = np.cumsum(~ys) * neg_weight
    precision = tp / (tp + fp)
    return float(precision[ys].sum() / ys.sum())


def brier(y, p) -> float:
    return float(np.mean((np.asarray(p) - np.asarray(y)) ** 2))


def ece(y, p, bins: int = 10) -> float:
    """Expected calibration error: average gap between predicted and observed rates."""
    y, p = np.asarray(y, float), np.asarray(p, float)
    edges = np.linspace(0, 1, bins + 1)
    which = np.clip(np.digitize(p, edges) - 1, 0, bins - 1)
    total = 0.0
    for b in range(bins):
        m = which == b
        if m.any():
            total += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(total)


def poisson_deviance(y, mu) -> float:
    y, mu = np.asarray(y, float), np.clip(np.asarray(mu, float), 1e-8, None)
    term = np.where(y > 0, y * np.log(np.where(y > 0, y, 1.0) / mu), 0.0)
    return float(2 * np.mean(term - (y - mu)))


def _threshold_label(threshold):
    return float(threshold) if np.ndim(threshold) == 0 else "per call type"


def prf(y, p, threshold, neg_weight: float = 1.0) -> dict:
    """threshold: one number, or one per row (same length as p)."""
    y = np.asarray(y).astype(bool)
    pred = np.asarray(p) >= np.asarray(threshold)
    tp = float((pred & y).sum())
    fp = float((pred & ~y).sum()) * neg_weight
    fn = float((~pred & y).sum())
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"threshold": _threshold_label(threshold), "precision": precision, "recall": recall, "f1": f1}


def best_f1_threshold(y, p, neg_weight: float = 1.0) -> float:
    grid = np.unique(np.quantile(np.asarray(p, float), np.linspace(0.01, 0.99, 99)))
    scores = [prf(y, p, t, neg_weight)["f1"] for t in grid]
    return float(grid[int(np.argmax(scores))]) if len(grid) else 0.5


def thresholds_by_group(groups, y, p, min_positives: int = 30) -> dict:
    """Best-F1 threshold for each group with at least min_positives positives and as many negatives.
    Other groups are left out (apply_group_thresholds gives them the fallback)."""
    df = pd.DataFrame({"g": np.asarray(groups), "y": np.asarray(y, float), "p": np.asarray(p, float)})
    out = {}
    for g, part in df.groupby("g"):
        pos = int(part["y"].sum())
        if pos >= min_positives and len(part) - pos >= min_positives:
            out[g] = best_f1_threshold(part["y"], part["p"])
    return out


def apply_group_thresholds(groups, by_group: dict, fallback: float) -> np.ndarray:
    return pd.Series(np.asarray(groups)).map(by_group).fillna(fallback).to_numpy(float)


def group_report(groups, y, p, threshold, min_n: int = 200) -> dict:
    """Per-group calibration and error rates, and the largest gaps between groups.

    threshold: one number, or one per row. Groups with fewer than min_n calls are left out of the
    gaps (too noisy) but still listed.
    """
    df = pd.DataFrame({"g": np.asarray(groups), "y": np.asarray(y, float), "p": np.asarray(p, float),
                       "thr": np.broadcast_to(np.asarray(threshold, float), len(np.asarray(p)))})
    rows = []
    for g, part in df.groupby("g"):
        pred = part["p"] >= part["thr"]
        pos = part["y"] > 0.5
        rows.append({
            "group": g, "n": int(len(part)),
            "actual_rate": float(part["y"].mean()),
            "predicted_rate": float(part["p"].mean()),
            "flagged_rate": float(pred.mean()),
            "recall": float((pred & pos).sum() / pos.sum()) if pos.any() else float("nan"),
            "false_positive_rate": float((pred & ~pos).sum() / (~pos).sum()) if (~pos).any() else float("nan"),
            "ece": ece(part["y"], part["p"]),
        })
    big = [r for r in rows if r["n"] >= min_n]

    def gap(key):
        vals = [r[key] for r in big if not np.isnan(r[key])]
        return float(max(vals) - min(vals)) if len(vals) >= 2 else float("nan")

    return {
        "threshold": _threshold_label(threshold),
        "groups_compared": len(big),
        "gaps": {k: gap(k) for k in ["recall", "false_positive_rate", "ece", "flagged_rate"]},
        "worst_calibrated": sorted(big, key=lambda r: -r["ece"])[:5],
        "per_group": sorted(rows, key=lambda r: -r["n"]),
    }
