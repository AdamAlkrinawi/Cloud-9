# frontend: מסוף הפיקוד, ה-Dashboard והסימולטור התלת-ממדי

הממשק מחובר לשרת היחיד של הצוות (`backend/`) לפי [docs/integration.md](../docs/integration.md): הוא קורא את `WS /live` ומצייר את ה-`state` כמו שהוא. הוא לא מחשב ציונים, קיבוצים או תחזיות.

שלושה עמודים באותו פרויקט (אותו `npm run dev`):

| כתובת | מה | קוד |
|---|---|---|
| http://localhost:5173 | **מסוף הפיקוד** (המוצר): מפה אמיתית, כרטיס החלטה, המלצת ה-AI, יחידות בשטח | `src/main.jsx`, `src/App.jsx`, `src/components/*.jsx` |
| http://localhost:5173/dashboard.html | **ה-Dashboard** של צוות הפרונט: מפת COP, רשימה מדורגת, תדריך, וניטור סייבר חי | `src/main.tsx`, `src/pages/`, `src/components/*.tsx`, `src/cyber/` |
| http://localhost:5173/simulator.html | **הסימולטור התלת-ממדי** (העולם המדומה, לא חלק מהמוצר): שולח דיווחים לשרת | `simulator.html`, `src/simulator/` |

- כל רכיב במסך חייב לענות על אחת מ-7 השאלות (ראו README הראשי). לא Dashboard של גרפים.
- ממשק בעברית, מימין לשמאל.
- סטטוס וחומרה לא מסומנים בצבע בלבד, תמיד גם במילה ("קריטי", "גבוה").
- מונה מדדי רציפות תפקודית גלוי לאורך כל ההדגמה.

## הרצה

צריך שני טרמינלים: אחד לשרת (`backend/`) ואחד לממשק. נדרשים Python 3.9+ ו-Node.js 18+.

### 1. השרת (טרמינל ראשון, מתיקיית השורש של הריפו)

macOS / Linux:

```bash
./dev.sh
```

Windows (PowerShell):

```powershell
python -m venv .venv                                     # בפעם הראשונה בלבד
.venv\Scripts\pip install -r backend/requirements.txt     # בפעם הראשונה בלבד
.venv\Scripts\uvicorn backend.main:app --reload --port 8000
```

השרת עולה על http://localhost:8000 (תיעוד ה-API: http://localhost:8000/docs).

### 2. הממשק (טרמינל שני)

```bash
cd frontend
npm install        # בפעם הראשונה בלבד
npm run dev
```

פותחים בדפדפן: **http://localhost:5173** (מסוף הפיקוד), **http://localhost:5173/dashboard.html** (ה-Dashboard), **http://localhost:5173/simulator.html** (הסימולטור)

### 3. טעינת תרחיש ההדגמה

בראש ה-Dashboard:

| כפתור | מה הוא עושה |
|---|---|
| **הפעלת תרחיש** | מאפס ומזרים את 7 האירועים פי 20 מהר מהמציאות (כ-15 שניות). מתאים להדגמה. |
| **טעינה מיידית** | מאפס וטוען את כל האירועים בבת אחת |
| **איפוס** | מוחק את כל האירועים והמשימות |

אותו דבר בלי המסך: `curl -X POST "http://localhost:8000/scenario/start?speed=20"`

### הערות

- כל העמודים מתחברים ישירות ל-`ws://localhost:8000/live` ול-REST של אותו שרת (CORS פתוח). אין צורך בשרת נוסף.
- אם בראש המסך מופיע "אין חיבור לשרת": השרת לא רץ, או רץ על פורט אחר.
- שרת אחד לכל הצוות ברשת: מפעילים אותו עם `./dev.sh --lan` (ב-Windows: מוסיפים `--host 0.0.0.0` לפקודת ה-uvicorn), ובשאר המחשבים:
  - macOS / Linux: `VITE_API_URL=http://<IP>:8000 npm run dev`
  - Windows (PowerShell): `$env:VITE_API_URL="http://<IP>:8000"; npm run dev`
