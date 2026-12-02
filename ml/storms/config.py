"""Paths and constants for the storms package (NOAA Storm Events, link model)."""
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_DIR = HERE / "_data"
RAW_DIR = DATA_DIR / "raw"
PREPARED_DIR = DATA_DIR / "prepared"
ARTIFACT_DIR = HERE / "_artifacts"

# NCEI bulk files: one gzipped CSV per year; a year can have several versions ("_cYYYYMMDD").
LISTING_URL = "https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/"
FILE_PATTERN = r"StormEvents_details-ftp_v1\.0_d(\d{4})_c(\d{8})\.csv\.gz"

# Split by year: train, then choose epoch and threshold, then report.
VAL_YEAR = 2022
TEST_YEAR = 2023          # this year and later

# Candidate pairs: each event against earlier events that began within this many hours.
PAIR_WINDOW_H = 48
# Compare only events from the same NWS office. prepare.py measures how many episodes span offices;
# if episodes stay inside one office, a pair from two offices is "different episode" by construction,
# which would teach the model office boundaries, not storms.
PAIRS_SAME_WFO_ONLY = True
PAIR_NEG_KEEP = 1.0       # share of different-episode pairs kept (1.0 = all)

MIN_CATEGORY_COUNT = 5
SEED = 7
