# סכמת האירוע

כל דיווח שנכנס למערכת, מכל מקור, הופך לאירוע אחד בפורמט הזה. זה החוזה בין כל תתי-הצוותים:
`data` מייצר אירועים כאלה, `backend` מקבל ומעבד אותם, `ai` ו-`frontend` קוראים אותם.

הסכמה המלאה: [`data/schema/event.schema.json`](../data/schema/event.schema.json)

## השדות

| שדה | חובה | מה זה | דוגמה |
|---|---|---|---|
| `id` | כן | מזהה ייחודי | `"E2"` |
| `timestamp` | כן | מתי הדיווח התקבל (ISO 8601) | `"2026-12-03T10:19:00+02:00"` |
| `source` | כן | מאיפה הגיע הדיווח | `"soc"` |
| `source_reliability` | כן | אמינות המקור, 0 עד 1 | `0.9` |
| `category` | כן | סוג האירוע | `"cyber"` |
| `title` | כן | כותרת קצרה בעברית | `"כופרה בשירות הטלפוניה בענן"` |
| `description` | לא | פירוט | |
| `location` | לא | `lat`, `lng` ושם אזור | `{"lat": 31.26, "lng": 34.79, "area": "צפון"}` |
| `affected_services` | לא | מזהי שירותים מתוך `services` בתרחיש | `["svc-telephony"]` |
| `affected_population` | לא | הערכת מספר תושבים מושפעים | `12000` |
| `severity_reported` | לא | חומרה כפי שדווחה במקור, 1 עד 5 | `4` |
| `verified` | כן | האם המידע אומת | `false` |
| `status` | כן | סטטוס הטיפול | `"new"` |
| `related_event_ids` | לא | ממלא מנוע הקורלציה, לא המקור | `["E1", "E3"]` |
| `raw` | לא | הדיווח המקורי כמו שהוא | |

## ערכים מותרים

- `source`: `soc`, `gsoc`, `municipal_hotline`, `iot`, `infrastructure`, `field_team`, `communications`, `police`, `social_media`
- `category`: `cyber`, `infrastructure`, `communications`, `security`, `load`, `emergency`, `disinformation`
- `status`: `new`, `verified`, `in_progress`, `resolved`, `false_alarm`

## שינוי בסכמה

רק באישור ראש הצוות, עם רישום ב-[`decisions.md`](decisions.md). שדה חדש תמיד אופציונלי, כדי לא לשבור קוד קיים.
