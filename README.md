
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
](docs/decisions.md)).