- בדיקת טיפוסים ו-build לפני Pull Request: `npm run build`

## מבנה ה-Dashboard (`dashboard.html`)

| קובץ | מסך / תפקיד |
|---|---|
| `src/hooks/useLiveState.ts` | חיבור ל-`WS /live`, קריאה מחדש של `/briefing` אחרי כל הודעה |
| `src/components/ContinuityBar.tsx` | מונה רציפות תפקודית (גלוי כל הזמן) |
| `src/components/EventList.tsx` | רשימה מדורגת לפי `priority`, עם `risk.explanation` ודגלי אימות |
| `src/components/CopMap.tsx` | מפת COP: אירועים, קישורים בין אירועים, שכבת שירותים, משאבים |
| `src/components/BriefingPanel.tsx` | תדריך ה-AI (כל משפט מקושר לאירועים), תקריות, תחזית |
| `src/components/OpsPanels.tsx` | הצעות (אישור + מה-אם), לוח משימות, משאבים, ציר זמן |
| `src/components/EventDetailModal.tsx` | כל מה שה-state אומר על אירוע אחד |

הלקוח לא מחשב ציונים, קיבוצים או תחזיות: הכול מגיע מה-state. רמת הסיכון במילים (קריטי/גבוה/בינוני/נמוך) היא רק תווית תצוגה לציון: 80+ / 60+ / 30+.

## ניטור סייבר חי (סימולציה בצד הלקוח)

מסך נוסף ב-Dashboard, בכפתור **ניטור סייבר חי** בראש המסך. מדגים איך מערכת ניטור מזהה מתקפה בזמן שהיא מתרחשת. **הכול מדומה ורץ בדפדפן בלבד:** אין סריקה או תקיפה של רשת אמיתית, וכתובות ה-IP הן מטווחי תיעוד (RFC 5737).

- 4 סוגי מתקפה: Brute Force, DDoS, Ransomware, Data Exfiltration.
- טלמטריה מדומה כל שנייה: תעבורה נכנסת/יוצאת, ניסיונות התחברות כושלים, מעבד, שינויי קבצים.
- מנוע זיהוי מבוסס חוקים (`src/cyber/detection.ts`) שקורא **רק את הטלמטריה**, לא את סוג המתקפה שנבחר. סוג המתקפה בהתראה מוסק מהראיות.
- מחזור חיים: פעילות תקינה ← פעילות חשודה ← איום זוהה ← מתקפה פעילה ← הכלה ← התאוששות. 8 השניות הראשונות תקינות, והמתקפה מתגברת בהדרגה, כך שההתראה לא קופצת מיד.
- אופציונלי: **שליחה כאירוע מדומה ל-Cloud-9** דרך `POST /events` הקיים. האירוע מסומן `[סימולציה]` בכותרת ו-`raw.simulated: true`. בלי שליחה, ההתראה נשארת רק במסך הזה. לא שונה שום endpoint.

| קובץ | תפקיד |
|---|---|
| `src/cyber/profiles.ts` | קו בסיס, פרופיל לכל סוג מתקפה, מערכת יעד, שירותים, תגובה מומלצת |
| `src/cyber/detection.ts` | חוקי הזיהוי והספים (חשד 25, זיהוי 60) |
| `src/cyber/engine.ts` | מחולל הטלמטריה, היומן ומכונת המצבים (פונקציות טהורות) |
| `src/cyber/useCyberSim.ts` | הרצה כל שנייה ב-React |
| `src/components/cyber/` | המסך והגרפים (SVG, בלי ספרייה חיצונית) |

בדיקות: `npm test` (vitest). כולל בדיקה על 25 seeds אקראיים לכל סוג מתקפה: אף התראה לא מוקדמת, וסוג המתקפה תמיד מזוהה נכון.
