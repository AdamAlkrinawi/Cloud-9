# ml — קורלציה, ציון סיכון ותחזית שעה קדימה

**אחריות:** לקחת את האירועים שנכנסים, לקבץ אותם לתקריות, לתת לכל אירוע ציון וודאות, ולחזות אילו שירותים ייפגעו בשעה הקרובה.
ה-backend קורא לשכבה הזאת; ה-AI וה-frontend קוראים את הפלט שלה דרך ה-API.

אין כאן תלויות חיצוניות: Python 3.9 ומעלה, ספרייה סטנדרטית בלבד.

## הרצה

```bash
python3 -m ml.run_scenario            # מריץ את תרחיש 10:20 ומשווה ל-expected
python3 -m ml.run_scenario --json     # הפלט המלא כ-JSON
python3 -m unittest discover -s ml/tests -t .
```

## שלושת החלקים

| קובץ | מה הוא עושה | איך |
|---|---|---|
| `grouping.py` | אילו דיווחים שייכים לאותה תקרית | ציון קשר לכל זוג אירועים: מקום, שירותים תלויים, תוכן דומה. הפרש זמן מחליש את הקשר. |
| `scoring.py` | ודאות וציון Risk/Impact לכל אירוע | סכום משוקלל לפי D6, עם פירוט הרכיבים ומשפט הסבר |
| `cascade.py` | מה ייפגע בשעה הקרובה, ומה קורה אם פועלים | סימולציה על גרף התלויות: עוצמת פגיעה, עיכוב וזמן גיבוי לכל קשת |

`engine.py` מחבר את שלושתם. כל אירוע חדש מחשב מחדש את כל התמונה, כך שהציונים והתחזית תמיד מעודכנים.

```python
from ml import Engine

engine = Engine.from_scenario("data/scenarios/scenario-1020.json")
state = engine.add_event(event)      # לכל אירוע שנכנס; אותו id = עדכון (למשל שינוי סטטוס)
engine.what_if([{"type": "backup", "service_id": "svc-water-pump-d"}])     # השוואה, בלי לשנות כלום
engine.set_actions([{"type": "backup", "service_id": "svc-water-pump-d"}]) # פעולה שכבר בוצעה
```

`set_actions` משנה את המצב החי: השירות מסומן `protected`, מפסיק להעביר פגיעה הלאה, והתחזית מתעדכנת.
ה-backend קורא לה כשמשימה עם `action` מגיעה ל-`done`.

## הפלט (`state`)

```json
{
  "generated_at": "2026-12-03T10:23:00+02:00",
  "priority": ["E5", "E3", "E7", "E6", "E1", "E4", "E2"],
  "events": [{
    "id": "E4",
    "incident_id": "INC-E4",
    "related_event_ids": ["E5", "E7"],
    "duplicate_of": [],
    "confidence": { "value": 0.87, "base": 0.7, "corroborated_by": ["E5"], "flags": ["unverified"] },
    "risk": {
      "score": 54.8,
      "components": { "criticality": 60, "life_safety": 36, "population": 48, "trend": 63.2, "certainty": 87 },
      "explanation": "ציון 55: בעיקר קריטיות השירות 60 ואוכלוסייה מושפעת 48. ..."
    }
  }],
  "incidents": [{
    "id": "INC-E4", "event_ids": ["E4", "E5", "E7"], "lead_event_id": "E5", "score": 83.9,
    "standalone": false, "explanation": "אותו מקום (כ-73 מטר); ...", "links": []
  }],
  "services": [{ "id": "svc-hotline", "status": "down", "protected": false, "degradation_now": 0.8, "degradation_expected": 0.8, "event_ids": ["E3"] }],
  "forecast": [{
    "service_id": "svc-water-supply-d", "within_minutes": 29, "already_likely": false,
    "expected_degradation": 0.54, "population": 18000, "confidence": 0.76,
    "chain": ["svc-water-pump-d", "svc-water-supply-d"], "event_ids": ["E6"],
    "text": "אספקת מים — שכונה ד׳: צפוי להיפגע בתוך כ-30 דקות (18,000 תושבים). ..."
  }]
}
```

- `services[].status`: `ok`, `at_risk` (לא דווח, אבל צפוי להיפגע), `degraded`, `down`.
- `confidence.flags`: `unverified`, `needs_verification`, `suspected_disinformation`.
- `forecast[].already_likely`: השירות כנראה כבר נפגע, אבל אף מקור לא דיווח על זה.
- השעון של המערכת הוא הזמן של האירוע האחרון שהתקבל, לא שעון הקיר.

## המספרים, ואיפה משנים אותם

- `config.py`: משקלות הציון (D6), רמת הסכנה לכל קטגוריה, ספי הקורלציה.
- `edge_params.json`: לכל קשת בגרף התלויות: `impact`, `delay_min`, `backup_min`. אפשר גם לכתוב את שלושת השדות ישירות על הקשת בקובץ התרחיש; מה שכתוב שם גובר.

אף מספר לא נלמד מדאטה, כי אין דאטה מתויג. כולם הערכה, וצריך לאשר אותם עם מומחה התוכן.

## מגבלות שכדאי להכיר

- **נבדק על תרחיש אחד.** הפרמטרים כוונו עד שהתוצאה תאמה את `expected` בתרחיש 10:20. על תרחיש שני הם עלולים לטעות.
- **"תוכן דומה" הוא מילון מילות מפתח** (`semantic.py`), לא מודל שפה. דיווח במילים שלא במילון לא יקושר לפי תוכן. אפשר להחליף אותו בכל אובייקט עם `similarity(a, b)`, למשל מודל embeddings רב-לשוני.
- **אירוע בלי `affected_population` מקבל 0 ברכיב האוכלוסייה** (כמו E2). לא משלימים את המספר מהשירות.
- **`what_if` משווה לפי מדד אחד:** תושבים מושפעים, משוקלל בעוצמת הפגיעה ובקריטיות. שירות עירוני רחב מכריע את המדד, אז הצלה של שכונה אחת נראית קטנה באחוזים.
- **הכול בזיכרון.** אין שמירה לדיסק.
