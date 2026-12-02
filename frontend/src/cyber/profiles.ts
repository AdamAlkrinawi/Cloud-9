import type { AttackType, Telemetry } from './types'

/** Normal municipal network behaviour (the detector's baseline). */
export const BASELINE: Omit<Telemetry, 't' | 'time'> = {
  inboundMbps: 120,
  outboundMbps: 8,
  cpu: 24,
  failedLoginsPerMin: 2,
  accountLockouts: 0,
  fileModsPerSec: 6,
  renamedEncrypted: 0,
  uniqueSources: 45,
  newExternalDest: 0,
}

export interface AttackProfile {
  label: string
  short: string
  /** What the attack adds to the baseline at full strength. */
  delta: Partial<Omit<Telemetry, 't' | 'time'>>
  target: string
  /** Service ids from the Cloud-9 scenario that could be affected. */
  serviceIds: string[]
  serviceNote: string
  response: string[]
  containment: string[]
}

export const PROFILES: Record<AttackType, AttackProfile> = {
  brute_force: {
    label: 'Brute Force — ניחוש סיסמאות',
    short: 'Brute Force',
    delta: { failedLoginsPerMin: 160, accountLockouts: 12, cpu: 30, inboundMbps: 40, uniqueSources: 20 },
    target: 'פורטל ה-VPN והגישה מרחוק של עובדי העירייה',
    serviceIds: ['svc-traffic-center', 'svc-cameras-north'],
    serviceNote: 'מערכות שמנוהלות מרחוק דרך ה-VPN',
    response: [
      'לחסום זמנית את כתובות המקור החשודות בחומת האש',
      'לאכוף אימות דו-שלבי (MFA) לכל חשבונות הגישה מרחוק',
      'לבדוק אם אחד הניסיונות הצליח ולאפס סיסמאות לחשבונות שננעלו',
    ],
    containment: ['כתובות המקור נחסמו', 'הגישה מרחוק הוגבלה ל-MFA בלבד'],
  },
  ddos: {
    label: 'DDoS — מניעת שירות',
    short: 'DDoS',
    delta: { inboundMbps: 1400, uniqueSources: 3500, cpu: 68 },
    target: 'אתר העירייה ושער התשלומים המקוון',
    serviceIds: ['svc-public-alerts', 'svc-hotline'],
    serviceNote: 'ערוצי הקשר הדיגיטליים עם התושבים',
    response: [
      'להפעיל סינון DDoS אצל ספק האינטרנט או ה-CDN',
      'להגביל קצב בקשות (rate limiting) לאתר ולשער התשלומים',
      'לפרסם לתושבים ערוץ חלופי (מוקד טלפוני) עד לייצוב',
    ],
    containment: ['סינון DDoS הופעל אצל הספק', 'הוגבל קצב הבקשות לאתר'],
  },
  ransomware: {
    label: 'Ransomware — כופרה',
    short: 'Ransomware',
    delta: { fileModsPerSec: 420, renamedEncrypted: 180, cpu: 62, outboundMbps: 6 },
    target: 'שרתי הקבצים ושירות הטלפוניה של העירייה',
    serviceIds: ['svc-telephony', 'svc-hotline'],
    serviceNote: 'מערכות שתלויות בשרתי הקבצים ובטלפוניה',
    response: [
      'לנתק מיד את השרתים הנגועים מהרשת (בידוד)',
      'לעצור את התהליך החשוד ולשמור ראיות לפורנזיקה',
      'לוודא שהגיבויים מנותקים ותקינים לפני שחזור',
    ],
    containment: ['השרתים הנגועים בודדו מהרשת', 'התהליך החשוד נעצר'],
  },
  exfiltration: {
    label: 'Data Exfiltration — הוצאת מידע',
    short: 'Data Exfiltration',
    delta: { outboundMbps: 140, newExternalDest: 4, cpu: 18 },
    target: 'מאגר נתוני התושבים (CRM עירוני)',
    serviceIds: ['svc-hotline'],
    serviceNote: 'מידע אישי של תושבים; עלול לחייב דיווח לרשות להגנת הפרטיות',
    response: [
      'לחסום את היעדים החיצוניים החדשים ביציאה מהרשת',
      'לבטל את ההרשאות של החשבון שממנו יוצא המידע',
      'להעריך איזה מידע יצא ולהכין דיווח לפי חובת הדיווח',
    ],
    containment: ['היעדים החיצוניים נחסמו', 'החשבון החשוד הושבת'],
  },
}

export const ATTACK_TYPES = Object.keys(PROFILES) as AttackType[]

/** City hall area - used only when a simulated incident is submitted to the backend. */
export const CITY_HALL = { lat: 31.251, lng: 34.788, area: 'מרכז' }
