# calls: what real 911 calls teach about place, time and the pace of calls

**Status:** trained and in use. The link model's sense of place and time (`real_calls`), the live pace of reports and
the surge alert (`ml/pace.py`) come from here.

`ml/sf911` found that San Francisco's fire and EMS records have no correlation labels: every call gets its own incident
number. The **police** side of the same 911 centre does: in "Law Enforcement Dispatched Calls for Service: Closed"
(data.sf.gov `2zdj-bwza`, public, no key, 8 million calls since 2015), a dispatcher can mark a call as a repeat of
another (`dup_cad_number`). That is the label: two calls are one incident when a dispatcher said so.

## The join by place and time

```
download.py   one CSV per month from the SF open-data API (standard library)   -> _data/raw/YYYY-MM.csv
prepare.py    every call against the earlier calls within 2 km and 2 hours      -> _data/prepared/<split>.csv
train.py      logistic regression + the timing numbers (scikit-learn)           -> ml/call_model.json
```

- **Reports:** calls from the public and what officers report themselves, with a place, about something happening.
  Parking tickets, tows, meetings, traffic stops and the like are left out (`config.NOT_INCIDENTS`).
- **Pairs:** each report against the reports before it within 2 km and 2 hours (a grid index, 500 m cells). 87% of
  the pairs the dispatchers joined fall inside that window. "Different incident" pairs are sampled (15%) and weighted
  back, so probabilities and precision are those of every pair the join produces.
- **What a pair holds:** only what is known when the later call comes in: metres and minutes apart, how many reports
  came in between, how many others were within 500 m in the hour before, whether the earlier call was still open, the
  kind of each. Never the final call type or the disposition.
- **Split by time:** train 2022-2024 (1.68 M calls, 2.17 M pairs, 3,709 same incident), choose on January-June 2025,
  test once on July-December 2025 (381,067 pairs, 542 same incident).

## Results (test months, never used for a choice)

| Place and time of two reports | AUC (95% range) | Average precision (95% range) |
|---|---|---|
| **This model** (place and time, chosen on validation) | **0.973** (0.967-0.981) | **0.137** (0.111-0.172) |
| The link model's place-and-time features before, learned from simulated scenarios | 0.964 (0.954-0.975) | 0.127 (0.102-0.161) |
| A fixed rule: within 100 m and 30 minutes | 0.754 | 0.021 |
| Place, time and the pace of calls (not shipped, see below) | 0.976 (0.969-0.983) | 0.118 (0.092-0.169) |

- **AUC 0.973:** given one pair that dispatchers marked as one incident and one that they did not, the model ranks the
  marked one higher 97% of the time. Average precision is low for every method because marks are rare (0.15% of the
  joined pairs) and dispatchers do not mark every repeat call: the label is a lower bound of "one incident".
- **The shape:** the log of the distance weighs most (-2.15), then the log of the time gap (-1.21); within 150 m and
  the same corner add a little. Two reports 50 m and 2 minutes apart are about 300 times more likely one incident than
  two reports 500 m and 30 minutes apart.
- **What the link model gets:** `real_calls`, this log-odds minus the log-odds of that reference pair (500 m, 30 minutes).

## The pace of calls: measured, used live, kept out of the link decision

On the validation months, counting the reports that came in between two calls (time measured in calls, not minutes)
and how busy the place was helps ranking (average precision 0.115 against 0.097), more in bursts (0.212 against 0.112 on
pairs reported at twice the normal pace, only 18 marked pairs). On the test months the difference is within noise.

It is still not in the link decision. On a normal day many calls in a few minutes are mostly unrelated incidents; in a
disaster many calls in a few minutes are mostly about the same few sites. San Francisco has almost no disasters to
learn that from, and with the pace in, the 3D simulator's missile salvo split a caller 70 m from an impact away from it.
So the pace is used where it is safe: live (`ml/pace.py`), to tell how fast reports come in against normal, to raise a
surge when that is more than chance, and to show the inference loop's runs (`backend/inference.py`).

## Timing numbers (`timing` in ml/call_model.json, training years)

- **Repeat calls:** after the first call of an incident, half of the repeat calls come within 8.4 minutes, 75% within 31,
  90% within 99 (`listen_min`: an incident inside it may still draw calls about the same thing).
- **The normal pace:** reports per hour per 100,000 residents, for each hour of the day: from 2.0 at 5 a.m. to 5.3 at
  5 p.m. (San Francisco, 827,526 residents, Census Bureau 2024). For a city of 215,000 at 9 p.m.: about 10 an hour,
  one every 6 minutes. Assumes the same rate per resident as San Francisco.
- **Surge:** that many reports in 10 minutes would happen by chance with probability below `alpha` = 0.0024 at the
  normal pace (chosen on validation so that normal days flag 1 window in 1,000; on the test months 2 in 1,000).

## Limits

- One city, police calls. The link model's other evidence (services, wording) is still learned on simulated scenarios:
  no real data labels it.
- Only 30% of the calls dispatchers point at are in the data (the rest were never dispatched), so many repeats are
  missed; the probabilities are low on purpose and the link model re-weights them.

## Run

```bash
python3 -m ml.calls.download        # 48 months, about 10 minutes, ~250 MB
python3 -m ml.calls.prepare         # about 1 minute
python3 -m ml.calls.train           # needs scikit-learn; writes ml/call_model.json
python3 -m ml.train                 # then the link model, which reads it
python3 -m unittest discover -s ml/calls/tests -t .
```
