# backend — API, קורלציה ותעדוף

**אחריות:** קליטת אירועים, משימות ומשאבים, ועדכונים חיים ל-frontend.
הקורלציה, ציון ה-Risk/Impact והתחזית נמצאים ב-[`ml/`](../ml/README.md); ה-backend קורא להם ומגיש את התוצאה.

**זה ה-backend של הפרויקט. אל תקימו שרת נוסף:** ה-frontend וה-AI קוראים מה-API הזה, ו-data שולח אליו אירועים.

## הרצה

מריצים מתיקיית השורש של הריפו:

```bash
./dev.sh
```

או ידנית (ב-Windows: `.venv\Scripts\` במקום `.venv/bin/`):

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```

- תיעוד אינטראקטיבי של כל הנתיבים: http://localhost:8000/docs
- טעינת תרחיש ההדגמה: `curl -X POST "http://localhost:8000/scenario/start?speed=20"`
- בדיקות: `.venv/bin/python -m unittest discover -s backend/tests -t .`

## ממשקים

| | נתיב | מה |
|---|---|---|
| POST | `/events` | קליטת אירוע לפי `data/schema/event.schema.json`. אותו `id` שוב = עדכון האירוע (למשל שינוי `status`). מחזיר את האירוע עם התוספות של ה-ML. |
| GET | `/events` | כל האירועים, מהציון הגבוה לנמוך, עם `related_event_ids`, `incident_id`, `confidence`, `risk` |
| GET | `/clusters` | תקריות: קבוצות אירועים קשורים, עם ההסבר למה הם קשורים |
| GET | `/forecast` | שירותים שצפויים להיפגע בשעה הקרובה |
| GET | `/services` | שירותים, סטטוס חי (`ok` / `at_risk` / `degraded` / `down`) ותלויות |
| GET | `/resources` | משאבים וזמינות |
| GET | `/tasks` | כל המשימות |
| GET | `/tasks/suggested` | משימות שהמערכת מציעה לפי `playbook.json`, עם משאב מוצע ו-`impact`. שום דבר לא קורה עד שמאשרים. |
| POST | `/tasks` | אישור הצעה (`suggestion_id`, `resource_id`), או משימה ידנית (`title`, `priority`, `event_ids`, `resource_id`, `deadline`) |
| PATCH | `/tasks/{id}` | שיוך משאב או שינוי סטטוס (`open` / `assigned` / `in_progress` / `done` / `cancelled`). משימה עם `action` שמגיעה ל-`done` מעדכנת את התחזית. |
| GET | `/timeline` | מה קרה, לפי הסדר: דיווחים, קישורים בין אירועים, תחזיות ומשימות |
| POST | `/what-if` | השוואת השעה הקרובה עם ובלי פעולה: `{"actions": [{"type": "backup", "service_id": "..."}]}` |
| GET | `/state` | הכול באובייקט אחד. **מזה ה-AI בונה את התדריך ומזה ה-frontend מצייר את המסך.** |
| GET | `/briefing` | תדריך ה-AI שנכתב ברקע על ידי מודל מקומי למצב הנוכחי (`ai/briefing.py`). אף פעם לא מחכה למודל: בזמן שהוא כותב, או בלעדיו, מחזיר תדריך גיבוי (`"source": "fallback"`, ו-`"pending": true` כשהמודל באמצע). |
| POST | `/ask` | שאלה חופשית לעוזר (`{"question": "..."}`): תשובה של המודל המקומי מה-state ומהנהלים, עם מזהי האירועים שהיא נשענת עליהם |
| GET | `/incidents/{id}/advice` | מה עושים בתקרית: נהלים מהמאגר (`ai/knowledge.py`) וחלופות של המודל המקומי שמצטטות אותם (`ai/advice.py`). בלי מודל: צעדי הנהלים עצמם. |
| WS | `/live` | בכל שינוי נשלח `{"type": "state", "reason": "...", "state": {...}}` עם אותו אובייקט של `/state` |
| GET | `/scenarios` | קובצי התרחיש שב-`data/scenarios/` |
| GET | `/scenarios/{id}` | קובץ תרחיש שלם (הסימולטור התלת-ממדי ממקם ממנו את העיר) |
| POST | `/scenario/start?speed=20` | איפוס והזרמת תרחיש לפי הזמנים שלו. `speed=0` טוען הכול בבת אחת. `scenario_id` עובר לתרחיש אחר. |
| POST | `/scenario/reset` | מחיקת כל האירועים והמשימות. עם `scenario_id`: מעבר לעיר של תרחיש אחר בלי לשלוח את האירועים שלו |
| | `/simulations/`, `/` | דפי מתקפות הסייבר (`data/simulations/`), ולוח הבקרה והסימולטור אחרי `npm run build` |
| GET | `/scenario/status` | כמה אירועים כבר הוזרמו |

אירוע לא תקין מחזיר 422 עם שם השדה והשגיאה. הסכמה היא מקור האמת היחיד: ה-backend מאמת מול קובץ הסכמה עצמו.

## מה כל תת-צוות צריך מכאן

הפירוט המלא, עם דוגמאות קוד לכל תת-צוות: [`docs/integration.md`](../docs/integration.md).

דוגמאות אמיתיות של כל תשובה: [`docs/examples/`](../docs/examples/).

- **frontend:** להתחבר ל-`WS /live` ולצייר את ה-`state` שמגיע. אין צורך ב-polling. לפעולות: `POST /tasks`, `PATCH /tasks/{id}`, `POST /what-if`.
- **ai:** `build_briefing(state)` ו-`build_advice(state, incident_id)` קיימות ורצות ברקע (`assistant.py`). שיפורים נכנסים ל-`ai/` ולנהלים ב-`ai/knowledge_base/playbooks/`.
- **data:** לשלוח אירועים ל-`POST /events`, או להוסיף קובץ תרחיש ל-`data/scenarios/` ולהפעיל אותו ב-`/scenario/start?scenario_id=...`.

## מבנה

- `main.py`: הנתיבים, אימות האירוע, WebSocket, הזרמת התרחיש.
- `store.py`: המצב בזיכרון: אירועים, משימות, משאבים, timeline, ומופע של `ml.Engine`.
- `playbook.json`, `playbook.py`: החוקים שמציעים משימות, ובחירת המשאב הפנוי הקרוב.
- `briefing.py`: תדריך הגיבוי, בלי מודל שפה, כולל שורת הסיכום (`headline`).
- `assistant.py`: מריץ את ה-AI ברקע: כותב תדריך אחרי כל שינוי (אחרי הפסקה קצרה), שומר אותו למצב שבשבילו נכתב, מכין חלופות לתקריות הדחופות. `CLOUD9_AI=off` מכבה אותו.
- `export_examples.py`: מייצר את `docs/examples/` מהתשובות האמיתיות.

## מה עדיין אין

- **חוקי ה-playbook נכתבו לשני התרחישים (10:20 ורעידת האדמה).** חלקם מפנים למזהי שירותים מסוימים, ומומחה התוכן עוד לא עבר עליהם.
- **אין שמירה לדיסק ואין הרשאות.** הפעלה מחדש של השרת מוחקת הכול.
- **תהליך אחד בלבד.** המצב בזיכרון, אז אין להריץ עם כמה workers.
