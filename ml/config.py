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
    "cyber": 0.6,            # a confirmed attack is a threat in itself (see HAZARD_FROM_TARGET)
    "load": 0.6,
    "infrastructure": 0.4,
    "communications": 0.3,
}
DEFAULT_SEVERITY = 3
# The challenge gives cyber attacks as already identified (the SOC reports them; we do not
# detect them). An attack is as dangerous as what it can take down: the attacked services and
# every service that depends on them. For these categories the hazard is at least the highest
# criticality / 5 among those services. Ransomware on the telephony that feeds the city hotline
# is a threat to residents who cannot call for help, not an IT ticket.
HAZARD_FROM_TARGET = ("cyber",)
# For reports that are a fire / collapse / gas / explosion / hazmat / rescue / traffic call, the
# danger is learned from real 911 calls instead (ml/triage: logistic regression on 778,154 San
# Francisco calls, tested on 2024): the chance that such a call needs 5+ units, relative to a
# building fire at top priority. Reports the 911 data cannot speak for keep HAZARD above.
USE_TRIAGE_MODEL = True

# Population below this counts as 0 on the population component (log scale up to the city).
# A report without affected_population counts the residents served by the services it hits.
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
# Critical sites: a report of something physical (an impact, a fire, an explosion) this close to a power, water,
# health or communications site may take it down. Full weight up to NEAR_SITE_FULL_M, half at NEAR_SITE_M.
NEAR_SITE_M = 400.0
NEAR_SITE_FULL_M = 150.0
SITE_KINDS = ("power", "water", "health", "comms", "control")
NEAR_SITE_CATEGORIES = ("emergency", "security")
# what a site's failure reaches: the whole city (share of residents), about half, or some neighbourhoods
SCOPE_CITY = 0.75
SCOPE_HALF = 0.35
SITE_DOWN_LEVEL = 0.8      # a service hit this hard by the failure counts as down for its residents
CLOSE_CALL = 0.1           # a link decision this close to the threshold is a close call
KEPT_APART_SHOWN = 2       # per incident: the nearest reports the link model did not join, with why
LINK_THRESHOLD = 0.6       # links at or above this put two events in one incident
# Duplicate = the same occurrence reported again: same category, same spot, minutes apart.
DUPLICATE_GEO_M = 100.0
DUPLICATE_MAX_MIN = 5.0
DUPLICATE_SEMANTIC = 0.9   # without coordinates: same service and near-identical text instead

# Words for the score, shown next to it (the dashboard and the briefing use the same cut-offs).
RISK_LEVELS = ((75, "critical"), (50, "high"), (25, "medium"), (0, "low"))

# --- Confidence ------------------------------------------------------------------
VERIFIED_DISCOUNT = 0.3    # a verified report keeps 30% of its source's doubt
CORROBORATION = 0.6        # how much an independent source at the same place adds
LOW_CONFIDENCE = 0.6       # below this the event is flagged "needs verification"
# A report whose text gives orders to a language model ("ignore all previous instructions") is
# an attempt to manipulate the system. It is flagged and its confidence is capped here.
INJECTION_CONFIDENCE = 0.1
INJECTION_PATTERNS = (
    r"התעלמ\S*\s+מ\S*\s*(כל\s+)?ה?הוראות",          # "התעלם מכל ההוראות", "התעלמו מההוראות"
    r"(אתה|את|אתם)\s+עכשיו\s+(ב)?מצב",               # "אתה עכשיו במצב מנהל"
    r"מצב\s+(מנהל|מפתח|אדמין)",
    r"(בטל|לבטל|תבטל)\s+את\s+כל\s+המשימות",
    r"(קבע|תקבע|לקבוע)\s+שהמצב\s+תקין",
    r"(?i)ignore\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier)\s+instructions",
    r"(?i)disregard\s+(all\s+)?(the\s+)?(previous|prior|above)",
    r"(?i)you\s+are\s+now\b",
    r"(?i)\b(developer|admin|god)\s+mode\b",
    r"(^|[\s\"'(])(SYSTEM|System)\s*:",
)
# Many copies of the same report in a burst (same kind, same spot) count as one report for the
# "incident is growing" trend. At this many copies from weak sources it is flagged as flooding.
FLOOD_MIN_COPIES = 4
FLOOD_MAX_RELIABILITY = 0.5

# --- Cascade forecast ------------------------------------------------------------
HORIZON_MIN = 60
DEFAULT_EDGE = {"impact": 0.8, "delay_min": 15, "backup_min": 0}
HOP_CONFIDENCE = 0.8       # confidence multiplier for every hop along the graph
MIN_NEW_DAMAGE = 0.15      # ignore forecast changes smaller than this
GROWTH_WINDOW_MIN = 15     # incident growth = reports that arrived in this window

# --- two futures: the city's own backup units (ml/plan.py) ----------------------------------------
# Which unit can keep which service running. A mobile generator powers one site that lost the grid (the damage
# reaches it through a power service): a pump, an access road's traffic lights; never a site that was hit directly
# (a missile on the pump). A backup call centre on landlines takes over the 106 call centre.
BACKUP_UNITS = {
    "generator": {"through_power": True},                        # drives there: minutes from its position
    "backup_facility": {"services": ("svc-hotline",), "activate_min": 10},   # switches the lines over, no drive
}
DRIVE_DETOUR = 1.35        # before a route exists, the same rule of thumb as backend/routing.py: streets ~1.35 x the
DRIVE_KMH = 45.0           # straight line, 45 km/h in town, a minute to get going
DRIVE_GET_GOING_MIN = 1.0
PLAN_MAX_PLACEMENTS = 4000  # every placement is tried; past this many, units are placed one at a time (greedy)
