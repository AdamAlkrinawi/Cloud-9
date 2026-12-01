"""All tunable numbers of the ML layer, in one place.

Nothing here is learned from data: there is no labelled data to learn from.
Every number is a judgement call that the team can change (see docs/decisions.md, D6).
"""

# --- Risk/Impact score: weights from decision D6 (must sum to 1) -----------------
RISK_WEIGHTS = {
    "criticality": 0.30,   # how critical is the service that is hit
    "life_safety": 0.25,   # danger to life and security
    "population": 0.20,    # how many residents are affected
    "trend": 0.15,         # is it getting worse (cascade ahead, incident growing)
    "certainty": 0.10,     # how sure are we that the report is true
}

# How dangerous to life each category is at severity 5 (0..1).
HAZARD = {
    "security": 1.0,
    "emergency": 1.0,
    "disinformation": 0.8,   # a fake call to evacuate moves crowds
    "load": 0.6,
    "infrastructure": 0.4,
    "communications": 0.3,
    "cyber": 0.2,            # the SOC handles the attack; the commander handles its effects
}
DEFAULT_SEVERITY = 3

# Population below this counts as 0 on the population component (log scale up to the city).
POPULATION_FLOOR = 100
# The population component is never lower than the life-safety component. Without this, a fire
# with casualties in one building ranks below a city-wide service fault (measured: see ml/eval).
LIFE_SAFETY_FLOORS_POPULATION = True

# --- Grouping: when are two events part of the same incident ---------------------
# By default the link between two events is scored by the trained model in link_model.json
# (see ml/train.py). The numbers below are the rule-based scorer, used when that file is
# missing or USE_TRAINED_LINK_MODEL is False. They were chosen by ml/eval/calibrate.py.
USE_TRAINED_LINK_MODEL = True
TIME_FULL_MIN = 5.0        # within this gap, time does not weaken the link
TIME_HALFLIFE_MIN = 20.0   # after it, the link halves every N minutes
TIME_MAX_MIN = 120.0       # beyond this gap two events are never linked
GEO_SIGMA_M = 250.0        # distance at which the location evidence falls to ~0.6
W_GEO = 0.7                # how much each kind of evidence can contribute on its own
W_SERVICE = 0.9
W_SEMANTIC = 0.7
# Similar text links far-apart events only in domains where one cause reaches the whole city.
# A second fire across town is a different fire; a second telecom fault is probably the same one.
NETWORK_DOMAINS = ("telecom", "cyber")
LOCAL_REACH_M = 800.0      # for other domains, similar text counts within about this distance
LINK_THRESHOLD = 0.6       # links at or above this put two events in one incident
# Duplicate = the same occurrence reported again: same category, same spot, minutes apart.
DUPLICATE_GEO_M = 100.0
DUPLICATE_MAX_MIN = 5.0
DUPLICATE_SEMANTIC = 0.9   # without coordinates: same service and near-identical text instead

# --- Confidence ------------------------------------------------------------------
VERIFIED_DISCOUNT = 0.3    # a verified report keeps 30% of its source's doubt
CORROBORATION = 0.6        # how much an independent source at the same place adds
LOW_CONFIDENCE = 0.6       # below this the event is flagged "needs verification"

# --- Cascade forecast ------------------------------------------------------------
HORIZON_MIN = 60
DEFAULT_EDGE = {"impact": 0.8, "delay_min": 15, "backup_min": 0}
HOP_CONFIDENCE = 0.8       # confidence multiplier for every hop along the graph
MIN_NEW_DAMAGE = 0.15      # ignore forecast changes smaller than this
GROWTH_WINDOW_MIN = 15     # incident growth = reports that arrived in this window
