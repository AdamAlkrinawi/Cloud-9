"""Paths and constants for the sf911 package. Change numbers here, not in the code."""
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_DIR = HERE / "_data"
RAW_DIR = DATA_DIR / "raw"
PREPARED_DIR = DATA_DIR / "prepared"
ARTIFACT_DIR = HERE / "_artifacts"

# SF open data, "Fire Department and Emergency Medical Services Dispatched Calls for Service"
API_URL = "https://data.sfgov.org/resource/nuek-vuh3.csv"
API_PAGE = 50_000
API_COLUMNS = [
    "rowid", "call_number", "unit_id", "incident_number", "call_type", "call_type_group",
    "received_dttm", "entry_dttm", "dispatch_dttm", "response_dttm", "on_scene_dttm",
    "available_dttm", "call_final_disposition", "original_priority", "priority",
    "final_priority", "number_of_alarms", "unit_type", "unit_sequence_in_call_dispatch",
    "als_unit", "battalion", "station_area", "box", "supervisor_district",
    "neighborhoods_analysis_boundaries", "case_location",
]

# Time split: train before VAL_START, validate until TEST_START, test after.
VAL_START = "2023-01-01"
TEST_START = "2024-01-01"

# Unit types grouped for the "units needed" head. Anything else counts as OTHER.
UNIT_GROUPS = ["ENGINE", "MEDIC", "TRUCK", "CHIEF", "RESCUE", "PRIVATE", "OTHER"]

# "Large response" target: the call needed at least this many units (3.2% of calls in Jan 2024).
LARGE_RESPONSE_UNITS = 5

# Real-time load features: calls received in the last N minutes.
LOAD_WINDOW_MIN = 60

# Candidate pairs for the link model: the later call against earlier calls within these limits.
LINK_WINDOW_MIN = 30
LINK_MAX_METRES = 2_000
LINK_NEG_KEEP = 0.25   # share of non-matching pairs kept (all matching pairs are kept)

# Demand model: look back one week, predict the next 3 hours.
DEMAND_LOOKBACK_H = 168
DEMAND_HORIZON_H = 3

# A category value seen fewer times than this in training becomes "unknown".
MIN_CATEGORY_COUNT = 5

SEED = 7
