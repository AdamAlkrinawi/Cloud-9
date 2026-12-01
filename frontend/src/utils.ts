// Display labels (Hebrew) and colors. Status/severity is always shown as a word, never by color alone.

export const BEER_SHEVA: [number, number] = [31.2505, 34.7925]

/** Display band for a risk score (0-100). Only a label for the screen; the score itself comes from ml/. */
export function scoreBand(score: number): 'critical' | 'high' | 'medium' | 'low' {
  if (score >= 80) return 'critical'
  if (score >= 60) return 'high'
  if (score >= 30) return 'medium'
  return 'low'
}

export const BAND_LABEL: Record<string, string> = { critical: 'קריטי', high: 'גבוה', medium: 'בינוני', low: 'נמוך' }

export const LEVEL_COLOR: Record<string, string> = {
  critical: '#ef4444', high: '#f97316', medium: '#eab308', low: '#22c55e', normal: '#22c55e',
}

export const PRIORITY_LABEL: Record<string, string> = { critical: 'קריטית', high: 'גבוהה', normal: 'רגילה' }
export const PRIORITY_BAND: Record<string, string> = { critical: 'critical', high: 'high', normal: 'low' }

export const SERVICE_STATUS: Record<string, { label: string; color: string; tone: string }> = {
  down: { label: 'מושבת', color: '#ef4444', tone: 'red' },
  degraded: { label: 'פגוע', color: '#f97316', tone: 'amber' },
  at_risk: { label: 'בסיכון', color: '#eab308', tone: 'amber' },
  ok: { label: 'תקין', color: '#22c55e', tone: 'green' },
}

export const TASK_STATUS: Record<string, string> = {
  open: 'פתוחה', assigned: 'שובצה', in_progress: 'בביצוע', done: 'הושלמה', cancelled: 'בוטלה',
}

export const EVENT_STATUS: Record<string, string> = {
  new: 'חדש', verified: 'מאומת', in_progress: 'בטיפול', resolved: 'טופל', false_alarm: 'אזעקת שווא',
}

export const RESOURCE_STATUS: Record<string, string> = {
  available: 'זמין', standby: 'בכוננות', assigned: 'משובץ', in_use: 'בשימוש',
}

export const CATEGORY_LABEL: Record<string, string> = {
  cyber: 'סייבר', infrastructure: 'תשתיות', communications: 'תקשורת', security: 'ביטחון',
  load: 'עומס', emergency: 'חירום', disinformation: 'מידע כוזב',
}

export const SOURCE_LABEL: Record<string, string> = {
  soc: 'SOC', gsoc: 'GSOC', municipal_hotline: 'מוקד עירוני', iot: 'חיישני IoT', infrastructure: 'תשתיות',
  field_team: 'צוות שטח', communications: 'תקשורת', police: 'משטרה', social_media: 'רשתות חברתיות',
}

export const RESOURCE_TYPE_LABEL: Record<string, string> = {
  field_team: 'צוות שטח', security_patrol: 'סיירת ביטחון', it_team: 'צוות IT', backup_facility: 'מתקן גיבוי',
  generator: 'גנרטור', communications: 'דוברות',
}

export const FLAG_LABEL: Record<string, string> = {
  unverified: 'לא מאומת', needs_verification: 'נדרש אימות', suspected_disinformation: 'חשד למידע מזויף',
}

export const TIMELINE_TYPE: Record<string, { label: string; cls: string }> = {
  event: { label: 'דיווח', cls: 'text-orange-300' },
  event_status: { label: 'סטטוס', cls: 'text-slate-300' },
  incident: { label: 'קישור', cls: 'text-violet-300' },
  forecast: { label: 'תחזית', cls: 'text-yellow-300' },
  forecast_cleared: { label: 'סיכון הוסר', cls: 'text-emerald-300' },
  task: { label: 'משימה', cls: 'text-sky-300' },
}

export const COMPONENT_LABEL: Record<string, string> = {
  criticality: 'קריטיות השירות', life_safety: 'סכנת חיים וביטחון', population: 'אוכלוסייה מושפעת',
  trend: 'מגמה', certainty: 'ודאות',
}
export const COMPONENT_WEIGHT: Record<string, number> = {
  criticality: 0.3, life_safety: 0.25, population: 0.2, trend: 0.15, certainty: 0.1,
}

export const label = (map: Record<string, string>, k: string | null | undefined) => (k ? map[k] ?? k : '-')

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '-'
  return new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })
}

export const fmtNum = (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString('he-IL'))

export const LEVEL_BADGE: Record<string, string> = {
  critical: 'bg-red-500/15 text-red-300 border-red-500/40',
  high: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
  medium: 'bg-yellow-500/15 text-yellow-200 border-yellow-500/40',
  low: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  normal: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
}

export const pretty = (s: string) => s.replace(/_/g, ' ')
