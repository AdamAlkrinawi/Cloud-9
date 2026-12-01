// Display helpers only. Scores, groups and forecasts come from the backend as-is (AGENTS.md rule 2).

// Risk score (0-100, from backend) -> a word. Colour is never the only signal (frontend/README.md).
export function level(score) {
  if (score >= 75) return { key: 'critical', he: 'קריטי', color: 'var(--crit)' }
  if (score >= 50) return { key: 'high', he: 'גבוה', color: 'var(--high)' }
  if (score >= 25) return { key: 'medium', he: 'בינוני', color: 'var(--med)' }
  return { key: 'low', he: 'נמוך', color: 'var(--low)' }
}

export const SERVICE_STATUS = {
  ok: { he: 'תקין', color: 'var(--ok)' },
  at_risk: { he: 'בסיכון', color: 'var(--med)' },
  degraded: { he: 'פגוע חלקית', color: 'var(--high)' },
  down: { he: 'מושבת', color: 'var(--crit)' },
}

export const TASK_STATUS = { open: 'פתוחה', assigned: 'שויכה', in_progress: 'בביצוע', done: 'הושלמה', cancelled: 'בוטלה' }
export const PRIORITY = { critical: 'קריטי', high: 'גבוה', normal: 'רגיל' }

export const RESOURCE_STATUS = {
  available: { he: 'זמין', color: 'var(--ok)' },
  standby: { he: 'בכוננות', color: 'var(--accent2)' },
  assigned: { he: 'משויך', color: 'var(--med)' },
  in_use: { he: 'בשימוש', color: 'var(--high)' },
}

export const SOURCE = {
  soc: 'SOC', gsoc: 'GSOC', municipal_hotline: 'מוקד עירוני', iot: 'חיישני IoT', infrastructure: 'תשתיות',
  field_team: 'צוות שטח', communications: 'תקשורת', police: 'משטרה', social_media: 'רשתות חברתיות',
}

export const CATEGORY = {
  cyber: { he: 'סייבר', icon: '🖥' }, infrastructure: { he: 'תשתית', icon: '⚙' }, communications: { he: 'תקשורת', icon: '📡' },
  security: { he: 'ביטחון', icon: '🛡' }, load: { he: 'עומס', icon: '👥' }, emergency: { he: 'חירום', icon: '🚨' },
  disinformation: { he: 'מידע כוזב', icon: '🎭' },
}

export const FLAG = {
  unverified: { he: 'לא מאומת', cls: 'warn' },
  needs_verification: { he: 'נדרש אימות', cls: 'warn' },
  suspected_disinformation: { he: 'חשד למידע מזויף', cls: 'hot' },
  suspected_prompt_injection: { he: 'ניסיון הטעיה (הוראות למודל)', cls: 'hot' },
  suspected_flooding: { he: 'הצפת דיווחים זהים', cls: 'warn' },
}

export const RESOURCE_TYPE = {
  search_rescue: 'חילוץ', fire_team: 'כבאות', ambulance: 'מד״א', security_patrol: 'משטרה', field_team: 'צוות שטח',
  engineer: 'מהנדס', generator: 'גנרטור', it_team: 'מערכות מידע', backup_facility: 'מתקן גיבוי', communications: 'דוברות',
}

export const COMPONENT = {
  criticality: 'קריטיות השירות', life_safety: 'סכנת חיים וביטחון', population: 'אוכלוסייה מושפעת', trend: 'מגמה', certainty: 'ודאות',
}

export const TIMELINE_KIND = {
  event: { icon: '●', color: 'var(--text)' }, event_status: { icon: '◐', color: 'var(--dim)' },
  incident: { icon: '⧉', color: 'var(--violet)' }, forecast: { icon: '⏱', color: 'var(--high)' },
  forecast_cleared: { icon: '✓', color: 'var(--ok)' }, task: { icon: '⚑', color: 'var(--accent2)' },
}

export const clock = (iso) => (iso ? iso.slice(11, 16) : '—')
export const pct = (x) => `${Math.round((x || 0) * 100)}%`
export const num = (n) => (n == null ? '—' : Number(n).toLocaleString('he-IL'))
export const minutes = (m, likely) => (likely || m <= 0 ? 'כנראה כבר נפגע' : `בתוך ~${Math.round(m)} דק'`)
