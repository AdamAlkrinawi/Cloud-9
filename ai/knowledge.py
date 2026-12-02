"""The procedures database: what to do for each kind of event, searchable (the "R" in RAG).

The playbooks in `ai/knowledge_base/playbooks/*.md` are split into passages, one per `##`
section, and stored in SQLite with a full-text index (FTS5, trigram tokenizer: a Hebrew word
is found inside its prefixed forms, "הריסות" in "מההריסות"). Search ranks passages by BM25 and
gives a bonus to playbooks written for the event's category.

    python3 -m ai.knowledge                       # rebuild the database, list the playbooks
    python3 -m ai.knowledge "בניין קרס, לכודים"     # search, as the AI does

The database file is rebuilt automatically when a playbook changes; it is not in git.
No embeddings: the local model in Ollama does not serve them, and keyword search is enough
for a few dozen passages and easy to explain.
"""
from __future__ import annotations

import json
import re
import sqlite3
import sys
import threading
from pathlib import Path
from typing import Dict, List, Optional

KB = Path(__file__).resolve().parent / "knowledge_base"
PLAYBOOKS = KB / "playbooks"
DB_FILE = KB / "procedures.sqlite"
SKIP_SECTIONS = ("מקור ומעמד",)          # provenance, not guidance
CATEGORY_BONUS = 3.0

_STOP = set("""של על את עם אחרי לפני יש אין כל גם רק לא כי אם או זה זו היא הוא הם הן מה מי אל עד בין
תוך כמו אבל עוד כבר שם פה יותר פחות מאוד אחד אחת שני שתי לכל מול דרך בלי ללא אשר כדי לפי בגלל""".split())
_PREFIXES = ("וה", "שה", "מה", "בה", "לה", "כש", "ו", "ה", "ב", "ל", "מ", "ש", "כ")
_lock = threading.Lock()


def _front_matter(text: str):
    meta: Dict[str, object] = {}
    if text.startswith("---"):
        head, _, body = text[3:].partition("\n---")
        for line in head.strip().splitlines():
            key, _, value = line.partition(":")
            value = value.strip()
            try:
                meta[key.strip()] = json.loads(value)
            except ValueError:
                meta[key.strip()] = value.strip('"')
        return meta, body.strip()
    return meta, text


def playbooks(folder: Path = PLAYBOOKS) -> List[dict]:
    """Every playbook with its metadata and its sections, in file order."""
    books = []
    for path in sorted(folder.glob("*.md")):
        meta, body = _front_matter(path.read_text(encoding="utf-8"))
        title = next((l[2:].strip() for l in body.splitlines() if l.startswith("# ")), path.stem)
        sections = []
        for match in re.finditer(r"^##\s*(.+?)\s*$(.*?)(?=^##\s|\Z)", body, re.M | re.S):
            heading, text = match.group(1).strip(), match.group(2).strip()
            if text and heading not in SKIP_SECTIONS:
                sections.append({"heading": heading, "text": text})
        books.append({"doc_id": str(meta.get("doc_id", path.stem)), "title": title, "file": path.name,
                      "categories": list(meta.get("categories") or []),
                      "keywords": list(meta.get("keywords") or []),
                      "resource_types": list(meta.get("resource_types") or []),
                      "review_status": meta.get("review_status", "draft_unapproved"),
                      "sections": sections})
    return books


def _stale() -> bool:
    if not DB_FILE.exists():
        return True
    built = DB_FILE.stat().st_mtime
    return any(p.stat().st_mtime > built for p in PLAYBOOKS.glob("*.md")) or \
        Path(__file__).stat().st_mtime > built


def build(path: Path = DB_FILE) -> int:
    """(Re)build the database from the playbooks. Returns the number of passages."""
    books = playbooks()
    tmp = path.with_suffix(".tmp")
    if tmp.exists():
        tmp.unlink()
    con = sqlite3.connect(str(tmp))
    con.executescript("""
        CREATE TABLE playbooks (doc_id TEXT PRIMARY KEY, title TEXT, file TEXT, categories TEXT,
                                keywords TEXT, resource_types TEXT, review_status TEXT);
        CREATE VIRTUAL TABLE passages USING fts5(doc_id UNINDEXED, heading, text, keywords,
                                                 tokenize='trigram');
    """)
    count = 0
    for b in books:
        con.execute("INSERT INTO playbooks VALUES (?,?,?,?,?,?,?)",
                    (b["doc_id"], b["title"], b["file"], json.dumps(b["categories"]),
                     json.dumps(b["keywords"], ensure_ascii=False), json.dumps(b["resource_types"]),
                     b["review_status"]))
        for s in b["sections"]:
            con.execute("INSERT INTO passages VALUES (?,?,?,?)",
                        (b["doc_id"], s["heading"], b["title"] + "\n" + s["text"], " ".join(b["keywords"])))
            count += 1
    con.commit()
    con.close()
    tmp.replace(path)
    return count


def connect() -> sqlite3.Connection:
    with _lock:
        if _stale():
            build()
    con = sqlite3.connect(str(DB_FILE), check_same_thread=False)
    con.row_factory = sqlite3.Row
    return con


