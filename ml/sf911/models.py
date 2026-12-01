"""The three PyTorch models. See README.md for what each one is for."""
from __future__ import annotations

import torch
import torch.nn.functional as F
from torch import nn


def emb_dim(cardinality: int) -> int:
    return int(min(32, max(2, round(1.6 * cardinality ** 0.56))))


class CallEncoder(nn.Module):
    """One call at intake time -> a vector. Shared by the triage and link models."""

    def __init__(self, cardinalities, n_num: int, d: int = 128, dropout: float = 0.1):
        super().__init__()
        self.embs = nn.ModuleList(nn.Embedding(n, emb_dim(n)) for n in cardinalities)
        in_dim = sum(e.embedding_dim for e in self.embs) + n_num
        self.mlp = nn.Sequential(
            nn.Linear(in_dim, d), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(d, d), nn.GELU(), nn.LayerNorm(d),
        )
        self.out_dim = d

    def forward(self, cats: torch.Tensor, nums: torch.Tensor) -> torch.Tensor:
        parts = [emb(cats[:, k]) for k, emb in enumerate(self.embs)]
        return self.mlp(torch.cat(parts + [nums], dim=-1))


class TriageModel(nn.Module):
    """Per call: emergency, large response (5+ units), units needed per type, unit-minutes."""

    def __init__(self, cardinalities, n_num: int, n_unit_groups: int, d: int = 128):
        super().__init__()
        self.encoder = CallEncoder(cardinalities, n_num, d)
        self.emergency = nn.Linear(d, 1)
        self.large = nn.Linear(d, 1)
        self.units = nn.Linear(d, n_unit_groups)     # log of expected count
        self.minutes = nn.Linear(d, 2)               # mean and log-std of log1p(unit-minutes)

    def forward(self, cats, nums) -> dict:
        h = self.encoder(cats, nums)
        mu, log_sigma = self.minutes(h).unbind(-1)
        return {
            "emergency": self.emergency(h).squeeze(-1),
            "large": self.large(h).squeeze(-1),
            "units_log_rate": self.units(h),
            "minutes_mu": mu,
            "minutes_log_sigma": log_sigma.clamp(-4, 3),
        }


def triage_loss(out: dict, y: dict, large_pos_weight: torch.Tensor) -> torch.Tensor:
    l_emergency = F.binary_cross_entropy_with_logits(out["emergency"], y["emergency"])
    l_large = F.binary_cross_entropy_with_logits(out["large"], y["large"], pos_weight=large_pos_weight)
    l_units = F.poisson_nll_loss(out["units_log_rate"], y["units"], log_input=True)
    target = torch.log1p(y["minutes"])
    mask = torch.isfinite(target)
    if mask.any():
        z = (target[mask] - out["minutes_mu"][mask]) / out["minutes_log_sigma"][mask].exp()
        l_minutes = (0.5 * z ** 2 + out["minutes_log_sigma"][mask]).mean()
    else:
        l_minutes = out["minutes_mu"].sum() * 0.0
    return l_emergency + l_large + l_units + 0.5 * l_minutes


class LinkModel(nn.Module):
    """P(two calls belong to the same incident). Symmetric in the two calls."""

    def __init__(self, cardinalities, n_num: int, n_pair: int, d: int = 64):
        super().__init__()
        self.encoder = CallEncoder(cardinalities, n_num, d)
        self.head = nn.Sequential(
            nn.Linear(2 * d + n_pair, d), nn.GELU(), nn.Dropout(0.1), nn.Linear(d, 1),
        )

    def forward(self, cats_a, nums_a, cats_b, nums_b, pair) -> torch.Tensor:
        ha, hb = self.encoder(cats_a, nums_a), self.encoder(cats_b, nums_b)
        x = torch.cat([(ha - hb).abs(), ha * hb, pair], dim=-1)
        return self.head(x).squeeze(-1)


class DemandModel(nn.Module):
    """Last week of hourly counts for one neighborhood -> expected counts for the next hours."""

    def __init__(self, n_nbhd: int, n_groups: int, horizon: int, d: int = 64):
        super().__init__()
        self.horizon, self.n_groups = horizon, n_groups
        self.nbhd = nn.Embedding(n_nbhd, 16)
        self.hour = nn.Embedding(24, 8)
        self.dow = nn.Embedding(7, 4)
        self.inp = nn.Linear(n_groups + 8 + 4, d)
        self.gru = nn.GRU(d, d, batch_first=True)
        self.head = nn.Sequential(
            nn.Linear(d + 16 + 8 + 4, d), nn.GELU(), nn.Linear(d, horizon * n_groups),
        )

    def forward(self, counts, nbhd, hour_seq, dow_seq, hour_next, dow_next) -> torch.Tensor:
        """counts [B, L, G]; returns log expected counts [B, H, G]."""
        x = torch.cat([torch.log1p(counts), self.hour(hour_seq), self.dow(dow_seq)], dim=-1)
        _, h = self.gru(F.gelu(self.inp(x)))
        z = torch.cat([h[-1], self.nbhd(nbhd), self.hour(hour_next), self.dow(dow_next)], dim=-1)
        return self.head(z).view(-1, self.horizon, self.n_groups)
