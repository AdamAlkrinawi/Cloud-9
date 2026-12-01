# backend — API, קורלציה ותעדוף

**אחריות:** קליטת אירועים, משימות ומשאבים, ועדכונים חיים ל-frontend.
הקורלציה, ציון ה-Risk/Impact והתחזית נמצאים ב-[`ml/`](../ml/README.md); ה-backend קורא להם ומגיש את התוצאה.

**זה ה-backend של הפרויקט. אל תקימו שרת נוסף:** ה-frontend וה-AI קוראים מה-API הזה, ו-data שולח אליו אירועים.

## הרצה

מריצים מתיקיית השורש של הריפו:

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
| POST | `/tasks` | יצירת משימה: `title`, `priority` (`critical` / `high` / `normal`), `event_ids`, `resource_id`, `deadline` |
| PATCH | `/tasks/{id}` | שיוך משאב או שינוי סטטוס (`open` / `assigned` / `in_progress` / `done` / `cancelled`) |
| POST | `/what-if` | השוואת השעה הקרובה עם ובלי פעולה: `{"actions": [{"type": "backup", "service_id": "..."}]}` |
| GET | `/state` | הכול באובייקט אחד. **מזה ה-AI בונה את התדריך ומזה ה-frontend מצייר את המסך.** |
| GET | `/briefing` | תדריך ה-AI: קורא ל-`build_briefing(state)` מ-`ai/briefing.py`. מחזיר 503 עד שהקובץ קיים. |
| WS | `/live` | בכל שינוי נשלח `{"type": "state", "reason": "...", "state": {...}}` עם אותו אובייקט של `/state` |
| POST | `/scenario/start?speed=20` | איפוס והזרמת תרחיש ההדגמה לפי הזמנים שלו. `speed=0` טוען הכול בבת אחת. |
| POST | `/scenario/reset` | מחיקת כל האירועים והמשימות |
| GET | `/scenario/status` | כמה אירועים כבר הוזרמו |

אירוע לא תקין מחזיר 422 עם שם השדה והשגיאה. הסכמה היא מקור האמת היחיד: ה-backend מאמת מול קובץ הסכמה עצמו.

## מה כל תת-צוות צריך מכאן

- **frontend:** להתחבר ל-`WS /live` ולצייר את ה-`state` שמגיע. אין צורך ב-polling. לפעולות: `POST /tasks`, `PATCH /tasks/{id}`, `POST /what-if`.
הפירוט המלא, עם דוגמאות קוד לכל תת-צוות: [`docs/integration.md`](../docs/integration.md).

- **ai:** לכתוב `build_briefing(state)` ב-`ai/briefing.py`; ה-backend מגיש אותה ב-`GET /briefing`. הפונקציה מקבלת את האובייקט של `GET /state` ובונה ממנו את התדריך. `priority` ו-`incidents` נותנים את האירועים הקריטיים, `forecast` את `expected_impacts`, `summary.unassigned_critical_tasks` ו-`summary.unverified_event_ids` את השאר. את החלופות אפשר לבסס על `POST /what-if`.
- **data:** לשלוח אירועים ל-`POST /events`. `/scenario/start` כבר מזרים את קובץ התרחיש, אז מחולל נפרד נדרש רק לתרחישים שלא יושבים בקובץ.

## מבנה

- `main.py`: הנתיבים, אימות האירוע, WebSocket, הזרמת התרחיש.
- `store.py`: המצב בזיכרון: אירועים, משימות, משאבים, ומופע של `ml.Engine`.

## מה עדיין אין

- **אין יצירה אוטומטית של משימות.** משימה נוצרת רק ב-`POST /tasks`. מי מציע את המשימות (ה-AI, או טבלת חוקים) עדיין לא הוחלט.
- **אין שמירה לדיסק ואין הרשאות.** הפעלה מחדש של השרת מוחקת הכול.
- **תהליך אחד בלבד.** המצב בזיכרון, אז אין להריץ עם כמה workers.
