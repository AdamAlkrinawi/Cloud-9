"""Train the triage model on real 911 calls and test it on a year it never saw.

    python3 -m ml.triage.train        # needs scikit-learn (training only); writes ml/triage/triage_model.json

Questions it answers, for a report that is a fire / rescue / hazard / collapse / traffic call, from
the kind of call and its initial priority (the two things known when the call comes in):
- large:      will it need a large response (5 or more units)?          -> how big it is
- emergency:  will dispatchers end up treating it as an emergency (final
              priority 3, lights and siren) after they assess it?        -> how life-threatening it is
Labels: what dispatchers actually did, from San Francisco's records. One model per label.

Model: logistic regression on one-hot call type, one-hot initial priority, and their combination
for every (type, priority) cell with at least MIN_CELL calls. The data are weighted counts
(ml/triage/sf_aggregates.json), so it trains in seconds.
- train 2019-2022, validation 2023: the regularisation strength C is chosen here, by log-loss
- then refit on 2019-2023 with that C, and tested once on 2024 (178,684 calls never seen before)
Baselines on the same test: call type alone, the dispatcher's initial priority alone, and the
old hand-set danger (every fire/EMS report was "emergency", one value for all, so it ranks nothing).
"""
from __future__ import annotations

import json
import math
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression

HERE = Path(__file__).resolve().parent
DATA = HERE / "sf_aggregates.json"
OUT = HERE / "triage_model.json"
MIN_TYPE = 30           # call types with fewer training calls are folded into "Other"
MIN_CELL = 30           # (type, priority) cells with fewer calls get no combination feature
C_GRID = (0.01, 0.1, 1.0, 10.0, 100.0, 1000.0)


def cells(*periods: dict) -> dict:
    """(call_type, priority) -> {"calls", "emergency", "large"} summed over the periods"""
    out = defaultdict(lambda: {"calls": 0, "emergency": 0, "large": 0})
    for period in periods:
        for key in ("calls", "emergency", "large"):
            for row in period[key]:
                out[(row["call_type"], row.get("original_priority", "?"))][key] += int(row["n"])
    return out


class Features:
    def __init__(self, train: dict):
        by_type = defaultdict(int)
        for (t, _), c in train.items():
            by_type[t] += c["calls"]
        self.types = sorted(t for t, n in by_type.items() if n >= MIN_TYPE and t != "Other") + ["Other"]
        self.priorities = sorted({p for _, p in train})
        self.pairs = sorted("{}|{}".format(self.type(t), p) for (t, p), c in train.items() if c["calls"] >= MIN_CELL)
        self.size = len(self.types) + len(self.priorities) + len(self.pairs)

    def type(self, call_type: str) -> str:
        return call_type if call_type in self.types else "Other"

    def vector(self, call_type: str, priority: str) -> list:
        v = [0.0] * self.size
        t = self.type(call_type)
        v[self.types.index(t)] = 1.0
        if priority in self.priorities:
            v[len(self.types) + self.priorities.index(priority)] = 1.0
        pair = "{}|{}".format(t, priority)
        if pair in self.pairs:
            v[len(self.types) + len(self.priorities) + self.pairs.index(pair)] = 1.0
        return v


def fit(data: dict, feats: Features, C: float, label: str):
    X, y, w = [], [], []
    for (t, p), c in data.items():
        neg = c["calls"] - c[label]
        if c[label]:
            X.append(feats.vector(t, p)); y.append(1); w.append(c[label])
        if neg > 0:
            X.append(feats.vector(t, p)); y.append(0); w.append(neg)
    with np.errstate(all="ignore"):
        # exact Newton steps: the weights range from 1 to ~400,000 calls per cell, where lbfgs stalls
        model = LogisticRegression(C=C, solver="newton-cholesky", max_iter=1000)
        model.fit(np.array(X), np.array(y), sample_weight=np.array(w, dtype=float))
    coef, intercept = model.coef_[0].tolist(), float(model.intercept_[0])

    def predict(t, p):
        z = intercept + sum(a * b for a, b in zip(coef, feats.vector(t, p)))
        return 1 / (1 + math.exp(-z))
    return coef, intercept, predict


def scored(data: dict, predict, label: str) -> list:
    return [(predict(t, p), c[label], c["calls"] - c[label]) for (t, p), c in data.items() if c["calls"] > 0]


def log_loss(rows: list) -> float:
    total, n = 0.0, 0
    for s, pos, neg in rows:
        s = min(max(s, 1e-6), 1 - 1e-6)
        total -= pos * math.log(s) + neg * math.log(1 - s)
        n += pos + neg
    return total / n


def auroc(rows: list) -> float:
    """AUROC from grouped data: [(score, positives, negatives)]. Ties count half."""
    by_score = defaultdict(lambda: [0, 0])
    for s, pos, neg in rows:
        by_score[round(s, 9)][0] += pos
        by_score[round(s, 9)][1] += neg
    P = sum(v[0] for v in by_score.values())
    N = sum(v[1] for v in by_score.values())
    seen_neg, total = 0.0, 0.0
    for s in sorted(by_score):
        pos, neg = by_score[s]
        total += pos * (seen_neg + neg / 2)
        seen_neg += neg
    return total / (P * N) if P and N else float("nan")


