# Cloud-9 — מרכז שליטה מאוחד לחירום

## מתחילים כאן

- **[docs/integration.md](docs/integration.md): איך כל תת-צוות מתחבר למערכת.** לקרוא לפני שכותבים קוד.
- יש שרת אחד, ב-`backend/`. לא מקימים שרת נוסף.
- סוכני AI: ההוראות ב-[AGENTS.md](AGENTS.md).

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```

תיעוד ה-API: http://localhost:8000/docs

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
