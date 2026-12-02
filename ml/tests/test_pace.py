"""The live pace of reports: against a normal hour for a city of this size, learned from real calls."""
import unittest
from datetime import datetime, timedelta, timezone

from ml.pace import measure_pace, timing

TZ = timezone(timedelta(hours=2))
START = datetime(2026, 12, 3, 21, 30, tzinfo=TZ)


def reports(n, every_s, start=START):
    return [{"id": "P{}".format(i), "timestamp": (start + timedelta(seconds=i * every_s)).isoformat()} for i in range(n)]


class Pace(unittest.TestCase):
    def test_a_salvo_of_reports_is_a_surge(self):
        events = reports(20, 20)                    # 20 reports, one every 20 seconds
        now = START + timedelta(seconds=19 * 20)
        pace = measure_pace(events, [], now, 215_000)
        self.assertTrue(pace["learned"])
        self.assertEqual(pace["last_10_min"], 20)
        self.assertAlmostEqual(pace["mean_gap_s"], 20.0)
        self.assertTrue(pace["surge"])
        self.assertGreater(pace["times_normal"], 5)
        self.assertLess(pace["p_value"], pace["alpha"])
        self.assertGreater(pace["normal_gap_s"], pace["mean_gap_s"])

    def test_a_normal_trickle_is_not(self):
        events = reports(3, 600)                    # one report every 10 minutes
        pace = measure_pace(events, [], START + timedelta(minutes=21), 215_000)
        self.assertFalse(pace["surge"])
        self.assertLessEqual(pace["last_10_min"], 2)

    def test_the_normal_pace_grows_with_the_city(self):
        events = reports(2, 60)
        small = measure_pace(events, [], START + timedelta(minutes=1), 50_000)
        big = measure_pace(events, [], START + timedelta(minutes=1), 500_000)
        self.assertGreater(small["normal_gap_s"], big["normal_gap_s"])

    def test_incidents_inside_their_window_for_repeat_calls(self):
        events = reports(2, 60)
        listen = timing()["listen_min"]
        incidents = [{"id": "INC-P0", "event_ids": ["P0", "P1"]}]
        soon = measure_pace(events, incidents, START + timedelta(minutes=5), 215_000)
        self.assertEqual([r["incident_id"] for r in soon["listening"]], ["INC-P0"])
        self.assertEqual(soon["listening"][0]["reports"], 2)
        late = measure_pace(events, incidents, START + timedelta(minutes=listen + 5), 215_000)
        self.assertEqual(late["listening"], [])

    def test_nothing_yet(self):
        pace = measure_pace([], [], None, 215_000)
        self.assertFalse(pace["surge"])
        self.assertIsNone(pace["mean_gap_s"])


if __name__ == "__main__":
    unittest.main()
