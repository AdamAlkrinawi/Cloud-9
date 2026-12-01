
## איך עובדים עם git

```bash
git clone https://github.com/AdamAlkrinawi/Cloud-9.git
cd Cloud-9

# לפני כל עבודה: לעדכן
git pull

# עבודה על ענף קצר משלך
git checkout -b backend/correlation
# ...עבודה...
git add .
git commit -m "backend: first correlation rules"
git push -u origin backend/correlation
# ואז לפתוח Pull Request ב-GitHub
```

כללים:
- `main` תמיד עובד. לא דוחפים אליו קוד שבור.
- ענפים קצרים, מיזוג קטן ותכוף. שם ענף מתחיל בשם התיקייה (`frontend/...`, `ai/...`).
- כל אחד עובד בעיקר בתיקייה של תת-הצוות שלו, וככה יש פחות התנגשויות.
- לא מעלים מפתחות API או סיסמאות. הם נכנסים לקובץ `.env`, שלא עולה ל-git.

## הרצה

יעודכן אחרי שייבחר הסטאק (החלטה D5 ב-[`docs/decisions.md`](docs/decisions.md)).
