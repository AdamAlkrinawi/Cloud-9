---
doc_id: TPL-01
doc_type: template
category: general
version: "2.0"
review_status: draft_unapproved
source: "docs/integration.md; docs/examples/briefing-fallback.json; backend/briefing.py"
---
# תבנית התדריך — Cloud-9

## מבנה מחייב
יש להשתמש ב-`briefing.schema.json` שבתיקייה זו כבדיקת מבנה מקומית לצוות AI, ובדוגמה האמיתית `docs/examples/briefing-fallback.json` כמקור החוזי. אין להוסיף שדות ל-API.

| שדה | מקור ומבנה |
|---|---|
| generated_at | state.generated_at בדיוק |
| source | ai |
| top_critical | text + event_ids; לפי שלושת הראשונים ב-priority (דילוג על ציון לא חיובי לפי fallback) |
| expected_impacts | text + service_id + within_minutes; לפי forecast. מזהי אירוע תומכים בתוך text |
| unassigned_critical_tasks | summary.unassigned_critical_tasks, מספר שלם |
| unverified | text + event_ids + suspected_deepfake; לפי summary.unverified_event_ids והדגלים |
| decision_options | decision + event_ids + suggestion_id + options; בכל option: option, upside, cost; רק הצעות עם impact ושירותים מוגנים |

אין להוסיף detected_contradictions, recommended_option, residual_risk או draft_public_message כשדות. מידע רלוונטי על סתירה או סיכון שיורי יופיע בטקסט הקיים, בכפוף לראיות.

## ניסוח חלופות
ביצוע בכפוף לאישור ולזמינות: תועלת חזויה מתוך impact ועלות תפיסת המשאב. המתנה: יתרון שמירת המשאב אם הוא פנוי, וסיכון המשך הפגיעה לפי המצב. לא להבטיח שהמשאב פנוי או שהפעולה תצליח.

## הודעה לציבור / דיווח ל-GSOC — מחוץ לחוזה הנוכחי
תבניות אלה נשמרות כרעיונות תוכן בלבד, אינן מוזנות לפלט ואינן נשלפות כברירת מחדל. אין לפרסם דבר מה-LLM.
- טרם אומת: "המידע נמצא בבדיקה של הגורמים המוסמכים; טרם התקבל אימות לטענה."
- אומת: ניסוח העובדות שאומתו בלבד והפניה להנחיות הרשמיות שאושרו.
- הופרך: אפשר לשקול תיקון רשמי של הטענה הספציפית רק לאחר אימות מוסמך והחלטת הדוברות. אין להסיק מכך שאין סכנה אחרת.
- דיווח מקצועי: תיאור אירוע, מקורותיו, פגיעה מאומתת לעומת תחזית, פעולות שבוצעו לפי state ופרטי מידע חסר. כל העברה חיצונית טעונה אישור.
