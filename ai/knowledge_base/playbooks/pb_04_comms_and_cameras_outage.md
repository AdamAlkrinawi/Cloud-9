---
doc_id: "PB-04"
doc_type: "playbook"
categories: ["communications", "infrastructure"]
keywords: ["comms", "network", "radio", "camera", "תקשורת", "רשת", "מצלמות", "קשר"]
demo_service_hints: ["svc-comms-north", "svc-cameras-north"]
version: "2.0"
review_status: "draft_unapproved"
is_simulated: true
source: "user-provided original knowledge base; Cloud-9 integration contract and demo scenario"
approved_by: null
last_updated: "2026-12-01"
category: "communications"
---

# PB-04: פגיעה בתקשורת ומצלמות

## מתי לשלוף
דיווח על שיבושי רשת, ניתוק מצלמות או אובדן קשר.
## בדיקות והמלצות מותנות
- להבחין בין שירות תקשורת מדווח כפגוע לבין שירות שנמצא בתחזית בלבד; להציג את תלות המצלמות ברשת אם היא מופיעה ב-state.
- לשקול בדיקת רכיבי הרשת על ידי צוות השטח שהוצע ב-state. לברר אם קיים ערוץ קשר חלופי מאושר וזמין.
- אם יש חשד למקור חשמלי או סייבר, לתאר אותו כהשערה עד לאימות. להשתמש בנתוני forecast ולא להסיק מסלולי כשל חדשים.
## מגבלות ואי-ודאות
אין להניח שיש אנטנה, סוללה, גיבוי סלולרי, זמן הפעלה או משאב חלופי מסוים. אין להעביר מידע רגיש לערוץ לא מאושר.

## מקור ומעמד
טיוטת ידע לפרויקט הדגמה; אינה נוהל עירוני מאושר. יש לאמת עם מומחה תוכן לפני שימוש מבצעי. הנתונים התפעוליים מגיעים אך ורק מ-state.
