"""The join by place and time, its labels, and the shipped real-calls model (standard library only)."""
import csv
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ml import realcalls
from ml.calls import config, prepare


def _call(cad, minute, lat, lng, desc="FIGHT NO WEAPON", code="418", dup="", onview="N", close_after=60):
    at = datetime(2024, 1, 1, 12, 0) + timedelta(minutes=minute)
    return {"cad_number": cad, "dup_cad_number": dup, "received_datetime": at.isoformat(timespec="seconds") + ".000",
            "close_datetime": (at + timedelta(minutes=close_after)).isoformat(timespec="seconds") + ".000",
            "call_type_original": code, "call_type_original_desc": desc, "priority_original": "B",
            "onview_flag": onview, "intersection_point": "POINT ({} {})".format(lng, lat),
            "analysis_neighborhood": "Mission"}


class Join(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.saved = (config.RAW_DIR, config.PREPARED_DIR)
        config.RAW_DIR, config.PREPARED_DIR = root / "raw", root / "prepared"
        config.RAW_DIR.mkdir(parents=True)
        corner = (37.7600, -122.4200)
        rows = [
            _call("1", 0, *corner),
            _call("2", 3, *corner, dup="1"),                                    # a repeat of call 1: same corner
            _call("3", 4, 37.7610, -122.4200, desc="BURGLARY", code="459"),      # ~111 m away, its own incident
            _call("4", 5, 37.8000, -122.4200),                                  # ~4.4 km away: outside the join
            _call("5", 6, *corner, desc="TRAF VIOLATION CITE", code="587"),      # a parking ticket: not a report
            _call("6", 200, *corner),                                           # 3 hours later: outside the join
        ]
        with (config.RAW_DIR / "2024-01.csv").open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=config.COLUMNS)
            writer.writeheader()
            writer.writerows(rows)
        self.keep = config.NEGATIVE_KEEP
        config.NEGATIVE_KEEP = 1.0              # keep every pair, so the test sees them all

    def tearDown(self):
        config.RAW_DIR, config.PREPARED_DIR = self.saved
        config.NEGATIVE_KEEP = self.keep
        self.tmp.cleanup()

    def test_pairs_come_from_place_and_time_and_labels_from_the_dispatchers(self):
        stats = prepare.prepare("unit", "2024-01", "2024-01")
        with (config.PREPARED_DIR / "unit.csv").open(encoding="utf-8") as fh:
            pairs = list(csv.DictReader(fh))
        # 1-2 (repeat), 1-3 and 2-3 (near, separate): the far call, the parking ticket and the late call join nothing
        self.assertEqual(len(pairs), 3)
        repeat = [p for p in pairs if p["label"] == "1"]
        self.assertEqual(len(repeat), 1)
        self.assertLess(float(repeat[0]["metres"]), 1)
        self.assertAlmostEqual(float(repeat[0]["minutes"]), 3, places=2)
        self.assertEqual(repeat[0]["between"], "0")          # nothing came in between calls 1 and 2
        one_three = [p for p in pairs if abs(float(p["minutes"]) - 4) < 0.01][0]
        self.assertEqual(one_three["between"], "1")          # call 2 came in between calls 1 and 3
        self.assertEqual(one_three["busy"], "1")             # near call 3 in the hour before it: call 2 (call 1 is the pair)
        self.assertEqual(stats["same_incident_pairs"], 1)
        self.assertEqual(stats["joined_pairs"], 1)
        self.assertEqual(stats["joined_pairs_inside_join_window"], 1)
        self.assertEqual(stats["repeat_call_delay_min"]["p50"], 3.0)

    def test_families_from_the_call_description(self):
        self.assertEqual(prepare.family("FIGHT NO WEAPON"), "violence")
        self.assertEqual(prepare.family("STRUCTURE FIRE"), "fire")
        self.assertEqual(prepare.family("INJURY VEH ACCIDENT"), "traffic")
        self.assertEqual(prepare.family("SUSPICIOUS PERSON"), "suspicious")
        self.assertEqual(prepare.family("SOMETHING NEW"), "other")


class ShippedModel(unittest.TestCase):
    """The model in ml/call_model.json, as the link model reads it."""

    @classmethod
    def setUpClass(cls):
        cls.model = realcalls.RealCallModel.load()

    def test_it_was_trained_on_real_calls_and_tested_on_later_months(self):
        self.assertIsNotNone(self.model)
        meta = self.model.meta
        self.assertIn("2zdj-bwza", meta["source"])
        self.assertLess(meta["periods"]["train"][1], meta["periods"]["test"][0])
        self.assertGreater(meta["same_incident_pairs"]["train"], 1000)
        self.assertGreater(meta["test"]["auc"], meta["baselines"]["same_spot_30_min_rule"]["auc"])

    def test_closer_and_sooner_is_more_likely_one_incident(self):
        p = self.model.probability
        for minutes in (1, 5, 20, 60):
            row = [p(m, minutes, 0, 0, True, True) for m in (0, 50, 150, 400, 900, 1800)]
            self.assertEqual(row, sorted(row, reverse=True), minutes)
        for metres in (0, 100, 600):
            row = [p(metres, t, 0, 0, True, True) for t in (0.5, 3, 12, 40, 110)]
            self.assertEqual(row, sorted(row, reverse=True), metres)

    def test_relative_score_is_zero_at_the_reference_pair(self):
        ref = self.model.reference
        self.assertAlmostEqual(self.model.relative(ref["metres"], ref["minutes"], 0, 0, True, True), 0.0, places=3)
        self.assertGreater(self.model.relative(50, 2, 0, 0, True, True), 0)

    def test_pace_is_measured_but_not_in_the_link_decision(self):
        w = dict(zip(realcalls.FEATURES, self.model.weights))
        self.assertEqual((w["log_between"], w["log_busy"]), (0.0, 0.0))
        self.assertIn("pace_in_bursts", self.model.meta)

    def test_timing_learned_from_repeat_calls(self):
        t = self.model.timing
        self.assertLess(t["repeat_delay_min"]["p50"], t["repeat_delay_min"]["p90"])
        self.assertEqual(t["listen_min"], t["repeat_delay_min"]["p90"])
        self.assertEqual(len(t["reports_per_100k_by_hour"]), 24)
        self.assertLess(t["surge"]["alpha"], 0.05)

    def test_poisson_tail(self):
        self.assertEqual(realcalls.poisson_tail(0, 3.0), 1.0)
        self.assertAlmostEqual(realcalls.poisson_tail(1, 2.0), 1 - 2.718281828 ** -2, places=6)
        self.assertLess(realcalls.poisson_tail(30, 2.0), 1e-15)


if __name__ == "__main__":
    unittest.main()
