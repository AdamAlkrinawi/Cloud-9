# איך כל תת-צוות מתחבר למערכת

המסמך הזה הוא החוזה בין תתי-הצוותים. מי שכותב קוד (אדם או סוכן AI) קורא אותו לפני שהוא מתחיל.

## התמונה הכללית

```
data  ──POST /events──▶  backend (FastAPI, פורט 8000)  ──WS /live──▶  frontend
                              │        ▲
                              ▼        │ GET /state, POST /tasks, POST /what-if
                             ml        │
                    (קורלציה, ציון, תחזית)   ai: build_briefing(state) ──▶ GET /briefing
```

- **יש שרת אחד בלבד:** `backend/`, FastAPI. אף תת-צוות לא מקים שרת משלו.
- **יש אובייקט מצב אחד:** מה ש-`GET /state` מחזיר. ה-frontend מצייר אותו וה-AI בונה ממנו את התדריך.
- **יש סכמת אירוע אחת:** `data/schema/event.schema.json`. ה-backend דוחה כל אירוע שלא עומד בה.

## הרצת השרת (כל אחד, על המחשב שלו)

מתיקיית השורש של הריפו:

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```

ואז, בטרמינל אחר, טוענים את תרחיש ההדגמה:

```bash
curl -X POST "http://localhost:8000/scenario/start?speed=20"
```

- כתובת בסיס: `http://localhost:8000`
- תיעוד אינטראקטיבי של כל הנתיבים, עם הסכמות: `http://localhost:8000/docs`
- `speed=20` מזרים את התרחיש פי 20 מהר מהמציאות (5 דקות ב-15 שניות). `speed=0` טוען הכול בבת אחת.
- CORS פתוח לכל מקור, אז frontend שרץ על פורט אחר יכול לפנות ישירות.

## אובייקט המצב (`GET /state`, וגם בכל הודעה ב-`WS /live`)

```json
{
  "generated_at": "2026-12-03T10:23:00+02:00",
  "priority": ["E5", "E3", "E7", "E6", "E1", "E4", "E2"],
  "events": [{
    "id": "E5", "timestamp": "...", "source": "police", "category": "security",
    "title": "...", "location": { "lat": 31.2455, "lng": 34.7955, "area": "מרכז" },
    "status": "new", "verified": true,
    "incident_id": "INC-E4",
    "related_event_ids": ["E4", "E7"],
    "duplicate_of": [],
    "confidence": { "value": 0.98, "base": 0.97, "corroborated_by": ["E4"], "flags": [] },
    "risk": {
      "score": 83.9,
      "components": { "criticality": 100, "life_safety": 100, "population": 48.2, "trend": 63.2, "certainty": 98 },
      "explanation": "ציון 84: בעיקר קריטיות השירות 100 וסכנת חיים וביטחון 100. ..."
    }
  }],
  "incidents": [{
    "id": "INC-E4", "event_ids": ["E4", "E5", "E7"], "lead_event_id": "E5",
    "label": "אירוע ביטחוני בכיכר המרכזית", "score": 83.9, "standalone": false,
    "explanation": "אותו מקום (כ-73 מטר); תוכן דומה (crowd)",
    "links": [{ "a": "E4", "b": "E5", "score": 0.93, "kind": "related", "reasons": [] }]
  }],
  "services": [{
    "id": "svc-hotline", "name": "מוקד עירוני", "criticality": 5, "population_served": 210000,
    "location": { "lat": 31.251, "lng": 34.788, "area": "מרכז" },
    "status": "down", "degradation_now": 0.8, "degradation_expected": 0.8,
    "event_ids": ["E3"], "depends_on": ["svc-telephony"]
  }],
  "forecast": [{
    "service_id": "svc-water-supply-d", "service_name": "אספקת מים — שכונה ד׳",
    "within_minutes": 29, "already_likely": false, "expected_degradation": 0.54,
    "criticality": 5, "population": 18000, "confidence": 0.76,
    "chain": ["svc-water-pump-d", "svc-water-supply-d"], "event_ids": ["E6"],
    "text": "אספקת מים — שכונה ד׳: צפוי להיפגע בתוך כ-30 דקות (18,000 תושבים). ..."
  }],
  "tasks": [{
    "id": "T1", "title": "...", "priority": "critical", "status": "open",
    "event_ids": ["E6"], "resource_id": null, "deadline": null, "created_at": "..."
  }],
  "resources": [{ "id": "res-generator-d", "type": "generator", "name": "גנרטור נייד", "status": "available" }],
  "summary": {
    "events": 7, "incidents": 3,
    "unassigned_critical_tasks": 1,
    "unverified_event_ids": ["E7"]
  }
}
```

