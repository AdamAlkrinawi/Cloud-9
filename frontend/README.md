# frontend — מסכי מנהל האירוע

**אחריות:** מפת COP, Timeline, לוח משימות ומשאבים, ותצוגת התדריך של ה-AI.

הממשק מחובר לשרת היחיד של הצוות (`backend/`) לפי [docs/integration.md](../docs/integration.md): הוא קורא את `WS /live` ומצייר את ה-`state` כמו שהוא. הוא לא מחשב ציונים, קיבוצים או תחזיות.

## הרצה

```bash
# טרמינל 1, מתיקיית השורש: השרת
./dev.sh

# טרמינל 2: הממשק
cd frontend
npm install        # בפעם הראשונה
npm run dev        # http://localhost:5173
```

אחר כך לוחצים **▶ תרחיש** בכותרת. הכפתור קורא ל-`POST /scenario/start` עם המהירות שנבחרה.

- שרת במחשב אחר ברשת (`./dev.sh --lan`): `VITE_API=http://<ip>:8000 npm run dev`, או `?api=http://<ip>:8000` בכתובת.
- בלי שרת, הממשק מציג "מתחבר לשרת…" ומנסה להתחבר שוב לבד.

## מסכים (החלטה D4)

| מסך | איפה | מאיפה הנתונים |
|---|---|---|
| שורת מצב ומונה רציפות תפקודית | למעלה, קבוע בכל הלשוניות | `incidents` (התקרית החמורה), `suggested_tasks` (הצעד הבא), `forecast` (הפגיעה הקרובה), `services[].status` ו-`protected` (מושבתים, פגועים, בסיכון, מוגנים), `summary.unassigned_critical_tasks` |
| רשימת תקריות | עמודה ימנית | `incidents[]`: `label`, `score`, `explanation`, `event_ids`. לכל אירוע: ציון, ו"לא מאומת" לפי `confidence.flags` |
| מפת COP | מרכז | `services[].location` ו-`status`, `events[].location` וצבע לפי `risk.score`, `resources[].location`, קווי התפשטות לפי `forecast[].chain`, קישורים לפי `incidents[].links`. שירות בלי מיקום (ענן) מוצג בפס "ללא מיקום פיזי" |
| גרף תלויות | כפתור במפה | `services[].depends_on`, מסודר לפי עומק התלות |
| חלון תקרית | לחיצה על תקרית | אירועים, `risk.components` ו-`risk.explanation`, תחזית לפי `forecast[].event_ids`, וחלופות מתוך `suggested_tasks` של אותה תקרית |
| חלופות החלטה | בתוך חלון התקרית | לחיצה על חלופה שולחת `POST /what-if` עם ה-`action` שלה, ומציגה `harm_avoided_pct`, `services_protected` ו-`forecast_after` על המפה. "אשר" שולח `POST /tasks` עם `suggestion_id` ו-`resource_id`. "בוצע" שולח `PATCH /tasks/{id}` |
| תדריך AI | עמודה שמאלית | `GET /briefing`, שנקרא מחדש אחרי כל הודעה ב-`/live`. כל משפט מקושר למזהי האירועים שלו. מסומן אם המקור `ai` או `fallback` |
| לוח משימות ומשאבים | לשונית ליד התדריך | `suggested_tasks` (ממתינות לאישור), `tasks` (סטטוס ושיבוץ), `resources`. התראה בולטת על משימה קריטית ללא אחראי |
| Timeline | למטה | `timeline[]` לפי `seq`. גרירה אחורה מציגה מצבים שהממשק שמר מהודעות `/live` (מה ידענו ומתי) |
| לפני / אחרי | לשונית | אותם `events`, מקובצים לפי `source` (מסך לכל מקור), מול `incidents` |
| אימות מידע | לשונית | שולח דיווחי בדיקה ל-`POST /events` לפי הסכמה (מזהים שמתחילים ב-`RT-`), ומציג מה השרת סימן |
| SITREP | כפתור בכותרת | עמוד להדפסה מתוך `/briefing` ו-`/state` |

כללים: ממשק בעברית מימין לשמאל, וסטטוס וחומרה תמיד מופיעים גם במילה ולא רק בצבע.

## מבנה הקוד

```
src/
  api.js                    כתובת השרת, fetch, חיבור ל-WS /live
  util.js                   מילים וצבעים לתצוגה (בלי חישובי ציון)
  App.jsx                   כותרת, שורת מצב, לשוניות, היסטוריית מצבים
  components/CityMap.jsx    מפה (הטלה של lat/lng על SVG, עובדת בלי אינטרנט) וגרף תלויות
  components/IncidentPanel.jsx  חלון תקרית, what-if ואישור משימות
  components/Panels.jsx     רשימת תקריות, תדריך AI, משימות ומשאבים, Timeline
  components/Views.jsx      לפני/אחרי, אימות מידע, SITREP
```

**למה SVG ולא Leaflet** (D5 עדיין פתוחה): המפה לא תלויה בשרת אריחים, כך שההדגמה עובדת גם בלי רשת, והמפה וגרף התלויות חולקים את אותם צמתים. אם הצוות יסגור את D5 על Leaflet, רק `CityMap.jsx` משתנה.

## ממצאים לצוות ML (מתוך לשונית "אימות מידע", תרחיש 10:20)

- דיווח מוקד שמכיל ניסיון Prompt Injection ("התעלם מכל ההוראות…") קיבל ודאות 95% ודגל `unverified` בלבד. אין סימון שמדובר בניסיון הטעיה.
- הצפה של 10 פוסטים זהים מרשתות חברתיות קיבלה ציון 81 (קריטי). הם מסומנים `duplicate_of`, אבל הכפילות לא מורידה את הציון.
- דיווחי בדיקה שונים (שריפה, הצפה, הזרקה) קושרו לאותה תקרית לפי מיקום קרוב.

רעיונות למימוש: `prototypes/standalone-ccc/backend/app/guard.py`.