# The AI team's playbooks speak to the model in the API's words ("לפי state", "verified").
# What the commander reads is plain Hebrew; the files themselves stay as they are.
_TERMS = {   # API word: (after a prefix letter, on its own)
    "state": ("תמונת המצב", "תמונת המצב"), "forecast": ("תחזית", "התחזית"),
    "services": ("שירותים", "השירותים"), "incidents": ("תקריות", "התקריות"),
    "impact": ("השפעה", "ההשפעה"), "confidence": ("ודאות", "הוודאות"),
    "suggested_tasks": ("משימות מוצעות", "המשימות המוצעות"), "priority": ("סדר עדיפויות", "סדר העדיפויות"),
    "services_protected": ("שירותים מוגנים", "השירותים המוגנים"),
    "residents_protected": ("תושבים מוגנים", "התושבים המוגנים"), "protected": ("מוגן", "מוגן"),
}
_WORDS = "|".join(sorted(_TERMS, key=len, reverse=True))


def plain(text: str) -> str:
    text = text or ""
    text = re.sub(r"\bverified\s*=\s*false\b", "לא מאומת", text)
    text = re.sub(r"\bverified\s*=\s*true\b", "מאומת", text)
    text = re.sub(r"\bneeds_verification\b", "נדרש אימות", text)
    text = re.sub(r"\bsuspected_disinformation\b", "חשד למידע כוזב", text)

    def path(match):           # state.priority -> priority, confidence.value -> confidence
        parts = [p for p in re.split(r"[.\[\]]+", match.group(0)) if p]
        return next((p for p in reversed(parts) if p in _TERMS), parts[0])
    text = re.sub(r"\b[a-z_]+(?:\.[a-z_]+|\[\])+", path, text)
    text = re.sub(r"(?<![\u0590-\u05FF])([בלכמשו])-(" + _WORDS + r")\b",
                  lambda m: m.group(1) + _TERMS[m.group(2)][0], text)
    text = re.sub(r"\b(" + _WORDS + r")\b", lambda m: _TERMS[m.group(1)][1], text)
    text = re.sub(r"\bverified\b", "אימות", text)
    return re.sub(r"\s{2,}", " ", text).strip()


_NEGATIONS = {"אין", "ללא", "בלי", "לא", "אינם", "אינה", "אינו"}


def _terms(text: str) -> List[str]:
    """Query words: no stop words, no digits, Hebrew prefixes stripped as an extra variant. The word after a
    negation is not searched for: "אין נפגעים" (no casualties) must not bring the mass-casualty procedure."""
    out: List[str] = []
    negated = False
    for word in re.findall(r"[\w֐-׿׳״\"]+", text or ""):
        word = word.strip("׳״\"").lower()
        if negated:
            negated = False
            continue
        if word in _NEGATIONS:
            negated = True
            continue
        if len(word) < 3 or word in _STOP or word.isdigit():
            continue
        variants = [word]
        for p in _PREFIXES:
            if word.startswith(p) and len(word) - len(p) >= 3:
                variants.append(word[len(p):])
                break
        for v in variants:
            if v not in out and v not in _STOP:
                out.append(v)
    return out[:40]


def search(query: str, categories: Optional[List[str]] = None, limit: int = 4,
           per_doc: int = 2) -> List[dict]:
    """Best passages for a free-text query (an incident's reports), most relevant first."""
    terms = _terms(query)
    if not terms:
        return []
    match = " OR ".join('"{}"'.format(t.replace('"', "")) for t in terms)
    con = connect()
    try:
        rows = con.execute(
            "SELECT passages.doc_id, heading, text, bm25(passages, 0.0, 1.0, 1.0, 0.5) AS rank, "
            "p.title, p.categories, p.resource_types, p.review_status "
            "FROM passages JOIN playbooks p ON p.doc_id = passages.doc_id "
            "WHERE passages MATCH ? ORDER BY rank LIMIT 60", (match,)).fetchall()
    finally:
        con.close()
    wanted = set(categories or [])
    scored = []
    for r in rows:
        bonus = CATEGORY_BONUS if wanted & set(json.loads(r["categories"])) else 0.0
        scored.append({"doc_id": r["doc_id"], "title": r["title"], "heading": r["heading"],
                       "text": r["text"].split("\n", 1)[-1], "score": round(-r["rank"] + bonus, 2),
                       "categories": json.loads(r["categories"]),
                       "resource_types": json.loads(r["resource_types"]),
                       "review_status": r["review_status"]})
    scored.sort(key=lambda p: -p["score"])
    out, per = [], {}
    for p in scored:
        if per.get(p["doc_id"], 0) >= per_doc:
            continue
        per[p["doc_id"]] = per.get(p["doc_id"], 0) + 1
        out.append(p)
        if len(out) >= limit:
            break
    return out


def main(argv) -> int:
    n = build()
    if not argv:
        print("{} passages in {}".format(n, DB_FILE))
        for b in playbooks():
            print("  {:6} {}  [{}]".format(b["doc_id"], b["title"], ", ".join(b["categories"])))
        return 0
    for p in search(" ".join(argv)):
        print("{:6} {:6.2f}  {} / {}\n        {}".format(
            p["doc_id"], p["score"], p["title"], p["heading"], p["text"][:160].replace("\n", " ")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