ערכים אפשריים:

| שדה | ערכים |
|---|---|
| `events[]` | כל שדות הסכמה, ועוד `incident_id`, `related_event_ids`, `duplicate_of`, `confidence`, `risk`. ממוינים מהציון הגבוה לנמוך. |
| `risk.score`, רכיבי `risk.components` | 0 עד 100 |
| `confidence.value`, `degradation_*`, `expected_degradation` | 0 עד 1 |
| `confidence.flags` | `unverified`, `needs_verification`, `suspected_disinformation` |
| `services[].status` | `ok`, `at_risk` (לא דווח אבל צפוי להיפגע), `degraded`, `down` |
| `forecast[].already_likely` | `true` = כנראה כבר נפגע, אבל אף מקור לא דיווח |
| `tasks[].status` | `open`, `assigned`, `in_progress`, `done`, `cancelled` |
| `tasks[].priority` | `critical`, `high`, `normal` |
| `resources[].status` | מה שכתוב בתרחיש (`available`, `standby`), או `assigned` כשהמשאב משויך למשימה |

השעון של המערכת (`generated_at`) הוא הזמן של האירוע האחרון שהתקבל, לא שעון הקיר.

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
`event:E5`, `task:T1`, `reset`, `scenario:loaded`.

**איזה שדה לאיזה מסך** (המסכים מהחלטה D4):

| מסך | מאיפה |
|---|---|
| מפת COP | `events[].location` לסמנים, `risk.score` לצבע, `incident_id` לקיבוץ. `services[].location` ו-`status` לשכבת השירותים. |
| רשימה מדורגת | `events` לפי הסדר שבו הם מגיעים. להציג `risk.score` ו-`risk.explanation`. לסמן אירוע עם `needs_verification` ב-`confidence.flags`. |
| Timeline | `events` ממוינים לפי `timestamp` |
| תקריות | `incidents[]`: `label`, `event_ids`, `explanation` |
| תחזית | `forecast[].text`, `within_minutes` |
| לוח משימות ומשאבים | `tasks[]`, `resources[]` |
| תדריך ה-AI | `GET /briefing` (ראו סעיף ai) |

**פעולות של המשתמש:**

```js
// יצירת משימה
fetch("http://localhost:8000/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title: "הצבת גנרטור", priority: "critical", event_ids: ["E6"] }) });

// שיוך משאב, או שינוי סטטוס. שולחים רק את השדות שמשתנים.
fetch("http://localhost:8000/tasks/T1", { method: "PATCH", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ resource_id: "res-generator-d" }) });

// כפתורי ההדגמה
fetch("http://localhost:8000/scenario/start?speed=20", { method: "POST" });
fetch("http://localhost:8000/scenario/reset", { method: "POST" });
```

אחרי כל פעולה כזאת ה-state המעודכן מגיע לבד ב-`/live`, אז אין צורך לעדכן את המסך ידנית.

---

## ai

**מה לעשות:** לכתוב קובץ אחד, `ai/briefing.py`, עם פונקציה אחת:

```python
def build_briefing(state: dict) -> dict:
    """מקבלת את אובייקט המצב, מחזירה את התדריך בפורמט שב-ai/README.md."""
```

ה-backend כבר מגיש אותה ב-`GET /briefing`: הוא קורא לפונקציה עם ה-`state` ומחזיר את התוצאה. עד שהקובץ קיים, הנתיב מחזיר 503. **לא מקימים שרת נפרד ל-AI.**

