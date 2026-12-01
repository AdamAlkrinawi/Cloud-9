# Cloud-9 — מרכז שליטה מאוחד לחירום

## מתחילים כאן

- **[docs/integration.md](docs/integration.md): איך כל תת-צוות מתחבר למערכת.** לקרוא לפני שכותבים קוד.
- יש שרת אחד, ב-`backend/`. לא מקימים שרת נוסף.
- סוכני AI: ההוראות ב-[AGENTS.md](AGENTS.md).
- דוגמאות אמיתיות של תשובות השרת: [docs/examples/](docs/examples/).

```bash
./dev.sh                                                      # מפעיל את השרת (macOS / Linux)
cd frontend && npm install && npm run dev                     # בטרמינל אחר: הממשק, http://localhost:5173
ollama pull gemma4                                            # פעם אחת, לא חובה: ה-AI המקומי (כ-10GB)
```

להדגמה, הכול מכתובת אחת: `./dev.sh --ui` בונה את הממשק ומגיש אותו מ-http://localhost:8000 (לוח הבקרה), http://localhost:8000/simulator.html (הסימולטור) ו-http://localhost:8000/simulations/ (מתקפות הסייבר).

ב-Windows, וההרצה הידנית: ראו [docs/integration.md](docs/integration.md). תיעוד ה-API: http://localhost:8000/docs

## ההדגמה

שני תרחישים של כמה אירועים שקורים בבת אחת:

1. **10:20, מתקפת סייבר ואירוע ביטחוני:** בממשק בוחרים את התרחיש ולוחצים **▶ תרחיש**. ה-SOC מדווח על כופרה בשירות הטלפוניה, המוקד העירוני נופל, חפץ חשוד בכיכר ו-Deepfake בשם ראש העיר. המתקפה מסומנת בפס "תחת מתקפת סייבר" ומדורגת שנייה, כי היא מפילה את המוקד ומאיימת על מערכת ההודעות. **🛰 סייבר** פותח דפי מתקפה (כופרה, DDoS) ששולחים דיווח SOC נוסף.
2. **רעידת אדמה בבאר שבע:** **🌍 סימולטור** פותח עיר תלת-ממדית. לוחצים "הפעל רעידת אדמה", העיר רועדת, ו-12 דיווחים (מוקד 106, משטרה, כבאות, מד״א, חברת החשמל, סלולר, רשתות) נשלחים לשרת בזמן אמת ומופיעים בלוח הבקרה. ה-ML מאחד אותם ל-8 תקריות ומדרג אותן, התחזית מראה מה ייפגע בשעה הקרובה, ובלחיצה על תקרית ה-AI המקומי שולף את הנהלים הרלוונטיים ממאגר הנהלים ומציע מה לעשות. המפקד מאשר, ורק אז נוצרת משימה.

התדריך בצד שמאל נכתב על ידי מודל שפה מקומי (`gemma4` ב-Ollama), בלי API ובלי רשת. כל מספר ומזהה שהוא כותב נבדק מול המצב; בלי המודל מוצג תדריך גיבוי.

## איך עובדים עם git

```bash
git clone https://github.com/AdamAlkrinawi/Cloud-9.git
cd Cloud-9

# לפני כל עבודה: לעדכן
git pull

# עבודה על הענף של תת-הצוות: team/backend, team/ml, team/ai, team/frontend, team/data
git switch team/backend   # בפעם הראשונה: git switch -c team/backend
# ...עבודה...
git add .
git commit -m "backend: first correlation rules"
git push -u origin team/backend
# ואז לפתוח Pull Request ל-main ב-GitHub. לא עושים commit ישירות ל-main.
```
