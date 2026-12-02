# storms: link-model training on NOAA Storm Events

**Status:** 2015–2024 downloaded; no-location model trained (see "First results").

The SF dispatch data has no correlation labels: every call gets its own incident number (see
`ml/sf911/README.md`). This package trains the link model where the grouping is recorded by the people
who handled the events. **NOAA Storm Events** lists every significant weather event in the US. The
National Weather Service groups events from one storm system into an **episode** (`EPISODE_ID`).
For example, hail, wind damage and a flash flood can all be one episode.

That matches the question the link model answers in Cloud-9: *are these two reports symptoms of the same
cause?* It is public, has no account, has been kept since 1950, and is coded by NWS forecasters rather
than collected from news.

## Pipeline

```
download.py   newest "details" file per year from NCEI          -> _data/raw/*.csv.gz
prepare.py    events + candidate pairs, label = same episode     -> _data/prepared/
train.py      LinkModel from ml/sf911 on these pairs             -> _artifacts/link[-noloc].{pt,json}
```

- **Pairs:** each event against the earlier events that began within 48 hours. By default only events
  from the same NWS office are compared (see "Open question").
- **Inputs:** only what is known when an event starts: event type, county or zone type, who reported it
  (spotter, public, emergency manager...), magnitude, local hour, month, place. Plus pair features:
  distance, hours apart, same type, same county or zone, same state, same reporter type.
- **Never used:** deaths, damage and end times, which are known later. Also `EPISODE_NARRATIVE`, which is
  the same text for every event of an episode and would give the answer away.
- **Split by year:** train up to 2021, validate on 2022, test on 2023 and later.
- **Baseline:** "within 6 hours, and the same county or zone or within 50 km". The model has to beat it.
- **Neutrality:** recall and false-positive rate for each state, and the largest gap between states.
  `--no-location` drops absolute place (state, office, coordinates) but keeps relative place (distance,
  same zone). How far apart two reports are is evidence; which state they're in shouldn't be.

## Open question the data will answer

It isn't confirmed whether one episode can span several NWS offices. If episodes stay inside one office,
then a pair from two offices is "different episode" by definition, and training on such pairs would teach
office boundaries rather than storms. So pairs are compared within one office by default
(`PAIRS_SAME_WFO_ONLY`). `prepare.py` reports the share of episodes that span 2+ offices; if it's more
than 5%, set the flag to False.

## First results (no-location model, test = 2023–2024)

| | Model | Baseline (6 h, same zone or 50 km) |
|---|---|---|
| Precision | 0.916 | 0.895 |
| Recall | 0.929 | 0.227 |
| F1 | 0.922 | 0.362 |
| Average precision | 0.973 | |

- **Large differences between states.** Across 55 states and territories the false-positive rate differs by
  up to 0.81 and calibration error by up to 0.30. NWS offices draw episodes differently; this needs a
  per-office look before trusting the probabilities anywhere.
- **It does not transfer to city scale.** In `ml/sf911/demo.py`, a traffic collision 3.6 km and 11 minutes
  away from a building fire was linked to it with probability 0.996. For weather, 4 km in the same county
  within minutes almost always is the same storm; for city emergencies it isn't. Don't use this model to
  link city events without labels at city scale.

## Limits

- **Weather only.** The link model learns general cues (close in space and time, types that go together,
  several reporters), not city emergencies or cyber incidents. Check it on Cloud-9 scenarios before using it.
- **Many events have no coordinates** (zone-based events). For those the pair features fall back to
  "same county or zone".
- **An episode is a forecaster's judgment.** Offices may draw episode boundaries differently, which is
  one more reason for the per-state report.

## Run

```bash
python -m ml.storms.download --start 2015 --end 2024     # 10 files, about 140 MB gzipped
python -m ml.storms.prepare
python -m ml.storms.train
python -m ml.storms.train --no-location
python -m unittest discover -s ml/storms/tests -t .
```