**מאיפה כל שדה בתדריך:**

| שדה בתדריך | מאיפה ב-`state` |
|---|---|
| `top_critical` | שלושת הראשונים ב-`priority`, או ה-`lead_event_id` של שלוש התקריות הראשונות ב-`incidents`. הטקסט נשען על `risk.explanation` ועל `incidents[].explanation`. |
| `expected_impacts` | `forecast[]`: `text`, `service_id`, `within_minutes` |
| `unassigned_critical_tasks` | `summary.unassigned_critical_tasks` |
| `unverified` | `summary.unverified_event_ids`. `suspected_deepfake` הוא `true` כשב-`confidence.flags` של האירוע יש `suspected_disinformation`. |
| `decision_options` | המודל מציע חלופות; את המחיר והתועלת אפשר לבסס על `POST /what-if` |

**כללים:**

- כל משפט בתדריך מפנה למזהי אירועים שקיימים ב-`state` (`event_ids`). לא להמציא מזהים.
- מספרים (ציון, דקות, תושבים) לוקחים מה-`state` כמו שהם. המודל מנסח, הוא לא מחשב.
- אירוע עם `needs_verification` מוצג כלא מאומת, לא כעובדה.
- הפונקציה רצה בכל קריאה ל-`/briefing`. אם קריאה למודל איטית, לשמור את התשובה האחרונה לפי `state["generated_at"]`.
- אם המודל לא זמין, להחזיר תדריך שנבנה ישירות מה-`state` בלי מודל, כדי שההדגמה לא תיתקע.
- מפתחות API רק ב-`.env`, שלא נכנס ל-git.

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
- בלי `affected_population` האירוע מקבל 0 ברכיב האוכלוסייה של הציון.

**קובץ התרחיש:**

- `POST /scenario/start` מזרים את האירועים שב-`data/scenarios/scenario-1020.json` לפי ה-`timestamp` שלהם. אירוע שתוסיפו לקובץ יוזרם אוטומטית, אז מחולל נפרד נדרש רק לדאטה שלא יושב בקובץ.
- תרחיש אחר: מפעילים את השרת עם `CLOUD9_SCENARIO=data/scenarios/<file>.json`.
- לכל קשת ב-`dependencies` אפשר להוסיף שלושה שדות אופציונליים שהתחזית משתמשת בהם:
  `impact` (0 עד 1, כמה קשה נפגע התלוי), `delay_min` (דקות עד שהפגיעה מגיעה), `backup_min` (כמה זמן התלוי מחזיק לבד).
  בלי השדות, המספרים נלקחים מ-`ml/edge_params.json`.
- הבלוק `expected` בתרחיש הוא מבחן הקבלה של ה-ML. אם משנים אירועים, מעדכנים גם אותו ומריצים את הבדיקות.

---

## backend ו-ml

- נתיבים חדשים נכנסים ל-`backend/main.py`; מצב חדש נכנס ל-`backend/store.py`.
- משקלות הציון וספי הקורלציה: `ml/config.py`. פירוט: [`ml/README.md`](../ml/README.md).
- כל שינוי ששובר שדה קיים ב-`state` מחייב עדכון של המסמך הזה והודעה לשאר הצוותים. שדה חדש אפשר להוסיף בלי לשאול.

בדיקות, לפני כל PR:

```bash
python3 -m unittest discover -s ml/tests -t .
.venv/bin/python -m unittest discover -s backend/tests -t .
```

## מה עדיין לא הוחלט

- **מי יוצר משימות.** כרגע משימה נוצרת רק ב-`POST /tasks`. צריך להחליט אם ה-AI מציע משימות והמפקד מאשר, או שיש טבלת חוקים.
- **איזה מודל שפה.** D5 מציע API חיצוני; עלתה גם אפשרות של מודל מקומי. זה משפיע רק על `ai/briefing.py`.
- **אישור המספרים.** המשקלות ומספרי הקשתות הם הערכה וכוונו לתרחיש אחד. צריך לעבור עליהם עם מומחה התוכן.
