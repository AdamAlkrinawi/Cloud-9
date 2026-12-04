# sf911: training on real dispatch data (blueprint)

**Status:** initial blueprint. The code is written; nothing has been trained yet.

Everything in `ml/` so far was trained on simulated scenarios. This package trains the same kinds of
models on a real record of an emergency system: **San Francisco Fire/EMS Dispatched Calls for Service**
(dataset `nuek-vuh3` on data.sfgov.org, about 7.5M unit-dispatch rows, updated daily, public).

It is a **training-only** package. It needs PyTorch and pandas (`requirements.txt`). The runtime engine
(`ml/engine.py`) must stay on the standard library, so nothing in `ml/` imports from here. A model that
proves itself is exported to JSON and applied with the standard library, the same way `link_model.json` works.

## Why this dataset

Each row is one unit dispatched to one 911 call. The labels come from what dispatchers actually did,
not from news coverage or a simulator:

| Our problem | What the data records | Label we train on |
|---|---|---|
| Correlation: which reports are the same incident | **Not available here** (see "What the first month showed") | needs another source |
| Prioritization | `Original Priority` at intake, `Final Priority` after assessment, units sent | final priority is emergency (code 3); large response (5+ units) |
| Resource needs | Every unit sent: `Unit Type`, dispatch and release times | units needed per type; total unit-minutes the call ties up |
| What happens next | Calls by neighborhood and hour | calls per neighborhood and call group in each of the next 3 hours |
| Allocation, and freeing resources held by symptoms | (no label: a decision) | `allocate.py`: a rule-based planner over the model outputs |

## The pipeline

```
download.py   monthly CSVs from the SF open-data API      -> _data/raw/YYYY-MM.csv
prepare.py    units -> calls -> pairs, hourly counts       -> _data/prepared/
train.py      --task triage | link | demand                -> _artifacts/<task>.pt + metrics JSON
allocate.py   model outputs -> suggested assignments (standard library, no learning)
```

### The three models (`models.py`)

1. **TriageModel**, one encoder with four heads, for each call at intake time:
   P(final priority is emergency), P(large response: 5+ units), expected units per unit type (Poisson), and
   unit-minutes (log-normal).
2. **LinkModel**, a symmetric pair model: both calls go through the same encoder, plus pair features
   (distance, minutes apart, same call type, same box). Output: P(same incident).
3. **DemandModel**, a GRU over the last 7 days of hourly counts for a neighborhood. It predicts the next
   3 hours for each call group (Poisson).

The inputs are only what is known **when the call comes in**: call type, original priority, place, time,
and how many calls arrived in the last hour city-wide and in the neighborhood. Final priority, alarms,
units and outcome are targets, never inputs.

## Keeping it neutral

- **Split by time, not at random.** Train before 2023, validate on 2023, test on 2024. A random split lets
  the model see the same incidents and the same week on both sides. Pairs and hourly windows are split by
  the time of the later item.
- **Vocabularies and normalization come from the training years only.**
- **Every model is compared with a simple baseline.** Triage against the dispatcher's own original
  priority. Demand against "same hours last week". If a model doesn't beat its baseline, it doesn't ship.
- **Per-neighborhood report.** For triage, `train.py` writes calibration, predicted vs actual emergency
  rate, and recall of large responses **for each neighborhood**, and the largest gap between neighborhoods.
  Dispatcher decisions can carry habits that differ by area. A model trained on them can copy those habits,
  so this report has to be read before the model is used.
- **Run with and without location.** `--no-location` drops every place feature (neighborhood, station
  area, battalion, box, district, coordinates). If the per-neighborhood gaps shrink a lot without location,
  the model was learning the place rather than the emergency.

## What the first month showed (January 2024)

31,694 unit rows, 15,136 calls, every call with a location.

- **No correlation labels.** Every call has its own `Incident Number`: 0 incidents with two or more
  calls. Only 7 calls ended as "Duplicate", and they don't say which call they duplicate. San Francisco
  seems to fold repeat calls into the first call before they get a number. So the **link model can't be
  trained on this data**, and `train.py --task link` stops with a message. Correlation labels need another
  source: GUIDE (alerts grouped into incidents), NOAA Storm Events (events grouped into episodes), or the
  PNNL outage dataset (outages linked to the event that caused them).
- **2+ alarms is too rare** (1 call in 15,136), so the severity target is **5 or more units sent**
  (484 calls, 3.2%).
