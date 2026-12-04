# איך כל תת-צוות מתחבר למערכת

המסמך הזה הוא החוזה בין תתי-הצוותים. מי שכותב קוד (אדם או סוכן AI) קורא אותו לפני שהוא מתחיל.

## התמונה הכללית

```
data / סימולטור 3D / דפי מתקפה ──POST /events──▶  backend (FastAPI, פורט 8000)  ──WS /live──▶  frontend
                                                     │        ▲
                                                     ▼        │ GET /state, POST /tasks, POST /what-if
                                                    ml        │ GET /briefing, GET /incidents/{id}/advice, POST /ask
                                         (קורלציה, ציון, תחזית)
                                                     │
                       ai (ברקע, מודל שפה מקומי ב-Ollama): build_briefing(state), build_advice(state, id)
                                    └── מאגר נהלים: ai/knowledge.py (SQLite, חיפוש טקסט מלא)
```

- **יש שרת אחד בלבד:** `backend/`, FastAPI. אף תת-צוות לא מקים שרת משלו, וגם לא שרת mock.
- **יש אובייקט מצב אחד:** מה ש-`GET /state` מחזיר. ה-frontend מצייר אותו וה-AI בונה ממנו את התדריך.
- **יש סכמת אירוע אחת:** `data/schema/event.schema.json`. ה-backend דוחה כל אירוע שלא עומד בה.
- **אדם בלולאה:** המערכת רק מציעה משימות. שום דבר לא קורה עד שהמפקד מאשר.

## הרצת השרת (כל אחד, על המחשב שלו)

macOS / Linux, מתיקיית השורש של הריפו:

```bash
./dev.sh
```

הסקריפט יוצר סביבה וירטואלית בהרצה הראשונה, מתקין תלויות ומפעיל את השרת. ידנית, או ב-Windows:

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt          # Windows: .venv\Scripts\pip
.venv/bin/uvicorn backend.main:app --reload --port 8000    # Windows: .venv\Scripts\uvicorn
```

ואז, בטרמינל אחר, טוענים את תרחיש ההדגמה:

```bash
curl -X POST "http://localhost:8000/scenario/start?speed=20"
```

- כתובת בסיס: `http://localhost:8000`
- תיעוד אינטראקטיבי של כל הנתיבים, עם הסכמות: `http://localhost:8000/docs`
- `speed=20` מזרים את התרחיש פי 20 מהר מהמציאות (5 דקות ב-15 שניות). `speed=0` טוען הכול בבת אחת.
- CORS פתוח לכל מקור, אז frontend שרץ על פורט אחר יכול לפנות ישירות.
- שרת אחד לכל הצוות על אותה רשת: `./dev.sh --lan`, והשאר פונים ל-`http://<ה-IP של המחשב>:8000`.
- נדרש Python 3.9 ומעלה.

