# Attack simulations

Simulated services that get attacked and report themselves to Cloud-9 with `POST /events`
(one event per attack, following `data/schema/event.schema.json`, `category: "cyber"`,
`source_reliability: 1.0`, `verified: true`). The dashboard then lists the service as under attack.

| Page | Attack | Target service | Event id |
|---|---|---|---|
| `index.html` | attack picker: press **LAUNCH ATTACK** and choose one | | |
| `ransomware.html` | ransomware, confirmed by an encrypted decoy (canary) file | `svc-telephony` | `E8-RANSOM` |
| `ddos.html` | DDoS, confirmed by a hidden trap URL + half-open connections | `svc-public-alerts` | `E9-DDOS` |

## Run

```bash
./dev.sh                                         # backend on :8000
cd data/simulations && python3 -m http.server 5500
# open http://localhost:5500  (another backend: http://localhost:5500/?api=http://<ip>:8000)
```

In each simulation press the 4 attack buttons in order. "Choose another attack" goes back to the picker,
so you can put several services under attack. Posting the same event id again replaces the event.
