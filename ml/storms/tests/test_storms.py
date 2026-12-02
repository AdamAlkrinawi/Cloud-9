"""Checks that need no download: picking the newest file per year, time zones, pair building."""
import unittest

import pandas as pd

from ml.storms import config
from ml.storms.download import newest_files
from ml.storms.prepare import build_pairs, tz_offset_hours


class Download(unittest.TestCase):
    def test_newest_version_per_year(self):
        html = ('<a href="StormEvents_details-ftp_v1.0_d2019_c20260323.csv.gz">'
                '<a href="StormEvents_details-ftp_v1.0_d2019_c20261119.csv.gz">'
                '<a href="StormEvents_details-ftp_v1.0_d2020_c20261118.csv.gz">'
                '<a href="StormEvents_details-ftp_v1.0_d2014_c20261118.csv.gz">')
        self.assertEqual(newest_files(html, 2015, 2020), {
            2019: "StormEvents_details-ftp_v1.0_d2019_c20261119.csv.gz",
            2020: "StormEvents_details-ftp_v1.0_d2020_c20261118.csv.gz",
        })


class Prepare(unittest.TestCase):
    def test_tz_offsets(self):
        got = tz_offset_hours(pd.Series(["EST-5", "CST-6", "PST-8", None])).tolist()
        self.assertEqual(got[:3], [-5, -6, -8])
        self.assertTrue(pd.isna(got[3]))

    def test_pairs_stay_in_window_and_office(self):
        t = pd.to_datetime(["2020-01-01 00:00", "2020-01-01 01:00", "2020-01-01 02:00", "2020-01-05 00:00"])
        ev = pd.DataFrame({
            "begin_utc": t, "episode_id": ["A", "A", "B", "A"], "wfo": ["X", "X", "Y", "X"],
            "event_type": ["HAIL"] * 4, "cz_key": ["1"] * 4, "state": ["S"] * 4, "source": ["P"] * 4,
            "lat": [30.0, 30.1, None, 30.0], "lon": [-90.0, -90.0, None, -90.0], "split": ["train"] * 4,
        })
        pairs = build_pairs(ev)
        got = sorted(zip(pairs["i"], pairs["j"], pairs["y"]))
        if config.PAIRS_SAME_WFO_ONLY:
            # Only events 0 and 1 share an office within 48 h; event 3 is days later.
            self.assertEqual(got, [(0, 1, 1.0)])
        self.assertTrue((pairs["hours"] <= config.PAIR_WINDOW_H).all())


if __name__ == "__main__":
    unittest.main()
