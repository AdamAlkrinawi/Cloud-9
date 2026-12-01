---
doc_id: "PB-09"
doc_type: "playbook"
categories: ["infrastructure", "communications", "cyber"]
keywords: ["hotline", "telephony", "public alerts", "מוקד", "טלפוניה", "שיחות", "הודעות לתושבים", "קווים חלופיים"]
demo_service_hints: ["svc-hotline", "svc-telephony", "svc-public-alerts"]
version: "2.0"
review_status: "draft_unapproved"
is_simulated: true
source: "user-provided original knowledge base; Cloud-9 integration contract and demo scenario"
approved_by: null
last_updated: "2026-12-01"
category: "infrastructure"
---

# PB-09: השבתת מוקד עירוני ומערכת הודעות

## מתי לשלוף
דיווח על ניתוק שיחות, פגיעה בטלפוניה או חשש לשיבוש מערכת הודעות לתושבים.
## בדיקות והמלצות מותנות
- להציג את מצב המוקד לפי services ואת תחזית הפגיעה במערכת ההודעות אם קיימת ב-forecast. לתאר קשר לספק הטלפוניה רק לפי הקשרים הקיימים.
- אם מוצעת העברה לקווים חלופיים, להציג את המשאב המוצע, סטטוס זמינותו, services_protected ו-residents_protected מתוך impact; התועלת היא תחזית מותנית, לא הבטחה.
- להציג חלופת המתנה ואת מחיר המשך הפגיעה אם הוא נתמך ב-state. לא לחזור על הצעה שכבר אושרה או הושלמה; להסתמך על ה-state המעודכן.
## מגבלות ואי-ודאות
אין להמציא מספרי טלפון, ערוצי הפצה, קיבולת או זמני מעבר. אם השירות כבר protected, אין לתאר את התחזית הקודמת כאילו עדיין בתוקף.

## מקור ומעמד
טיוטת ידע לפרויקט הדגמה; אינה נוהל עירוני מאושר. יש לאמת עם מומחה תוכן לפני שימוש מבצעי. הנתונים התפעוליים מגיעים אך ורק מ-state.
