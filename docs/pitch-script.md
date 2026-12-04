# Cloud-9 pitch: who says what

Six minutes in total, then one minute of judges' questions. The script below runs about 5:05, so there is a small buffer.

| Speaker | Slides | Time |
|---|---|---|
| Nadav | 1-3: opening, the demo video, recap | 2:05 |
| Iloz | 4-5: the ML | 1:05 |
| Ofir | 6-7: the local LLM | 1:00 |
| Adam | 8-9: what else is in the system, conclusion | 0:55 |

## Nadav

**Slide 1: Cover** (0:25)

Good evening. We are Cloud-9: Nadav, Iloz, Ofir and Adam. We built a command center for the city of Beer Sheva, for the worst night it can have: a missile salvo, a cyber attack on the power grid, and hundreds of reports for one commander. Watch how Cloud-9 handles it.

**Slide 2: Demo video** (1:20)

[Play the video: cloud9t.mp4. It has its own voice-over, so say nothing. Move to the next slide when it ends.]

**Slide 3: What you just saw** (0:20)

So what did you see? Reports from every source came into one stream. The machine learning grouped them and ranked them by danger. A local AI recommended what to do. And the commander decided, with one click, and followed the ambulance to the scene. Iloz will show you how the ML works.

## Iloz

**Slide 4: The ML sorts the flood** (0:35)

Every new report runs through two trained models, inside our server. The first asks: are these two reports the same event? In this salvo it turned twenty-one reports into fourteen incidents. The second scores the danger. We trained it on seven hundred and seventy-eight thousand real 911 calls, and tested it on a full year it never saw: 0.947 AUROC for life-threatening calls. To be honest about it: the data is from San Francisco, so it needs validation on local data.

**Slide 5: It shows what fails next** (0:30)

The third engine looks forward. This is the city's dependency graph. Red is already down: the power control system that was attacked. Dashed is what we expect next: the water pumps, then the water supply in about fifteen minutes, then the 106 hotline. For each one it says when, how sure, and why. So the commander can act before the next service falls. Ofir.

## Ofir

**Slide 6: The AI words it. The commander decides.** (0:30)

The ML gives numbers. The AI turns them into words. It is Gemma 4, a small model that runs on this laptop. No cloud, nothing leaves the machine, and it keeps working during a cyber attack. We don't trust it blindly: every number and every id it writes is checked against the live data, and a sentence that fails is replaced. We tested its own opinion on twenty-four incidents: it agreed with the life-first rule in twenty, with zero unsafe picks.

**Slide 7: One small model, six jobs** (0:30)

One small model does six jobs. It writes the briefing you see at the top. It explains in one sentence why an action comes first. It drafts the message to the agency. It reads radio messages from the field, like 'we arrived'. And you can ask it questions. But it never acts alone: the commander approves every task. Adam.

## Adam

**Slide 8: Also in the system** (0:30)

There is more than we could show in a minute. Every field unit with its status, live on the map. A cyber view next to the physical events. A second scenario, an earthquake, on the same city. A debrief after the event that shows where the commander corrected the AI. And a one-page report for the mayor. All of it on one laptop, offline.

**Slide 9: Two things to remember** (0:25)

Two things to remember. One: Cloud-9 turns a flood of reports into a few clear decisions, in real time. Two: the ML and the AI are real, local and safe, and the commander always decides. Our next step is a pilot with the municipality, and validation on local data. Thank you. We are happy to take questions.

## If the judges ask

Slide 10 is a backup table: what is real and what is simulated.

- The danger score is trained on real 911 calls from San Francisco. It needs validation on local data.
- Report grouping learned place and time from real 911 calls; links by service and content come from simulated scenarios.
- The forecast of what fails next is a simulation over a dependency graph, not a trained model.
- The 3D city is the test world, not the product. The product only reacts to the reports it receives.
- The AI never acts by itself. The commander approves every task.
