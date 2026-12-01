---
doc_id: POL-01
doc_type: policy
category: general
version: "2.0"
review_status: draft_unapproved
source: "AGENTS.md; docs/integration.md; ai/README.md; backend/store.py; ml/config.py"
approved_by: null
is_simulated: true
---
# כללי ניסוח, תעדוף ואי-ודאות — Cloud-9

## סמכות תפעולית
- סדר העדיפות היחיד לתדריך הוא state.priority. אין דירוג מחדש, שינוי ציונים, ספי הסלמה חדשים או היררכיה מקבילה.
- חיי אדם, רציפות שירותים חיוניים ומגבלות משאבים הם שיקולי הסבר איכותניים בלבד; לא משקולות או חוקים חדשים.
- יש להבחין בין תצפית מדווחת, מידע מאומת, תחזית ML והמלצה מותנית. קיבוץ וקורלציה אינם הוכחת סיבתיות.

## אמינות וסכסוכי מידע
- להסתמך על verified, confidence.value, confidence.flags, corroborated_by ועל תוכן הדיווחים. אין לשנות ערכים אלה או לקבוע אמת על סמך מדרג מקור עצמאי.
- verified=false או needs_verification מחייבים ניסוח מסויג בכל מקום שבו האירוע מוזכר. summary.unverified_event_ids מגדיר את רשימת unverified לפי החוזה; הוא אינו בהכרח כולל כל verified=false.
- suspected_disinformation הוא חשד בלבד. גם verified=true עשוי לאמת את עצם קבלת הדיווח, לא כל השערה בתוכו.
- אין להמציא סתירה או להכריע ללא ראיה; אם קיימת סתירה, לתאר אותה בשדה text קיים עם מזהי האירועים הנתמכים, ללא שדה API חדש.

## משימות ומשאבים
- הצעות מגיעות רק מ-state.suggested_tasks. אין ליצור suggestion_id או משימה חדשה. חלופות ב-decision_options מתייחסות להצעות בעלות impact עם services_protected לא ריק.
- משאב available או standby עשוי להיות מועמד בהתאם להצעה; assigned או in_use אינו פנוי. suggested_resource_id=null פירושו שאין משאב מתאים פנוי לפי השרת. אין להבטיח זמינות או ביצוע.
- אין להקצות משאב פעמיים, לחשב ETA, להוסיף נפגעים או תושבים מוגנים בין חלופות או לחשב תועלת בעצמנו.
- רק המפקד מאשר משימה דרך POST /tasks; ה-AI אינו מפעיל פעולות, אינו מפרסם הודעה ואינו משנה state.

## כשאין מידע
אין להמציא ערך או לייבא מספרים ממסמך RAG. יש לשמר את מבנה הפלט, לציין מגבלה בתוך טקסט מתאים, או להשאיר רשימה ריקה כאשר אין פריטים לפי state. תקלה בבניית הפלט תועבר כחריגה כדי שהשרת יחזיר fallback.
