"""Paths and numbers for the calls package. Change numbers here, not in the code."""
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW_DIR = HERE / "_data" / "raw"
PREPARED_DIR = HERE / "_data" / "prepared"
MODEL_FILE = HERE.parent / "call_model.json"

# San Francisco "Law Enforcement Dispatched Calls for Service: Closed" (DEM CAD, public, no key).
# One row per call. `dup_cad_number` is the dispatcher's own mark: this call repeats that call.
API_URL = "https://data.sf.gov/resource/2zdj-bwza.csv"
API_PAGE = 50_000
COLUMNS = ["cad_number", "dup_cad_number", "received_datetime", "close_datetime",
           "call_type_original", "call_type_original_desc", "priority_original", "onview_flag",
           "intersection_point", "analysis_neighborhood"]

# Split by time, never at random: the model is tested on months it never saw.
TRAIN = ("2022-01", "2024-12")
VALIDATION = ("2025-01", "2025-06")
TEST = ("2025-07", "2025-12")

# The join by place and time: each call against the earlier calls within these limits.
JOIN_MINUTES = 120
JOIN_METRES = 2000
GRID_METRES = 500             # the spatial index of the join
NEGATIVE_KEEP = 0.15          # share of "different incident" pairs kept for training (all "same" pairs are kept)
BUSY_METRES = 500             # "how busy is this place now": calls within this distance ...
BUSY_MINUTES = 60             # ... in the last this many minutes
SEED = 7

# Call types that are not an incident someone reports: parking tickets and tows (people call again about the
# same car for hours), meetings, standbys, an officer passing by, traffic stops, transports. Left out.
NOT_INCIDENTS = {"587", "588", "409", "905", "909", "416", "1030", "903", "585", "407", "908", "ARR", "919", "423"}
# Reports: calls from the public ("N") and what officers report themselves ("Y"), as Cloud-9 gets reports from
# the hotline and from the police. HSOC (outreach teams) is left out.
REPORTERS = {"N", "Y"}