- **Priorities:** final priority is 3 (emergency) for 60% of calls and 2 for the rest. Original priority
  also uses 1, A, B, C, E and I, which stay categories as they are.
- **Unit types** outside the groups in `config.UNIT_GROUPS` (CP, BLS, SUPPORT, INVESTIGATION) count as OTHER.

## First triage results (2019–2024, test = 2024)

956,838 calls (train 605,555 / val 172,599 / test 178,684). Still 0 incidents with 2+ calls over all six
years; 3.1% large responses.

Probabilities are recalibrated on the validation year (Platt scaling, `metrics.platt_fit`); thresholds
are also chosen on validation. Nothing is fitted on 2024.

| Test 2024 | With location | Without location | Call type alone | Original priority |
|---|---|---|---|---|
| Emergency AUROC | 0.981 | 0.980 | 0.640 | 0.869 |
| Emergency F1 | 0.949 | 0.951 | 0.734 | 0.864 |
| Emergency calibration error | 0.018 | 0.022 | 0.059 | |
| Large response AUROC | 0.886 | 0.873 | 0.712 | |
| Large response average precision | 0.464 | 0.448 | 0.375 | |
| Large response F1 (precision / recall) | 0.485 (0.62 / 0.40) | 0.467 (0.59 / 0.39) | 0.472 (0.86 / 0.33) | |
| Large response calibration error (before → after) | 0.238 → 0.006 | 0.257 → 0.009 | 0.007 | |
| Units needed, Poisson deviance (lower is better) | 0.376 | 0.382 | 0.466 | |
| Neighborhood gap, emergency recall | 0.081 | 0.080 | | |
| Neighborhood gap, large-response recall | 0.588 | 0.471 | | |
| Neighborhood gap, large-response calibration | 0.028 | 0.016 | | |

What to take from this:
- **Emergency: the model adds real information.** Call type alone gets 0.64 AUROC and the dispatcher's
  original priority 0.87; the model gets 0.98. It combines the two with time and load.
- **Large response: better ranking, not better yes/no.** The model ranks calls much better (AUROC 0.87 vs
  0.71), but at a single cut-off it is no better than looking up the call type (F1 0.467 vs 0.472). Use the
  probability to order calls, not as an alarm.
- **Location adds little accuracy and most of the calibration gap.** Before recalibration, with location,
  Treasure Island got a predicted 54% large-response rate against an actual 5%. Prefer `--no-location`.
- **A large recall gap remains without location.** Explained below.

### Where the neighborhood recall gap comes from (`analyze_gaps.py`, no-location model, large response)

2024 has 5,229 large responses; the model flags 39% of them. Among the 35 neighborhoods with 30+ large
responses, recall runs from 23% (South of Market) to 66% (Lone Mountain/USF), a gap of 0.43.

1. **It is not noise.** Shuffling neighborhood labels gives a gap of 0.25 on average and above 0.34 only
   5% of the time; 0.43 happened in 1 of 1,000 shuffles.
2. **It is entirely the call-type mix.** Expected recall from each neighborhood's own mix of call types
   matches actual recall with correlation 0.98, and no neighborhood is more than 6 points off. Shuffling
   within call type produces the same gap by chance (p = 0.43). Nothing is left that is linked to the
   neighborhood itself.
3. **The real problem is a call type the model cannot see.** At the chosen threshold the model flags
   **every** structure fire and water rescue, and **none** of the 2,233 large responses to medical
   incidents (43% of all large responses). In South of Market and the Tenderloin, 95% of large responses
   are not fires, so the model misses most of them there.

So the model is not treating places differently. The gap comes from one city-wide cut-off, and it lands
on the neighborhoods where most large responses are medical.

**Ranking inside each call type** (2024, no-location model; AUROC 0.5 and lift 1 = random order):

| Call type | Calls | Large | Rate | Highest predicted | AUROC | Lift | AUROC, original priority alone |
|---|---|---|---|---|---|---|---|
| Medical incident | 129,727 | 2,450 | 1.9% | 23% | **0.80** | **4.6×** | 0.77 |
| Structure fire / smoke | 1,812 | 1,544 | 85% | 94% | 0.48 | 1.0× | 0.51 |
| Traffic collision | 4,310 | 493 | 11% | 51% | 0.71 | 2.2× | 0.51 |
| Alarms | 16,631 | 348 | 2.1% | 7% | 0.54 | 1.1× | 0.50 |
| Water rescue | 152 | 143 | 94% | 96% | 0.72 | 1.0× | 0.64 |