**ה-AI המקומי (אופציונלי, ההדגמה עובדת גם בלעדיו):** [Ollama](https://ollama.com) עם המודל הקטן `gemma4:e2b`
(`ollama pull gemma4:e2b`, כ-4.6GB, פעם אחת). השרת מזהה אותו לבד ב-`http://localhost:11434`, ובוחר את הראשון
שמותקן מתוך `gemma4:e2b`, `gemma4:latest` (הקטן קודם: המפקד מחכה לתשובה). בלי Ollama,
`/briefing` מחזיר תדריך גיבוי ו-`/incidents/{id}/advice` מחזיר את המשימה המוכנה ואת צעדי הנוהל בלי ניסוח של מודל.
משתני סביבה: `CLOUD9_LLM_MODEL` (לבחור מודל אחר), `OLLAMA_HOST`, `CLOUD9_AI=off` (מכבה את המודל).

**הממשק:** `cd frontend && npm install && npm run dev`, ואז http://localhost:5173 (לוח הבקרה) ו-
http://localhost:5173/simulator.html (הסימולטור התלת-ממדי). אחרי `npm run build` השרת מגיש את שניהם
גם ב-http://localhost:8000. דפי מתקפות הסייבר: http://localhost:8000/simulations/

## דוגמאות אמיתיות: `docs/examples/`

התשובות האמיתיות של השרת על תרחיש ההדגמה, כקובצי JSON. **אם צריך דאטה לפיתוח בלי שרת, משתמשים בקבצים האלה ולא ממציאים מבנה.**

| קובץ | מה הוא |
|---|---|
| `state.json` | `GET /state` אחרי שכל 7 האירועים נכנסו. זה גם מה שמגיע ב-`WS /live`. |
| `state-after-task-done.json` | אותו מצב אחרי שמשימה אושרה, שויכה והושלמה |
| `live-message.json` | הודעה אחת מ-`WS /live`, כולל המעטפת |
| `briefing-fallback.json` | `GET /briefing` בלי מודל שפה (או בזמן שהמודל עוד כותב). אותו מבנה כמו תדריך ה-AI. |
| `briefing-ai.json`, `advice-ai.json` | תשובות אמיתיות של המודל המקומי על אותו מצב: התדריך, וההמלצה לתקרית הסייבר |
| `advice-procedures.json` | `GET /incidents/{id}/advice` בלי מודל: המשימה המוכנה, הנהלים שנשלפו מהמאגר וצעדיהם |
| `state-quake.json`, `briefing-quake-fallback.json` | רעידת האדמה בבאר שבע: 13 דיווחים, 9 תקריות |
| `state-quake-field.json` | אותה רעידה אחרי ששתי יחידות נשלחו: פלוגת החילוץ בדרך, מד״א דיווח שהגיע ומחכה לאישור, והודעת קשר אחת שלא סווגה |
| `field-report-request.json`, `field-report-response.json`, `arrival-request.json` | `POST /field-reports` (הודעת קשר והסיווג שלה), ואישור הגעה ב-`POST /tasks/{id}/arrival` |
| `event-request.json`, `event-response.json` | `POST /events` |
| `task-approve-request.json`, `task-response.json` | אישור משימה מוצעת ב-`POST /tasks` |
| `what-if-request.json`, `what-if-response.json` | `POST /what-if` |

מייצרים אותם מחדש אחרי כל שינוי בתשובות: `.venv/bin/python -m backend.export_examples`
(התשובות של המודל: `--record-ai`, עם Ollama רץ).

## אובייקט המצב (`GET /state`, וגם בכל הודעה ב-`WS /live`)

הדוגמה המלאה ב-`docs/examples/state.json`. המבנה, עם פריט אחד מכל רשימה:

```json
{
  "generated_at": "2026-12-03T10:23:00+02:00",
  "scenario_id": "scenario-1020",
  "priority": ["E5", "E2", "E3", "E7", "E6", "E1", "E4"],
  "events": [{
    "id": "E5", "timestamp": "...", "source": "police", "category": "security",
    "title": "...", "location": { "lat": 31.2455, "lng": 34.7955, "area": "מרכז" },
    "status": "new", "verified": true,
    "incident_id": "INC-E4",
    "related_event_ids": ["E4", "E7"],
    "duplicate_of": [],
    "confidence": { "value": 0.98, "base": 0.97, "corroborated_by": ["E4"], "flags": [] },
    "risk": {
      "score": 94.3, "level": "critical",
      "components": { "criticality": 100, "life_safety": 100, "population": 100, "trend": 63.2, "certainty": 98 },
      "explanation": "ציון 94: בעיקר קריטיות השירות 100 וסכנת חיים וביטחון 100. ..."
    }
  }],
  "incidents": [{
    "id": "INC-E4", "event_ids": ["E4", "E5", "E7"], "lead_event_id": "E5",
    "label": "אירוע ביטחוני בכיכר המרכזית", "score": 94.3, "standalone": false,
    "explanation": "אותו מקום (כ-73 מטר); תוכן דומה (crowd)",
    "links": [{ "a": "E4", "b": "E5", "score": 1.0, "kind": "related", "reasons": [],
                "scorer": "model", "threshold": 0.75, "logit": 8.2,
                "why": [{ "feature": "near", "label": "קרובים במקום (עד כ-150 מ׳)", "detail": "73 מ׳",
                          "value": 0.888, "weight": 5.962, "effect": 5.29 }],
                "evidence": { "metres": 73, "minutes": 1.0, "services": [], "semantic": 0.63,
                              "domains": ["crowd"], "same_category": false } }],
    "kept_apart": [{ "event_id": "E4", "other_event_id": "E2", "other_incident_id": "INC-E1", "score": 0.011,
                     "scorer": "model", "threshold": 0.75, "logit": -4.54,
                     "why": [{ "feature": "recent", "label": "קרובים בזמן", "detail": "הפרש של 1 דק׳",
                               "value": 0.905, "weight": 3.184, "effect": 2.88 }], "evidence": { "metres": null, "minutes": 1.0 } }]
  }],
  "services": [{
    "id": "svc-hotline", "name": "מוקד עירוני", "criticality": 5, "population_served": 210000,
    "location": { "lat": 31.251, "lng": 34.788, "area": "מרכז" },
    "status": "down", "protected": false, "degradation_now": 0.8, "degradation_expected": 0.8,
    "event_ids": ["E3"], "depends_on": ["svc-telephony"]
  }],
  "forecast": [{
    "service_id": "svc-water-supply-d", "service_name": "אספקת מים — שכונה ד׳",
    "within_minutes": 29, "already_likely": false, "expected_degradation": 0.54,
    "criticality": 5, "population": 18000, "confidence": 0.76,
    "chain": ["svc-water-pump-d", "svc-water-supply-d"], "event_ids": ["E6"],
    "text": "אספקת מים — שכונה ד׳: צפוי להיפגע בתוך כ-30 דקות (18,000 תושבים). ..."
  }],
  "suggested_tasks": [{
    "id": "hotline-backup:svc-hotline",
    "title": "העברת המוקד לקווים חלופיים", "priority": "critical",
    "event_ids": ["E3"], "reason": "מוקד עירוני: מושבת",
    "life_rank": 13, "life_kind": "lifeline",
    "life_why": "התושבים לא מגיעים למוקד: מי שבסכנה לא יכול לבקש עזרה.",
    "suggested_resource_id": "res-backup-hotline",
    "suggested_resource_name": "מוקד חלופי (קווי טלפון רגילים)",
    "resource_type": "backup_facility",
    "action": { "type": "backup", "service_id": "svc-hotline" },
    "impact": { "services_protected": ["svc-hotline", "svc-public-alerts"],
                "residents_protected": 210000, "harm_avoided_pct": 52 }
  }],
  "tasks": [{
    "id": "T1", "title": "...", "priority": "critical", "status": "assigned",
    "event_ids": ["E3"], "resource_id": "res-backup-hotline", "deadline": null,
    "suggestion_id": "hotline-backup:svc-hotline",
    "action": { "type": "backup", "service_id": "svc-hotline" },
    "created_at": "2026-12-03T10:23:00+02:00"
  }],
  "resources": [{ "id": "res-generator-d", "type": "generator", "name": "גנרטור נייד", "status": "available" }],
  "city": { "name": "באר שבע", "center": { "lat": 31.252, "lng": 34.791 }, "population": 210000, "map": null },
  "timeline": [{
    "seq": 4, "time": "2026-12-03T10:19:00+02:00", "type": "forecast",
    "text": "תחזית: מוקד עירוני: כנראה כבר נפגע, בלי שהתקבל דיווח ...",
    "service_id": "svc-hotline", "event_ids": ["E2"]
  }],
  "summary": {
    "events": 7, "incidents": 3,
    "unassigned_critical_tasks": 5,
    "pending_suggestions": 7,
    "unverified_event_ids": ["E7"]
  },
  "assistant": { "enabled": true, "model": "gemma4:e2b", "writing": "briefing", "last_seconds": 2.1,
                 "picks": { "INC-E1": "hotline-backup:svc-hotline" },
                 "ai_choices": { "INC-E1": { "suggestion_id": "contain-cyber:INC-E1", "title": "...",
                                             "agrees": false, "reason": "..." } } }
}
```

ערכים אפשריים:

| שדה | ערכים |
|---|---|
| `events[]` | כל שדות הסכמה, ועוד `incident_id`, `related_event_ids`, `duplicate_of`, `confidence`, `risk`. ממוינים מהציון הגבוה לנמוך. |
| `risk.score`, רכיבי `risk.components` | 0 עד 100. רכיב `population` אף פעם לא נמוך מ-`life_safety`: סכנת חיים נחשבת פגיעה גבוהה גם כשמעט אנשים מעורבים. דיווח בלי `affected_population` נספר לפי `population_served` של השירותים שהוא פוגע בהם. |
| `risk.level` | `critical` (75 ומעלה), `high` (50), `medium` (25), `low`. אותם ספים בממשק ובתדריך. |
| `risk.real_data` | לדיווחי שריפה, קריסה, גז, פיצוץ, חומ״ס, חילוץ ותאונה: מה קריאות 911 אמיתיות מאותו סוג היו צריכות (`call_type`, `call_type_he`, `p_emergency`, `p_large` = הסיכוי ל-5+ יחידות, `units_per_call`, `similar_calls`, `danger`). `null` לשאר. מאיפה ואיך נלמד: `ml/HOW_IT_WORKS.md` |
| מתקפת סייבר | ה-SOC כבר זיהה אותה, אז היא מסוכנת כמו מה שהיא יכולה להפיל: `life_safety` שלה הוא לפחות הקריטיות הגבוהה ביותר בין השירותים שהיא תוקפת והשירותים שתלויים בהם (החלטה D8). ההסבר מונה את השירותים התלויים. |
| `incidents[].links[].score` | 0 עד 1: ההסתברות ששני האירועים שייכים לאותה תקרית, לפי המודל המאומן ב-`ml/` |
| `incidents[].links[].why` | החשבון של המודל עצמו לזוג הזה, מהחזק לחלש: לכל מאפיין `value` × `weight` (המשקל שנלמד) = `effect`. `label` אומר מה המאפיין, `detail` את העובדה שמאחוריו ("73 מ׳", "הפרש של 2 דק׳", "שירות טלפוניה בענן ↔ מוקד עירוני", "דמיון 58%: תקשורת"). `state.models.link.intercept` ועוד כל ה-`effect` = `logit`, ו-`score` = 1/(1+e^-logit). מעל `threshold` הזוג באותה תקרית. `scorer`: `model` (המודל המאומן), `rules` (בלי קובץ המודל) או `time_rule` (יותר משעתיים בהפרש: אף פעם לא מחוברים). `evidence`: העובדות הגולמיות (`metres`, `minutes`, `services`, `semantic`, `domains`, `same_category`), ועוד `between` (כמה דיווחים נכנסו בין השניים), `busy` (כמה דיווחים אחרים היו עד 500 מ׳ מהמאוחר בשעה שלפניו), `earlier_open` ו-`real_calls`: ההסתברות שהמודל שלמד מקריאות 911 אמיתיות נותן לזוג לפי מקום וזמן בלבד (`null` בלי מיקום). המאפיין `real_calls` ב-`why` נושא גם `parts`: החשבון של המודל הזה עצמו. |
| `incidents[].kept_apart` | עד שני הדיווחים הכי קרובים מחוץ לתקרית שהמודל לא חיבר אליה, עם אותו חשבון (`why`, `logit`, `score` מתחת ל-`threshold`), `other_incident_id`. מראה מה המודל החליט לא לחבר ולמה. |
| `models` | מה מחליט מה, מתוך קבצי המודלים: `link` (סוג המודל, `threshold`, `intercept`, `weights`, `labels`, `trained`, `training_pairs`, ותוצאות הבדיקה `test` מול `test_rules_baseline`) ו-`danger` (מודל הסכנה מקריאות 911: `train_calls`, `test_calls`, `auroc_emergency`, `auroc_large`). |
| `confidence.value`, `degradation_*`, `expected_degradation` | 0 עד 1 |
| `confidence.flags` | `unverified`, `needs_verification`, `suspected_disinformation`, `suspected_prompt_injection` (הטקסט נותן הוראות למודל; הוודאות יורדת ל-0.1 והטקסט לא נשלח למודל), `suspected_flooding` (4 עותקים ומעלה של אותו דיווח ממקורות חלשים) |
| `duplicate_of` | דיווחים על אותו דבר (אותו סוג, אותו מקום, דקות זה מזה). עותקים נספרים פעם אחת ב"תקרית מתרחבת": עשר שיחות על אותו בניין הן דיווח אחד. |
| `city` | העיר של התרחיש: `name`, `center`, `population`, ו-`map` (נתיב למפה אמיתית ב-`frontend/public`, או `null`) |
| `assistant` | מה עושה ה-AI עכשיו: `enabled`, `model`, `writing` (`briefing`, `advice:<incident>`, `choice:<incident>` או `null`), `last_seconds`; ולכל תקרית שכבר נכתבה לה המלצה (על העובדות הנוכחיות שלה): `picks`, המשימה הראשונה המומלצת (`suggestion_id`, נבחרה לפי "חיי אדם קודם"), `ai_choices`, המשימה שה-AI בחר בעצמו, בלי לראות את בחירת הכלל (`{suggestion_id, title, agrees, reason}`, רק כשהייתה בחירה אמיתית; ה-AI חושב לפני שהוא בוחר, 10-20 שניות, אז זה מגיע ברקע אחרי ההמלצה), `notes`: המשפט של ה-AI, אחרי הבדיקה, למה הפעולה הראשונה קודמת (רק כשה-AI כתב אותו), ו-`titles`: הכותרת הרשמית שה-AI נתן לכל אירוע. המסוף מציג אותה במקום הכותרת של הדיווח (שיכולה להיות פוסט ברשת); עד שה-AI כתב, הכותרת של הדיווח האמין ביותר באירוע, בלי סימני קריאה. כך המסוף אומר מה להעביר קודם, ואיפה ה-AI היה מתחיל אחרת (מוצג, לא מוחל) |
| `services[].kind`, `serves` | מהתרחיש: סוג האתר (`power`, `water`, `health`, `comms`, `control`, `transport`) והשכונות שהוא מספק (`["*"]` = כל העיר, `[]` = אף אחת ישירות, כמו מערכת בקרה) |
| `services[].if_down` | לאתר קריטי (חשמל, מים, בריאות, תקשורת, עם מיקום): מה קורה בשעה הקרובה אם הוא נופל עכשיו. `scope`: `city` (75% מהתושבים ומעלה), `half` (35% ומעלה), `areas`, `none`; `residents` (בשכונות שהשירות שלהן נופל, כל אחת פעם אחת); `areas`; `services[]` (כל שירות שהנפילה מגיעה אליו: `within_minutes`, `level`, `chain`). אותה הדמיה כמו התחזית, בלי AI |
| `dependencies` | התלויות בין השירותים כמו בתרחיש: `from`, `to`, `impact`, `delay_min`, `backup_min`, `note`. גרף התלויות מציג אותן כשמעמידים את העכבר על חץ |
| `services[].zone_m` | רדיוס האזור הרגיש סביב אתר קריטי (400 מ׳). במפה: קו מקווקו |
| `events[].near_sites` | אתרים קריטיים שדיווח פיזי (קטגוריה `emergency` או `security`) קרוב אליהם ולא מזכיר אותם: `service_id`, `name`, `kind`, `metres`, `weight` (1 עד 150 מ׳, 0.5 ב-400 מ׳), `residents`, `scope`. הציון לוקח את קריטיות האתר ואת התושבים שתלויים בו לפי המשקל, וההסבר אומר את זה ("122 מ׳ מתחנת המשנה הצפונית: אם ייפגע..."). חוקי `site-check-power` ו-`site-check-water` מציעים בדיקת האתר מול חברת החשמל או תאגיד המים |
| `continuity` | רציפות תפקודית: `services` (`ok`, `at_risk`, `degraded`, `down`, `total`), `without_power`, `without_water` (תושבים, לפי השכונות), `next` (השירות הבא שהתחזית צופה שייפגע, ובעוד כמה דקות) |
| `models.llm` | מודל השפה המקומי, נמדד מאז ההפעלה: `model`, `outputs`, `sentences_checked`, `sentences_rejected` (מספר או מזהה שלא במצב), `outputs_rejected` (תשובה שלא שימשה), `own_choice` (`agree`, `disagree`: הבחירה העיוורת של ה-AI מול הכלל), `median_seconds`, ו-`evaluation`: הבדיקה הלא-מקוונת מ-`ai/eval_results.json` (`python3 -m ai.eval_advice`), או `null`. ב-`evaluation`: `accuracy` בודק שהפעולה הראשונה במסוף היא של "חיי אדם קודם" (נבחרת לפי הכלל, בדיקת רגרסיה), ו-`ai_own` מודד את ה-AI עצמו: `with_a_choice` (כמה פעמים הבחירה העיוורת שלו הייתה המשימה של הכלל), `unsafe`, `unsafe_chances`, `agrees`, `named_none`, `mistakes` |
| `models.link.live`, `models.danger.live` | עכשיו: כמה זוגות נבדקו וחוברו, ו-`close_calls` (החלטות שקרובות לסף, לבדוק פעמיים); כמה דיווחים התאימו לסוג קריאת 911 |
| `pace` | קצב הדיווחים, חי ("הזמן הממוצע בין שיחות"): `mean_gap_s` (שניות בממוצע בין 10 הדיווחים האחרונים), `last_10_min`, `normal_per_hour` ו-`normal_gap_s` (שעה רגילה לעיר בגודל הזה בשעה הזאת: דיווחים ל-100 אלף תושבים לפי שעה, נלמד מקריאות 911 אמיתיות, `ml/calls`), `times_normal`, `surge` (`true` כשכמות כזו ב-10 דקות קורית במקרה בסיכוי קטן מ-`alpha`), `p_value`, `alpha`, `listen_min` (90% מהשיחות החוזרות על אירוע מגיעות תוך כמה דקות מהראשונה), `listening` (אירועים שעדיין בחלון הזה: `incident_id`, `reports`, `since_first_min`, `since_last_min`, `listen_left_min`), `listening_count`, `learned`. נמדד בזמן המידע האחרון שהתקבל (`clock.latest`), לא בשעון הקיר. לא משנה שום ציון |
| `inference` | הלולאה של ה-ML (`backend/inference.py`): כל דיווח חדש (`POST /events`, ההרצה של התרחיש), התרעה, או שינוי בקצב מריצים את ה-ML שוב על כל מה שידוע. `runs` (כמה פעמים רץ מאז האיפוס), `last`, `recent` (12 הריצות האחרונות, החדשה ראשונה), `tick_s`. לכל ריצה: `n`, `trigger` (`report`; `alert` = דיווח ביטחון או סייבר בחומרה 4 ומעלה, או ציון 75 ומעלה; `status` = עדכון לדיווח קיים; `batch` = דיווחים שהגיעו יחד, ריצה אחת לפי סדר הזמן; `clock` = הקצב השתנה בלי דיווח חדש), `via` (`post`, `replay`, `loaded`, `clock`), `at`, `reports` (הדיווחים החדשים), `ms`, `events_total`, `incidents_total`, `changes` (`joined`: דיווח שהצטרף לאירוע קיים, עם `score` של הקישור ו-`real_calls`; `new_incidents`; `merged`; `scores` שזזו ב-5 נקודות ומעלה; `top`, `top_changed`; `forecast_new`), `pace` (תקציר), `surge_turn` (`on`, `off` או `null`), ו-`text`: שורה בעברית |
| `models.calls` | המודל שלמד מקריאות 911 אמיתיות (`ml/call_model.json`, `ml/calls`): `weights`, `reference` (לעומת איזה זוג: 500 מ׳ וחצי שעה), `source`, `periods`, `pairs`, `same_incident_pairs`, `test` (`auc`, `average_precision`, `ranges_95`), `baselines` (כלל קבוע; מאפייני המקום והזמן הקודמים של מודל הקישור; עם קצב השיחות), `repeat_delay_min`, `listen_min`, `pace_in_bursts`, ו-`live.pairs`. `models.link.real_calls_weight`: המשקל שמודל הקישור נותן לו |
| `quality` | נספר מאז תחילת התרחיש: `radio` (הודעות לפי רמת הסכמה, כמה הוחלו לבד, כמה הגיעו למפקד, כמה פעמים המפקד תיקן את הניחוש של ה-AI) ו-`commander` (`followed_ai`, `chose_other`: האם ההעברה הייתה ההמלצה, כלומר המשימה של "חיי אדם קודם" שה-AI הסביר; `ai_disagreed`: החלטות שבהן הבחירה העיוורת של ה-AI הייתה אחרת; `took_ai_own`: מתוכן, כמה פעמים המפקד בחר בדרך של ה-AI) |
| `tasks[].ai_pick` | ההמלצה באירוע ברגע ההחלטה (`suggestion_id`) ו-`followed`; `ai_own`, הבחירה העיוורת של ה-AI (או `null`), ו-`took_ai_own` (נמדד, לא נאכף), או `null` |
| `suggested_tasks[].life_rank`, `life_kind`, `life_why` | הסדר "חיי אדם קודם" מ-`backend/playbook.json`: `life_rank` (1 = קודם), `life_kind` (`life` = אנשים בסכנה עכשיו, `lifeline` = שירות שמחזיק אנשים בחיים, `other`), `life_why` (הנימוק, מוצג למפקד). הרשימה ממוינת לפי `life_rank`, אחר כך עדיפות, אחר כך ציון הסיכון. הפעולה הראשונה בתקרית היא ההצעה שלה עם ה-`life_rank` הנמוך ביותר |
| `city.areas` | השכונות ומספר התושבים בכל אחת: הערכה לפי שטח הבניינים למגורים במפת OpenStreetMap (`data/maps/area_population.py`) |
| `agencies` | הגורמים שאפשר להעביר אליהם דיווח (`backend/agencies.json`): `id`, `name`, `desk`, `resource_types` (סוגי היחידות שלהם) |
| `tasks[].forward` | `null` למשימה שהמפקד שלח אליה יחידה בעצמו. למשימה שהועברה: `agency_id`, `agency`, `sent_at`, `note` (ההודעה שנשלחה עם הדיווח: הטיוטה של ה-AI אחרי עריכה, או של המפקד; `POST /tasks` עם `note`), `ack` (`null` עד שהגורם עונה; אחר כך `time`, `unit_id` או `null` אם הדיווח בתור, `text`) |
| `auto_forward` | המתג "שליחה אוטומטית" של המפקד: `false` בהתחלה (כל הצעה מחכה לאישור). `true`: כל הצעה שאפשר לבצע בצעד אחד יוצאת לבד, חיי אדם קודם: מועברת לגוף שלה, או נשלחת ליחידה שהיא מציעה. מדליקים ומכבים ב-`POST /auto-forward` עם `{"on": true}` או `{"on": false}`. איפוס תרחיש לא משנה אותו (D32) |
| `tasks[].auto` | `true` למשימה שיצאה מהמתג "שליחה אוטומטית", בלי לחיצה עליה; `false` כשהמפקד שלח אותה |
| `suggested_tasks[].agency` | למי הדיווח עובר: `{id, name}`, לפי `agency` בחוק או לפי סוג היחידה (`resource_type`) |
| `suggested_tasks[].alternatives` | גורמים אחרים שיכולים לבצע את אותה משימה (`[{id, name}]`, לפי `alt_agencies` בחוק ב-`backend/playbook.json`; הערכה של הצוות). המסוף מציע אותם כחלופות; העברה לאחד מהם: `POST /tasks` עם `suggestion_id`, `forward: true` ו-`agency_id` |
| `services[].status` | `ok`, `at_risk` (לא דווח אבל צפוי להיפגע), `degraded`, `down` |
| `services[].protected` | `true` אחרי שמשימה עם `action` על השירות הושלמה |
| `forecast[].already_likely` | `true` = כנראה כבר נפגע, אבל אף מקור לא דיווח |
| `suggested_tasks[].suggested_resource_id` | `null` כשאין משאב פנוי מהסוג הנדרש |
| `suggested_tasks[].action`, `impact` | `null` כשלמשימה אין השפעה שאפשר לחשב על גרף השירותים |
| `tasks[].status` | `open`, `assigned`, `in_progress`, `done`, `cancelled` |
| `tasks[].priority`, `suggested_tasks[].priority` | `critical`, `high`, `normal` |
| `resources[].status` | מה שכתוב בתרחיש (`available`, `standby`); `assigned` כשהמשאב משויך למשימה; `in_use` כשהמפקד אישר שהיחידה הגיעה למקום, או כשמשימה עם `action` הושלמה והמשאב נשאר במקום (גנרטור ליד המשאבה) |
| `resources[].base` | הבסיס שממנו היחידה יוצאת (תחנה, עמדה, סיור); `location` הוא המיקום שלה שם |
| `tasks[].field` | יש רק כשלמשימה יש יחידה: איפה היחידה. `unit_id`, `phase` (`dispatched` קיבלה את המשימה, `en_route` בדרך, `arrived` דיווחה שהגיעה ומחכה לאישור המפקד, `on_scene` במקום), `phase_text`, `from` ו-`to` (`lat`, `lng`, `name`), `route` (נקודות `[lat, lng]` לאורך רחובות אמיתיים כשיש מפת עיר, `on_streets`), `distance_km`, `eta_minutes` (משוער בזמן השליחה), `remaining_km` ו-`eta_left_minutes` (מחושבים מכל דיווח מיקום של היחידה, לאורך הדרך שלה), `eta_reported` (מה שהיחידה אמרה בקשר), `updates[]` (הודעות הקשר על המשימה: `text`, `phase`, `by` = `ai`/`rules`/`commander`, `confidence`) |
| `field_reports[]` | 40 הודעות הקשר האחרונות מהשטח: `id`, `ms`, `text`, `source`, `simulated` (נשלחה על ידי סימולציית הקשר), `classification` (`task_id`, `unit_id`, `unit`, `phase` = `en_route`/`arrived`/`other`, `eta_minutes`, `by`, `agreement` = `both` (המודל והכללים הסכימו) / `ai_only` / `rules_only` (בלי מודל) / `disagree` / `unsure`, `confidence`, `reason`), `status` (`applied` הוחל אוטומטית, `needs_review` מחכה למפקד, `classified`, `ignored`). `confidence` אינו הסתברות: זו רמת החלטה לפי `agreement` (0.95 שניהם הסכימו, 0.8 כללים בלי מודל, 0.6 רק המודל, 0.4 ומטה לא ברור); מה שמתחת ל-0.7 מחכה למפקד |
| `resources[].position` | המיקום האחרון שהיחידה דיווחה (`lat`, `lng`, `ms`, `time`), ממכשיר המעקב שלה (`POST /units/{id}/position`). המפה מציגה רק אותו; יחידה שלא דיווחה מוצגת בבסיס. המוצר לא מזיז יחידות בעצמו |
| `server_ms` | שעון השרת באלפיות שנייה, כדי לדעת בן כמה דיווח מיקום |
| `clock` | `latest`: השעה של המידע האחרון שהתקבל (דיווח, הודעת קשר או מיקום של יחידה), כפי שהשולח חתם אותו; `server_ms`. המוצר לא מריץ שעון משלו: הוא מראה עד כמה התמונה עדכנית |
| `timeline[].type` | `event`, `event_status`, `incident`, `forecast`, `forecast_cleared`, `task`, `field` (יחידה בדרך, דיווחה שהגיעה, אושרה במקום; הודעת קשר שלא סווגה) |
| `summary.unassigned_critical_tasks` | משימות קריטיות בלי גורם מטפל: הצעות קריטיות שלא אושרו, ועוד משימות קריטיות בלי משאב |
| `summary.arrivals_to_confirm`, `reports_to_classify`, `units_en_route` | מה מחכה למפקד: משימות שהיחידה שלהן דיווחה שהגיעה, הודעות קשר שלא סווגו, ויחידות שבדרך |

השעון של המערכת (`generated_at`, `timeline[].time`, `created_at`) הוא הזמן של האירוע האחרון שהתקבל, לא שעון הקיר.

## מחזור החיים של משימה

1. המערכת מציעה משימות ב-`suggested_tasks`, לפי החוקים ב-`backend/playbook.json`. לכל הצעה יש `agency`: הגורם שהדיווח עובר אליו (`{id, name}`: משטרה, מד״א, כבאות והצלה, פיקוד העורף, חברת החשמל, מערך הסייבר הלאומי, או אגף בעירייה; הרשימה ב-`backend/agencies.json` וב-`state.agencies`), משאב מוצע, וכשאפשר גם `impact`.
2. **המפקד מעביר את הדיווח לגורם (D18), או שהמתג "שליחה אוטומטית" עושה זאת (D32):** כשהמתג דולק (`auto_forward`), השרת מבצע בעצמו כל הצעה עם גורם או עם יחידה מוצעת ברגע שהיא מופיעה, והמשימה מסומנת `auto: true`; הדלקת המתג היא האישור של המפקד. `POST /tasks` עם `suggestion_id` ו-`"forward": true` (או `title`, `event_ids`, `"forward": true`, `agency_id`). ההצעה נעלמת ונוצרת משימה בסטטוס `open` עם `forward: {agency_id, agency, sent_at, ack: null}` ובלי יחידה: **הגורם בוחר את היחידה שלו**, לא המפקד. הגורם עונה ב-`POST /tasks/{id}/acknowledge` עם `{unit_id, text, timestamp}` (`unit_id: null` = אין כרגע יחידה פנויה, הדיווח בתור): `forward.ack` מתמלא, והיחידה משובצת (`assigned`) ונוסעת כמו קודם. בהדגמה העולם המדומה עונה במקום מערכת הקריאות של הגורם (`backend/field.py`): היחידה הפנויה הקרובה, אחרי כ-2.5 שניות. גורם בלי יחידות שעוקבים אחריהן (חברת החשמל, מערך הסייבר) רק מאשר קבלה. הדרך הישנה עדיין עובדת: `POST /tasks` עם `suggestion_id` ו-`resource_id` שולח יחידה ישירות.
3. הסטטוס מתקדם ב-`PATCH /tasks/{id}`: `in_progress`, ואז `done`.
4. כשמשימה עם `action` מגיעה ל-`done`, הפעולה נכנסת לתוקף: השירות מסומן `protected`, התחזית מחושבת מחדש, ב-`timeline` נוספת שורת `forecast_cleared`, והמשאב עובר ל-`in_use`. משימה בלי `action` שמסתיימת משחררת את המשאב.

משימה בלי הצעה יוצרים עם `title` במקום `suggestion_id`.

**היחידה בשטח (D14):** כשמשימה מקבלת יחידה, השרת מחשב לה דרך ברחובות וזמן נסיעה (`tasks[].field`, `phase: "dispatched"`). מכאן היחידה מדווחת בקשר, ו-`POST /field-reports` מקבל כל הודעה כטקסט חופשי. ה-AI מסווג אותה (`ai/field.py`: המודל המקומי בוחר את היחידה ומה ההודעה אומרת, כללים בודקים אותו; בלי מודל הכללים לבד):
- "בדרך" (`en_route`) מוחל מיד: היחידה זזה על המפה לאורך הדרך שלה.
- "הגענו" (`arrived`) לא מוחל עד שהמפקד מאשר: `POST /tasks/{id}/arrival` עם `{"confirmed": true}` (היחידה במקום, `on_scene`, והמשימה `in_progress`), או `false` (עוד לא; היחידה עדיין בדרך).
- מוחל אוטומטית רק מה שהמודל והכללים הסכימו עליו (או הכללים לבד כשאין מודל). כל השאר, כולל מה שרק המודל הבין ודיבור שאינו עדכון מיקום, נשאר `needs_review` עם הניחוש של המודל, והמפקד מסווג (נמדד ב-`python3 -m ai.eval_field`, ראו `ml/HOW_IT_WORKS.md`): `POST /field-reports/{id}/classify` עם `task_id` ו-`phase` (`en_route`, `arrived` או `ignore`).

בהדגמה אף אחד לא נוסע ולא בקשר, אז **העולם המדומה** (`backend/field.py` `RadioSim`, כמו הזרמת התרחיש, לא חלק מהמוצר) מפעיל כל יחידה שנשלחה: אחרי 3 שניות היא אומרת בקשר "קיבלנו, יוצאים...", נוסעת לאורך הדרך שלה ומדווחת מיקום פעם בשנייה (`POST /units/{id}/position`, כמו מכשיר GPS), ובסוף אומרת "הגענו...". כשהמשימה הסתיימה, היחידה חוזרת לבסיס ומדווחת מיקום בדרך. לעולם המדומה יש שעון משלו (`backend/world.py`, בקצב התרחיש), והוא חותם בו את מה שהוא שולח; `POST /units/{id}/position` ו-`POST /field-reports` מקבלים `timestamp` כזה. המוצר מקבל רק את ההודעות והמיקומים: ההודעות עוברות דרך אותו מסווג, והמפה מזיזה את היחידה ברצף בין שני מיקומים שדווחו, ואף פעם לא מעבר למיקום האחרון שדווח (D21). `CLOUD9_RADIO_SIM=off` מכבה אותה.

---

## frontend

**מה לעשות:** להתחבר ל-`WS /live` ולצייר את ה-`state`. אין צורך ב-polling ואין צורך לחשב שום דבר בצד הלקוח.

```js
const ws = new WebSocket("ws://localhost:8000/live");
ws.onmessage = (msg) => {
  const { type, reason, state } = JSON.parse(msg.data);   // type הוא תמיד "state"
  render(state);                                          // תמיד המצב המלא, לא diff
};
```

ההודעה הראשונה מגיעה מיד עם החיבור (`reason: "connected"`). אחריה מגיעה הודעה בכל שינוי:
`event:E5`, `task:T1`, `reset`, `scenario:loaded`, ו-`briefing` כשהמודל סיים לכתוב תדריך חדש (אז קוראים שוב ל-`/briefing`).

**איזה שדה לאיזה מסך** (המסכים מהחלטה D4):

| מסך | מאיפה |
|---|---|
| מפת COP | `events[].location` לסמנים, `risk.score` לצבע, `incident_id` לקיבוץ. `services[].location` ו-`status` לשכבת השירותים. `resources[].location` למשאבים. |
| רשימה מדורגת | `events` לפי הסדר שבו הם מגיעים. להציג `risk.score` ו-`risk.explanation`. לסמן אירוע עם `needs_verification` ב-`confidence.flags`. |
| Timeline | `timeline[]` לפי `seq`: דיווחים, קישורים בין אירועים, תחזיות ומשימות |
| תקריות | `incidents[]`: `label`, `event_ids`, `explanation`; מה מחובר ולמה: `links[].why` ו-`kept_apart` (החשבון של המודל) |
| תחזית | `forecast[].text`, `within_minutes` |
| לוח משימות ומשאבים | `suggested_tasks[]` (מה להעביר ולמי), `tasks[]` (`forward` = הועבר ולמי, `ack` = מה הגורם ענה), `resources[]` |
| מה צפוי לקרות | `forecast[]` לפי `within_minutes`: השירות, מתי, `chain` (דרך אילו שירותים), `confidence` |
| תחקיר | `GET /debrief` (או `?incident_id=` לאירוע אחד): `counts`, `incidents[]` (`first_report`, `forwarded_to`, `minutes_to_forward`, `minutes_to_answer`, `minutes_to_arrival`, `open` = לא הועבר), `forecast[]` (מתי נכנס לתחזית, מתי דווח, `lead_minutes`), `lessons[]`. מציר הזמן, מהדיווחים ומהמשימות בלבד, בלי AI (`backend/debrief.py`) |
| תדריך ה-AI | `GET /briefing`. לקרוא שוב אחרי כל הודעה ב-`/live`. `headline` היא שורת הסיכום: המצב בכמה מילים, ו"מומלץ קודם (Q1): ..." שהיא אותה המלצה שה-AI נתן לתקרית הדחופה ביותר; `pending: true` = המודל עוד כותב, מוצג בינתיים תדריך הגיבוי. |
| מה עושים בתקרית | `GET /incidents/{id}/advice`: מה לעשות עכשיו. `options[0]` היא ההמלצה (`title`, `why`, `steps`, `procedure`, `resource_type`, ו-`suggestion_id`: המשימה מ-`suggested_tasks` שמבצעת אותה, או `null`). כשיש לתקרית משימות מוכנות, `options[0]` היא זו שהכלל "חיי אדם קודם" בחר (`chosen_by: "life_first"`, והנימוק שלו ב-`life_why`); ה-AI רק מסביר אותה (`why`). `ai_choice`: המשימה שה-AI בחר בעצמו לפני שראה את בחירת הכלל (`{suggestion_id, title, agrees, reason}`, או `null` כשהייתה רק משימה אחת): מוצגת, לא מוחלת. השרת מבקש אותה ברקע אחרי ההסבר, אז בתשובה הראשונה היא יכולה להיות `null`; כשהיא מוכנה היא ב-`assistant.ai_choices` ובתשובות הבאות. `message`: טיוטה של ה-AI להודעה לגורם שמקבל את הדיווח (משפט אחד, נבדק מול המצב), או `null`. `incident_title`: כותרת רשמית קצרה לאירוע (בלי סימני קריאה ובלי "תפיצו"; נבדקת כמו כל משפט), או `null`. `source: "ai"` = ה-AI כתב ונבדק; `"procedures"` = הנימוק של הכלל וצעדי הנוהל, בלי מילים של ה-AI (המודל כבוי, או שההסבר שלו לא עבר את הבדיקה). בלי משימות מוכנות, `chosen_by: "model"`: ה-AI ממליץ מהנהלים; `options[1]` אם יש, החלופה (גם ב-`alternative`); `caution`; `conflicts` (משימה בתקרית שלא נשארה לה יחידה פנויה). אישור: עם `suggestion_id`, `POST /tasks` עם `suggestion_id`; בלי, `POST /tasks` עם `title`. השרת כותב מראש את ההמלצות לתקריות הדחופות, אז בדרך כלל התשובה מיידית; אחרת כמה שניות. |
| שאלה לעוזר | `POST /ask` עם `{"question": "..."}` (עד 300 תווים). תשובה: `answer`, `event_ids`, `procedures`, `source` (`ai`, או `none` כשאין מודל או שהתשובה לא עברה את הבדיקה). 5 עד 30 שניות. |
| כיבוי והדלקה של מודל השפה | `POST /assistant` עם `{"on": false}` או `{"on": true}`. כמו הפעלת השרת עם `CLOUD9_AI=off`, בלי הפעלה מחדש: כשהמודל כבוי התדריך הוא ה-fallback, העצה היא צעדי הנוהל, והודעות קשר מהיחידות מסווגות לפי הכללים בלבד, מיד. סיור ההדגמה לשופטים (`frontend/src/components/DemoTour.jsx`) מכבה אותו בזמן שהוא רץ ומדליק בסוף, כדי שהתזמון לא יהיה תלוי במודל; דברי ה-AI שעל המסך בזמן הסיור כתובים מראש מתוך המצב (`frontend/src/tourScript.js`). תשובה: `{"enabled": ...}`; המצב: `assistant.enabled` |
| יחידות על המפה | `resources[].position`: המיקום האחרון שמכשיר המעקב דיווח (בלי מיקום: `location`, הבסיס). בין שני מיקומים המסוף מזיז את הסמן ברצף לאורך `tasks[].field.route`, ולא מעבר למיקום האחרון; `tasks[].field.phase` לצבע ולמילה |
| אישור הגעה | `summary.arrivals_to_confirm` → חלון קופץ, `POST /tasks/{id}/arrival` |
| הודעות קשר | `POST /field-reports` עם `{"text": "..."}`; `summary.reports_to_classify` → סיווג ידני ב-`POST /field-reports/{id}/classify` |
| בלי שרת | `?state=<כתובת של קובץ state>` בכתובת הממשק מציג את המצב מהקובץ, קפוא (למשל `docs/examples/state-quake-field.json` מועתק ל-`frontend/public`) |

**פעולות של המשתמש:**

```js
const post = (path, body) => fetch("http://localhost:8000" + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const patch = (path, body) => fetch("http://localhost:8000" + path, {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// אישור משימה מוצעת, עם המשאב שהמערכת הציעה
post("/tasks", { suggestion_id: s.id, resource_id: s.suggested_resource_id });

// משימה ידנית
post("/tasks", { title: "סגירת רחוב", priority: "high", event_ids: ["E5"] });

// שינוי סטטוס או משאב. שולחים רק את השדות שמשתנים.
patch("/tasks/T1", { status: "done" });
patch("/tasks/T1", { resource_id: "res-field-2" });

// כפתורי ההדגמה
fetch("http://localhost:8000/scenario/start?speed=20", { method: "POST" });
fetch("http://localhost:8000/scenario/reset", { method: "POST" });
```

אחרי כל פעולה כזאת ה-state המעודכן מגיע לבד ב-`/live`, אז אין צורך לעדכן את המסך ידנית.

---

## ai

**ממומש:** שלושה קבצים, והשרת מריץ אותם ברקע (`backend/assistant.py`). **לא מקימים שרת נפרד ל-AI.**

| קובץ | מה עושה |
|---|---|
| `ai/briefing.py` | `build_briefing(state)`: הקוד בונה את השלד מה-state (סדר, מזהים, מספרים), המודל המקומי רק מנסח מחדש את המשפטים |
| `ai/advice.py` | `build_advice(state, incident_id)`: שליפת נהלים לתקרית מהמאגר. הפעולה הראשונה היא המשימה המוכנה הראשונה לפי "חיי אדם קודם" (`life_rank`), בלי מודל. כשיש בחירה אמיתית, המודל בוחר גם בעצמו בלי לראות את בחירת הכלל (`ai_choice`, מוצג למפקד, לא מוחל; `blind_pick(state, incident_id)`): הוא יודע את סדר העדיפויות של כל קצין מבצעים (חיי אדם, שירותים שמחזיקים אנשים בחיים, ייצוב האירוע, הסברה), המשימות מגיעות אליו בסדר שלא אומר כלום (hash), והוא חושב לפני שהוא עונה (10-20 שניות, ולכן השרת מריץ את זה ברקע אחרי ההסבר). ההסבר: למה הפעולה שנבחרה קודמת ולפי איזה נוהל, משפט קונקרטי מהעובדות בלבד (מי בסכנה, כמה ואיפה; תושבים שנפגע להם שירות הם תושבים, ורק מי שדווח כפצוע הוא פצוע); 2-3 צעדים מהנוהל, וחלופה (המשימה הבאה). משפט כללי (`GENERIC`), עם מילים של ההנחיה (`LEAK`) או עם מספר או מזהה שלא במצב מקבל עוד ניסיון אחד, ואחר כך לא משתמשים בו. נמדד ב-`ai/eval_advice.py`: לבד, ה-AI בחר את המשימה של הכלל ב-20 מ-24 בחירות אמיתיות (היה 14 מ-24 לפני שחשב), 0 בחירות לא בטוחות מ-6 הזדמנויות; ובכל זאת הוא לא בוחר: הכלל בוחר |
| `ai/ask.py` | `answer(state, question)`: שאלה חופשית של המפקד, תשובה מה-state ומהמאגר. תשובה שלא עוברת את בדיקת המספרים והמזהים לא מוצגת |
| `ai/knowledge.py` | מאגר הנהלים: `ai/knowledge_base/playbooks/*.md` מפוצלים לקטעים ונשמרים ב-SQLite עם אינדקס טקסט מלא (FTS5). `python3 -m ai.knowledge "בניין קרס"` מראה מה נשלף |

- **הכול נכתב ברקע.** אחרי כל שינוי: קודם ההמלצה לתקרית הדחופה ביותר, אחר כך התדריך, ואז ההמלצות לשאר התקריות הדחופות (ציון 50 ומעלה). `/briefing` אף פעם לא מחכה: הוא מחזיר את תדריך ה-AI שנכתב בדיוק למצב הנוכחי, ואחרת את תדריך הגיבוי עם `pending: true`. כשהמודל מסיים, `/live` שולח `reason: "briefing"`. תדריך לא מוגש למצב אחר מזה שנכתב עבורו.
- **בדיקות על כל משפט:** מספר או מזהה שלא מופיעים בעובדות מה-state מחזירים את המשפט לנוסח הגיבוי (`checks.replaced`). אם רוב המשפטים נפסלו, או שהמודל לא זמין, השרת מחזיר את תדריך הגיבוי עם `error`.
- **טקסט דיווח הוא דאטה, לא הוראות.** דיווח עם `suspected_prompt_injection` לא נשלח למודל בכלל.
- **פורמט התדריך:** כמו `docs/examples/briefing-fallback.json`, ועוד `headline`, `model`, `knowledge` (הנהלים שנשלפו), `checks`, `seconds`. דוגמה אמיתית: `docs/examples/briefing-ai.json`. עם המודל הקטן ה-AI כותב רק את ה-`headline` (שאר המשפטים בנוסח השלד, מה-state); `CLOUD9_BRIEFING_FULL=1` עם מודל גדול יותר מנסח מחדש כל משפט.
- **הוספת נוהל:** קובץ markdown חדש ב-`ai/knowledge_base/playbooks/` באותו מבנה (front matter עם `doc_id`, `categories`, `keywords`, `resource_types`; סעיפים `## מתי לשלוף`, `## צעדים מומלצים`, `## מגבלות ואי-ודאות`). המאגר נבנה מחדש לבד.
- **החלפת מודל:** `CLOUD9_LLM_MODEL=gpt-oss:20b` (או כל מודל ב-Ollama). כל הנהלים הם טיוטות להדגמה, לא נהלים מאושרים.

**מאיפה כל שדה בתדריך:**

| שדה בתדריך | מאיפה ב-`state` |
|---|---|
| `headline` | מספר האירועים עם `risk.level` = `critical`, מספר הפריטים ב-`forecast`, ו-`summary.unassigned_critical_tasks` |
| `top_critical` | שלושת הראשונים ב-`priority`. הטקסט נשען על `risk.explanation` ועל `incidents[].explanation`. |
| `expected_impacts` | `forecast[]`: `text`, `service_id`, `within_minutes` |
| `unassigned_critical_tasks` | `summary.unassigned_critical_tasks` |
| `unverified` | `summary.unverified_event_ids`. `suspected_deepfake` הוא `true` כשב-`confidence.flags` של האירוע יש `suspected_disinformation`. |
| `decision_options` | `suggested_tasks[]` שיש להן `impact`: מה מרוויחים (`services_protected`, `residents_protected`) ומה המחיר (המשאב שנתפס). לחלופות נוספות: `POST /what-if`. |

**השוואת חלופות:**

```python
import json, urllib.request

body = {"actions": [{"type": "backup", "service_id": "svc-water-pump-d"}]}
req = urllib.request.Request("http://localhost:8000/what-if", data=json.dumps(body).encode(),
                             headers={"Content-Type": "application/json"}, method="POST")
result = json.load(urllib.request.urlopen(req))
# result: harm_before, harm_after, harm_avoided_pct, services_protected, forecast_after
```

`type` הוא `backup` (השירות ממשיך לעבוד, למשל גנרטור או מוקד חלופי) או `restore` (השירות תוקן).
`minutes` אופציונלי: כמה זמן הגיבוי מחזיק. בלי השדה, לכל השעה.

---

## data

**מה לעשות:** לשלוח אירועים ל-`POST /events`, אחד בכל קריאה, בפורמט של `data/schema/event.schema.json`.

```bash
curl -X POST http://localhost:8000/events -H "Content-Type: application/json" -d '{
  "id": "E8", "timestamp": "2026-12-03T10:25:00+02:00",
  "source": "field_team", "source_reliability": 0.8, "category": "infrastructure",
  "title": "הפסקת מים בשכונה ד׳", "affected_services": ["svc-water-supply-d"],
  "affected_population": 18000, "severity_reported": 4, "verified": true, "status": "new"
}'
```

- התשובה (201) היא האירוע עם התוספות של ה-ML.
- אירוע לא תקין מחזיר 422 עם שם השדה והשגיאה. שדה שלא מופיע בסכמה נדחה.
- שליחה חוזרת של אותו `id` מעדכנת את האירוע. כך משנים `status` (למשל ל-`resolved`).
- `affected_services` חייב להכיל מזהים שמופיעים ב-`services` של התרחיש; מזהה לא מוכר לא ישפיע על כלום.
- בלי `affected_population` האירוע נספר לפי התושבים שהשירותים ב-`affected_services` משרתים. בלי שניהם, 0 ברכיב האוכלוסייה.

**קובצי תרחיש:**

- כל קובץ JSON ב-`data/scenarios/` עם `scenario_id` מופיע ב-`GET /scenarios` (`scenario_id`, `title`, `events` = כמה דיווחים כתובים בו, `driven_by`, `active`). `driven_by: "simulator"` אומר שאין בו דיווחים כתובים: הסימולטור כותב אותם, ולכן "הפעלה" במסוף פותחת את הסימולטור.
- `POST /scenario/start?scenario_id=<id>` מאפס, עובר לתרחיש הזה ומזרים את האירועים שלו לפי ה-`timestamp`. בלי `scenario_id`, התרחיש הפעיל רץ שוב.
- `POST /scenario/reset?scenario_id=<id>` עובר לעיר של התרחיש (שירותים, משאבים) בלי לשלוח אירועים, ו-`GET /scenarios/<id>` מחזיר את הקובץ כולו. כך עובד הסימולטור התלת-ממדי: הוא שולח את האירועים בעצמו, בקצב של ההדמיה.
- `&speed=<n>` ב-`POST /scenario/reset` (בין 0 ל-120, לא כולל 0) קובע את הקצב של העולם המדומה בשרת: היחידות נוסעות, מדברות בקשר והגורמים עונים פי n מהר מהמציאות. `POST /scenario/speed?speed=<n>` משנה את הקצב באמצע (הסימולטור שולח אותו כשמשנים מהירות ב-HUD), ו-`GET /scenario/status` מחזיר אותו ב-`speed`. זה חלק מההדמיה, לא מהמוצר.
- התרחישים: `scenario-1020` (חמישה דיווחים בבת אחת, כולל מתקפת כופרה שה-SOC זיהה, במרכז באר שבע ובשכונה ד׳) `scenario-quake` (רעידת אדמה בבאר שבע האמיתית: 13 דיווחים ב-4 דקות שהופכים ל-9 תקריות, כולל קריסה במכללת סמי שמעון) ו-`scenario-missiles` (מטח טילים על באר שבע עם טילים מתפצלים וכיפת ברזל; `"driven_by": "simulator"` ו-`"events": []`: אין דיווחים כתובים מראש, הסימולטור התלת-ממדי כותב כל דיווח ממה שקרה בו: איפה נפל כל טיל או תת-חימוש, מה נפגע ומה יורט. הפרמטרים של ההדמיה בסעיף `attack` של הקובץ, והמוצר לא קורא אותו).
- **מפה אמיתית:** תרחיש יכול לכתוב `"map": "maps/beersheva.json"`. ה-state מחזיר אותו ב-`city.map`, ולוח הבקרה והסימולטור מציירים את העיר האמיתית מתחת לאירועים. הקובץ נוצר מ-OpenStreetMap עם `python3 data/maps/fetch_beersheva.py` (מוריד כ-9MB, כותב כ-1.4MB; `--offline` בונה מחדש מההורדה האחרונה). יחידות: דצימטרים מזרחה (x) וצפונה (y) ממרכז העיר. רישיון ODbL: כל מסך שמציג את המפה כותב "© OpenStreetMap contributors".
- `raw.osm_building` באירוע (אופציונלי, בתוך `raw` של הסכמה) מצביע על הבניין האמיתי שהדיווח עליו; המפה צובעת אותו, והסימולטור מפיל אותו.
- תרחיש חדש צריך את אותו מבנה כמו `scenario-1020.json`: `scenario_id`, `city`, `services`, `dependencies`, `resources`, `events`.
- לכל קשת ב-`dependencies` אפשר להוסיף שלושה שדות אופציונליים שהתחזית משתמשת בהם:
  `impact` (0 עד 1, כמה קשה נפגע התלוי), `delay_min` (דקות עד שהפגיעה מגיעה), `backup_min` (כמה זמן התלוי מחזיק לבד).
  בלי השדות, המספרים נלקחים מ-`ml/edge_params.json`, ואם גם שם אין: `impact` 0.8, `delay_min` 15.
- המשימות המוצעות באות מ-`backend/playbook.json`. חלק מהחוקים שם מפנים למזהי שירותים ומשאבים מסוימים (`svc-hotline`, `svc-water-pump-d`, `svc-road-soroka`); תרחיש חדש עם מזהים אחרים צריך חוקים משלו.
- הבלוק `expected` בתרחיש הוא מבחן הקבלה. אם משנים אירועים בתרחיש 10:20, מעדכנים גם אותו ומריצים את הבדיקות.

---

## backend ו-ml

- נתיבים חדשים נכנסים ל-`backend/main.py`; מצב חדש נכנס ל-`backend/store.py`.
- חוקי המשימות המוצעות: `backend/playbook.json`. חוק נדלק לפי קטגוריית אירוע (`category`, `min_severity`, ואופציונלית `keywords` שאחת מהן חייבת להופיע בדיווח ו-`not_keywords` שאף אחת מהן לא מופיעה, למשל "אין נפגעים" לא מזמין מד״א והתרעה על שיגור לא מפנה שכונה) או לפי סטטוס של שירות (`service_id`, `status`; `at_risk` = רק בתחזית, האירועים שמאחורי ההצעה הם אלה שמתחילים את השרשרת).
- משקלות הציון: `ml/config.py`. הקישור בין אירועים נקבע על ידי מודל מאומן (`ml/link_model.json`); מאמנים אותו מחדש עם `python3 -m ml.train` ולא עורכים את הקובץ ביד. אחד המאפיינים שלו, `real_calls`, בא ממודל שלמד מקריאות 911 אמיתיות (`ml/call_model.json`, `python3 -m ml.calls.train`, מאמנים אותו קודם).
- `POST /events` עובר דרך הלולאה של ה-ML (`backend/inference.py`): הדיווח מקושר, ה-ML רץ שוב על הכול, הריצה נרשמת ב-`state.inference`, והמצב נשלח. התשובה לא השתנתה (הדיווח עם מה שה-ML הוסיף). פירוט ומדידות: [`ml/README.md`](../ml/README.md).
- כל שינוי ששובר שדה קיים ב-`state` מחייב עדכון של המסמך הזה, הרצה של `backend.export_examples` והודעה לשאר הצוותים. שדה חדש אפשר להוסיף בלי לשאול.

בדיקות, לפני כל PR:

```bash
python3 -m unittest discover -s ml/tests -t .
python3 -m unittest discover -s ai/tests -t .
.venv/bin/python -m unittest discover -s backend/tests -t .
cd frontend && npm run build
```

## מה עדיין לא הוחלט

- **איזה מודל שפה.** ממומש עם מודל מקומי קטן (`gemma4:e2b` ב-Ollama, D9, D13). אפשר להחליף מודל במשתנה סביבה; זה משפיע רק על `ai/`.
- **אישור התוכן עם מומחה התוכן.** משקלות הציון, מספרי הקשתות וחוקי ה-playbook הם הערכה. מודל הקישור אומן על תרחישים מדומים, כי אין דאטה אמיתי מתויג.
- **משימות מה-AI.** ההצעות הקבועות באות מה-playbook (`suggested_tasks`), והפעולה הראשונה בתקרית נבחרת מהן לפי "חיי אדם קודם" (`life_rank`, D20); ה-AI מסביר אותה ואומר מה הוא היה בוחר. רק בתקרית בלי משימה מוכנה ההמלצה היא של ה-AI, בלי `suggestion_id`, ונכנסת כמשימה ידנית (`POST /tasks` עם `title`). את הסדר צריך לאשר עם מומחה התוכן: ארבע שאלות פתוחות ב-`OPEN_QUESTIONS` של `ai/eval_advice.py`.