def calibration_error(rows: list, bins: int = 10) -> float:
    acc = [[0, 0.0, 0] for _ in range(bins)]          # calls, predicted sum, positives
    for s, pos, neg in rows:
        b = min(bins - 1, int(s * bins))
        acc[b][0] += pos + neg
        acc[b][1] += s * (pos + neg)
        acc[b][2] += pos
    total = sum(a[0] for a in acc)
    return sum(abs(a[1] / a[0] - a[2] / a[0]) * a[0] / total for a in acc if a[0])


def rate_table(data: dict, key, label: str) -> dict:
    acc = defaultdict(lambda: [0, 0])
    for (t, p), c in data.items():
        acc[key(t, p)][0] += c[label]
        acc[key(t, p)][1] += c["calls"]
    return {k: v[0] / v[1] for k, v in acc.items() if v[1]}


def train_label(raw: dict, label: str) -> dict:
    """Choose C on 2023, refit on 2019-2023, test once on 2024. Returns the model and its report."""
    train, val, test = cells(raw["train"]), cells(raw["val"]), cells(raw["test"])
    feats = Features(train)
    choice = []
    for C in C_GRID:
        _, _, predict = fit(train, feats, C, label)
        rows = scored(val, predict, label)
        choice.append((log_loss(rows), C, auroc(rows)))
    best_loss, best_C, best_val_auroc = min(choice)
    full = cells(raw["train"], raw["val"])
    feats = Features(full)
    coef, intercept, predict = fit(full, feats, best_C, label)
    by_type = rate_table(full, lambda t, p: feats.type(t), label)
    by_prio = rate_table(full, lambda t, p: p, label)
    hand_set = 1.0 if label == "large" else 1.0                      # every fire/EMS report = "emergency"
    results = {
        "model": scored(test, predict, label),
        "call type alone": [(by_type.get(feats.type(t), 0.0), c[label], c["calls"] - c[label]) for (t, p), c in test.items()],
        "initial priority alone": [(by_prio.get(p, 0.0), c[label], c["calls"] - c[label]) for (t, p), c in test.items()],
        "old hand-set danger": [(hand_set, c[label], c["calls"] - c[label]) for (t, p), c in test.items()],
    }
    metrics = {name: {"auroc": round(auroc(r), 3), "log_loss": round(log_loss(r), 4),
                      "calibration_error": round(calibration_error(r), 3)} for name, r in results.items()}
    return {"feats": feats, "full": full, "coef": coef, "intercept": intercept, "chosen_C": best_C,
            "validation_2023": {"log_loss": round(best_loss, 4), "auroc": round(best_val_auroc, 3)},
            "test_2024": metrics, "rate_by_type": by_type,
            "test_rate": sum(c[label] for c in test.values()) / sum(c["calls"] for c in test.values())}


def main() -> int:
    raw = json.loads(DATA.read_text(encoding="utf-8"))
    models = {label: train_label(raw, label) for label in ("large", "emergency")}
    feats, full = models["large"]["feats"], models["large"]["full"]   # same features for both labels
    assert feats.types == models["emergency"]["feats"].types and feats.pairs == models["emergency"]["feats"].pairs

    calls_by_type, units_by_type = defaultdict(int), defaultdict(int)
    for (t, p), c in full.items():
        calls_by_type[feats.type(t)] += c["calls"]
    for period in ("train", "val"):
        for row in raw[period]["units"]:
            units_by_type[feats.type(row["call_type"])] += int(row["n"])
    test_calls = sum(c["calls"] for c in cells(raw["test"]).values())
    out = {
        "what": "two logistic regressions on real SF 911 calls: P(5+ units) and P(final priority = emergency), "
                "from call type and initial priority",
        "source": raw["source"],
        "trained": time.strftime("%Y-%m-%d"),
        "train_calls": sum(calls_by_type.values()), "test_calls": test_calls,
        "types": feats.types, "priorities": feats.priorities, "pairs": feats.pairs,
        "models": {label: {"coef": m["coef"], "intercept": m["intercept"], "chosen_C": m["chosen_C"],
                           "validation_2023": m["validation_2023"], "test_2024": m["test_2024"],
                           "test_rate": round(m["test_rate"], 4)} for label, m in models.items()},
        "per_type": {t: {"calls": calls_by_type[t],
                         "large_rate": round(models["large"]["rate_by_type"].get(t, 0.0), 4),
                         "emergency_rate": round(models["emergency"]["rate_by_type"].get(t, 0.0), 4),
                         "units_per_call": round(units_by_type[t] / max(1, calls_by_type[t]), 2)} for t in feats.types},
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print("trained on {:,} calls (2019-2023); tested once on {:,} calls of 2024".format(out["train_calls"], test_calls))
    for label, m in models.items():
        print("{} (test rate {:.1%}, C={} chosen on 2023)".format(label, m["test_rate"], m["chosen_C"]))
        for name, r in m["test_2024"].items():
            print("  {:24} AUROC {:.3f}   log-loss {:.4f}   calibration error {:.3f}".format(
                name, r["auroc"], r["log_loss"], r["calibration_error"]))
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