- **The model is not blind to large medical responses; the cut-off is.** Inside medical calls it ranks
  well (AUROC 0.80, 4.6× better than random at finding them, a bit better than original priority's 0.77).
  But a medical call never goes above 23%, and the city-wide cut-off is 27%, so none get flagged.
- **Inside structure fires and alarms it ranks no better than random.** For fires that matters little:
  85% of them get 5+ units anyway, by protocol.
- **What to change:** don't show large response as one yes/no against a city-wide cut-off. Show it relative
  to the call type ("4× the usual rate for a medical call"), or choose one cut-off per call type on the
  validation year.

### Per-call-type cut-offs (now the default in `train.py`)

`train.py` now picks a large-response cut-off for each call type with 30+ large responses in 2023
(5 types: medical 4.6%, traffic collision 10.4%, alarms 1.9%, other 26.7%, structure fire 49.7%); the
rest keep the city-wide cut-off. Saved in the checkpoint as `thresholds.large_by_call_type`;
`analyze_gaps.py` uses them unless `--city-wide` is given.

| Test 2024, no-location model | City-wide cut-off | Per-call-type cut-offs |
|---|---|---|
| Recall (share of large responses flagged) | 39% | **64%** |
| Precision (share of flags that were large) | 59% | **19%** |
| F1 | 0.47 | 0.29 |
| Medical large responses flagged | 0% | 48% |
| Neighborhood recall gap (30+ large responses) | 0.43 | 0.32 |
| Could the gap be chance? (permutation p-value) | no (p = 0.001) | **yes (p = 0.11)** |

- **The neighborhood gap is now within what chance produces.** South of Market and the Tenderloin are no
  longer at the bottom. The lowest recall is now in neighborhoods with few large responses and wide
  uncertainty (Treasure Island: 34 large responses, 0.50, range 0.34–0.66).
- **The price is false alarms.** Flags go up a lot and only 1 in 5 is a real large response, because large
  medical responses are rare (1.9%) and the model is only 4.6× better than random at finding them.
- **How to use it:** as a "check this call" marker in a ranked queue, not as a trigger for sending units.
  The commander still approves every action (`suggested_tasks` only).

## Demo (`demo.py`)

`python -m ml.sf911.demo` takes consecutive **real calls from 2024** (the held-out year), runs them
through the trained triage model, the NOAA link model and `allocate.py`, and prints most dangerous
event, priority order, correlations, root cause and symptoms, and a unit plan, each next to what really
happened. Inputs are only the intake fields; no free text, no keyword matching, no language model.
Output: `_artifacts/demo-output.json`. Options: `--random-start`, `--at "2024-05-03 10:20"`, `--n 4`.

Run with the defaults (seed 7; 13 Dec 2024, 18:30–18:35):

| Call | Predicted | What happened |
|---|---|---|
| E1 structure fire, Hayes Valley | emergency 100%, 5+ units 60% (flagged), about 6 units | emergency, 12 units |
| E2 medical, Tenderloin | emergency 97%, 5+ units 3%, about 2 units | emergency, 2 units |
| E3 medical, Mission | emergency 97%, 5+ units 3%, about 2 units | emergency, 3 units |

- **Priority order matches** what happened (fire first). E2 and E3 get identical scores: same call type,
  same priority, same minute, and the no-location model has nothing else to tell them apart.
- **Units are under-predicted for the fire** (about 6 expected, 12 sent): the model predicts the typical
  response, and this one escalated.
- **The weather link model failed on real calls, so it is now off by default.** With it on
  (`--weather-link`), three unrelated calls 1.4–2.2 km apart in three neighborhoods were all linked
  (0.998–0.999), and the planner treated both medical calls as symptoms of the fire and planned **no unit
  for two real emergencies**. Now every call is its own incident and `correlations` says it is not
  available, until a link model is trained on city-scale labels.
- **Planner rules** (`allocate.py`, choices, not trained): incidents within `TIE_MARGIN` (1 risk point) of
  the highest remaining risk count as a tie, and the call that came in first is served first. When no unit
  of the needed type is free, `SUBSTITUTES` may cover it (a private ambulance for a medic need, marked
  `"covers": "MEDIC"`; it may be basic rather than advanced life support).
- **With linking off and these rules,** the plan sends 2 engines, a truck, a chief, a rescue and a medic
  to the fire; an engine and a medic to E2 (called 18:32, served before E3, risk equal to 0.003); and the
  private ambulance to E3 in place of a medic. Still short: a truck and a chief for the fire, an engine
  for E3 (the simulated pool has 3 engines and 2 medics).

## The team's grouping model on real calls (`false_links.py`)

`python -m ml.sf911.false_links` replays real 2024 calls (every 7th day: 53 days, 26,135 calls,
1,161,469 pairs within 120 minutes) through the team's code path unchanged: `ml.grouping.pair_evidence`,
`ml/link_model.json` (trained on generated scenarios, threshold 0.75) and `ml.grouping.build_incidents`.
Each SF call is its own incident and SF dispatched units to each, so a link is, as a rule, a false merge.
Links within 150 m and 10 minutes are counted apart, because two calls about one occurrence would look
like that. SF call types are English, so the team's Hebrew lexicon finds no shared wording; `--text
same-type` is the stress test where calls of the same type count as identical wording.

| 53 days of 2024 | Text as read today | Same type = same wording |
|---|---|---|
| Pairs linked | 376 (0.03%) | 964 (0.08%) |
| Linked within 150 m and 10 min | 372 | 509 |
| Linked 150–700 m apart | 5 | 242 |
| Linked more than 700 m or 30 min apart | 0 | 0 |
| Calls merged into another call's incident | 715 (2.7%) | 1,757 (6.7%) |
| Largest incident in a day (median / max) | 2 / 4 | 3 / 6 |
| Most common link | two medical calls (240) | two medical calls (782) |

- **No far links and no runaway chaining.** The learned "far apart" penalty holds on real data; this is the
  failure the NOAA model had and this model does not.
- **Same-spot medical calls get merged.** Most links are two medical calls in one building minutes apart:
  usually two patients, each sent their own units by SF. `allocate.py` sizes a merged incident by its
  most demanding report, so the second patient would get nothing.
- **Similar wording stretches links to 700 m.** With matching wording, links 150–700 m apart go from 5 to
  242. Hebrew reports that share a domain word (נפגע, שריפה) would behave like this, so real Beer Sheva
  operation sits between the two columns.

**After the link model read real police calls (`real_calls`, commit `d00c58a`).** Same 53 days, same code
path, with the engine's report context (reports in between, how busy the place was). Output:
`_artifacts/false-links-*-realcalls.json`.

| 53 days of 2024 | Before, text as today | After, text as today | Before, same wording | After, same wording |
|---|---|---|---|---|
| Pairs linked | 376 | 435 | 964 | 1,165 |
| Within 150 m and 10 min | 372 | 376 | 509 | 508 |
| Within 150 m, 10–30 min apart | 4 | 56 | – | – |
| 150–700 m apart | 5 | 3 | 242 | 210 |
| 30–120 min apart | 0 | 0 | 0 | 91 |
| Calls merged into another's incident | 715 (2.7%) | 831 (3.2%) | 1,757 (6.7%) | 2,080 (8.0%) |
| Largest incident in a day | 4 | 3 | 6 | 6 |

- **Same spot, longer window.** The real-calls input learned from police dispatchers, who mark repeat calls up
  to about 99 minutes after the first. So the link model now joins same-spot reports further apart in time,
  and slightly fewer reports a few hundred metres apart.
- **On fire and EMS calls that adds merges.** Two medical calls in one building half an hour apart were
  dispatched separately by SF; police repeat calls at one address often are one ongoing incident. What
  "one incident" means depends on the kind of event, and the real-calls input does not know the kind.

## Known limits

- **One city, one agency (fire and EMS).** No police, utilities or cyber. A second city (NYC FDNY/EMS
  dispatch) is the natural test of whether this generalizes.
- **Who calls 911 is not everyone who needs help.** The data shows reported emergencies only.
- **2020 changed the patterns** (COVID). It stays in training, but the test years are 2024.

## Run

```bash
pip install -r ml/sf911/requirements.txt
python -m ml.sf911.download --start 2019-01 --end 2024-12      # about 2 GB; one file per month
python -m ml.sf911.prepare
python -m ml.sf911.train --task triage
python -m ml.sf911.train --task triage --no-location
python -m ml.sf911.train --task link
python -m ml.sf911.train --task demand
python -m unittest discover -s ml/sf911/tests -t .
```

Use `--start 2024-01 --end 2024-01` first to check the schema and the merged-call counts on one month.
