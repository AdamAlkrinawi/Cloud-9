# קריינות לסיור ההדגמה (ElevenLabs)

הטקסט לקריינות של סיור ההדגמה לשופטים (`frontend/src/components/DemoTour.jsx`, כ-74 שניות).
קריינות אחת, ברצף: מדביקים את כל הטקסט ומייצרים פעם אחת. הדיבור הוא כדקה, והסיור כ-74 שניות.

## English (the version in use)

One continuous voice-over, same order and timings as the table below.

```text
This is Cloud Nine: Beer Sheva's command center.

A missile salvo on the city. Iron Dome intercepts, but not everything. Within seconds the reports pour in: the city hotline, police, ambulance crews.

Then a cyber attack on the power grid's control system. The east side goes dark. The alert is already first in line.

A red incident, critical: a burning building, people trapped.

An orange incident, high risk: homes damaged.

The machine learning model groups twenty-one reports into fourteen incidents.

The local AI recommends what to do first.

The commander decides: adds Magen David Adom, and forwards with one click.

Meanwhile, the AI sums up the whole picture in a few lines.

You can just ask it: what's most urgent now? The answer comes straight from the system's data.

In the field, an ambulance heads for the burning building. It moves on the map by GPS, arrives, and the commander confirms.

Cloud Nine. From chaos to decision, in minutes.
```

## הטקסט בעברית (להדבקה כמו שהוא)

```text
זה Cloud Nine: חדר המצב של באר שבע.

מטח טילים על העיר. כיפת ברזל מיירטת, אבל לא הכול. בתוך שניות הדיווחים מתחילים לזרום: מוקד מאה ושש, משטרה, מגן דוד אדום.

ובאמצע המטח: מתקפת סייבר על מערכת הבקרה של חברת החשמל. מזרח העיר בחושך, וההתרעה כבר בראש הרשימה.

אירוע אדום, קריטי: בניין בוער, עם לכודים.

אירוע כתום, בסיכון גבוה: פגיעה ונזק לבתים.

מודל הלמידה מאחד עשרים ואחד דיווחים לארבעה עשר אירועים.

ה-AI המקומי ממליץ מה לעשות קודם.

המפקד מחליט: מוסיף את מגן דוד אדום, ומעביר בלחיצה.

בינתיים, ה-AI מסכם את תמונת המצב בכמה שורות.

ואפשר פשוט לשאול אותו: מה הכי דחוף עכשיו? התשובה מגיעה מתוך הנתונים שבמערכת.

ובשטח: האמבולנס בדרך לבניין הבוער. רואים אותו מתקדם על המפה לפי ה-GPS שלו, עד שהוא מגיע, והמפקד מְאַשֵּׁר.

Cloud Nine. מהבלגן להחלטה, בדקות.
```

- שפה: עברית. כל משפט בפסקה משלו, כדי שהקול ינשום ביניהם.
- "AI", "GPS" ו-"Cloud Nine" כתובים באותיות לטיניות בכוונה: כך הם נהגים נכון.
- המספרים כתובים במילים, ו"מגן דוד אדום" כתוב במלואו, כדי שלא ייקראו לא נכון.

## מתי כל משפט אמור להישמע

לעריכה: אם משפט מקדים או מאחר את התמונה, חותכים בשקט שבין המשפטים ומזיזים. לא חותכים בתוך מילה.
הזמן הוא מרגע שהסיור מתחיל (הלחיצה על "סיור הדגמה").

| מתחיל | מה על המסך | המשפט מתחיל ב |
|---|---|---|
| 0:00.5 | כל העיר, המערכת המלאה | זה Cloud Nine: חדר… |
| 0:05.0 | המטח, היירוטים, הפגיעות, דיווחים נכנסים | מטח טילים על העיר.… |
| 0:17.0 | התרעת הסייבר ברשימה, ואז על הכרטיס | ובאמצע המטח: מתקפת סייבר… |
| 0:25.8 | האירוע האדום: הבניין הבוער | אירוע אדום, קריטי: בניין… |
| 0:30.4 | האירוע הכתום | אירוע כתום, בסיכון גבוה:… |
| 0:35.0 | "ה-ML איחד 21 ל-14", רשימת האירועים | מודל הלמידה מאחד עשרים… |
| 0:40.3 | ההמלצה על הכרטיס | ה-AI המקומי ממליץ מה… |
| 0:44.0 | מד״א נוסף, "העברה ל-2 גורמים" | המפקד מחליט: מוסיף את… |
| 0:49.2 | עוזר ה-AI, סיכום התמונה | בינתיים, ה-AI מסכם את… |
| 0:54.3 | השאלה והתשובה | ואפשר פשוט לשאול אותו:… |
| 1:01.2 | האמבולנס נכנס למפה ומגיע לבניין | ובשטח: האמבולנס בדרך לבניין… |
| 1:10.8 | כל העיר | Cloud Nine. מהבלגן להחלטה,… |

## מה לא נאמר, בכוונה

- שום טענה שהמערכת חוזה איפה טילים ייפלו.
- שום דבר על דיפ-פייק.
- המספרים "עשרים ואחד" ו"ארבעה עשר" הם של המטח הקבוע בתרחיש (seed 19) והם מופיעים על המסך. אם משנים את המטח, מעדכנים את המשפט.
