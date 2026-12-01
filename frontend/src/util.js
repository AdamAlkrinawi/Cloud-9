// Display helpers only. Scores, groups and forecasts come from the backend as-is (AGENTS.md rule 2).

// Severity: risk.level from the server; the same thresholds (docs/integration.md) when only a score
// is known. Colour is never the only signal: every level has its word.
export const LEVEL_HE = { critical: 'קריטי', high: 'גבוה', medium: 'בינוני', low: 'נמוך' }
export const LEVEL_RANK = { critical: 3, high: 2, medium: 1, low: 0 }
export const levelKey = (score) => (score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low')
export const eventLevel = (e) => e?.risk?.level || levelKey(e?.risk?.score || 0)
export const incidentLevel = (inc, byId) => byId?.[inc.lead_event_id]?.risk?.level || levelKey(inc.score)
export function level(score) {
  const key = levelKey(score || 0)
  return { key, he: LEVEL_HE[key], color: `var(--${key})` }
}

export const SERVICE_STATUS = {
  ok: { he: 'תקין', key: 'ok' },
  at_risk: { he: 'בסיכון', key: 'medium' },
  degraded: { he: 'פגוע חלקית', key: 'high' },
  down: { he: 'מושבת', key: 'critical' },
}

export const TASK_STATUS = { open: 'פתוחה', assigned: 'שויכה', in_progress: 'בביצוע', done: 'הושלמה', cancelled: 'בוטלה' }
export const PRIORITY = { critical: 'קריטי', high: 'גבוה', normal: 'רגיל' }

export const RESOURCE_STATUS = {
  available: { he: 'פנוי', key: 'ok' },
  standby: { he: 'בכוננות', key: 'standby' },
  assigned: { he: 'משויך למשימה', key: 'medium' },
  in_use: { he: 'בשימוש', key: 'high' },
}
export const isFree = (r) => r.status === 'available' || r.status === 'standby'

export const SOURCE = {
  soc: 'SOC', gsoc: 'GSOC', municipal_hotline: 'מוקד עירוני', iot: 'חיישני IoT', infrastructure: 'תשתיות',
  field_team: 'צוות שטח', communications: 'תקשורת', police: 'משטרה', social_media: 'רשתות חברתיות',
}

export const CATEGORY = {
  cyber: { he: 'סייבר' }, infrastructure: { he: 'תשתית' }, communications: { he: 'תקשורת' },
  security: { he: 'ביטחון' }, load: { he: 'עומס' }, emergency: { he: 'חירום' },
  disinformation: { he: 'מידע כוזב' },
}

export const FLAG = {
  unverified: { he: 'לא מאומת', tone: 'warn' },
  needs_verification: { he: 'נדרש אימות', tone: 'warn' },
  suspected_disinformation: { he: 'חשד למידע מזויף', tone: 'hot' },
  suspected_prompt_injection: { he: 'ניסיון הטעיה (הוראות למודל)', tone: 'hot' },
  suspected_flooding: { he: 'הצפת דיווחים זהים', tone: 'warn' },
}

export const RESOURCE_TYPE = {
  search_rescue: 'חילוץ', fire_team: 'כבאות', ambulance: 'מד״א', security_patrol: 'משטרה', field_team: 'צוות שטח',
  engineer: 'מהנדס', generator: 'גנרטור', it_team: 'מערכות מידע', backup_facility: 'מתקן גיבוי', communications: 'דוברות',
}

export const COMPONENT = {
  criticality: 'קריטיות השירות', life_safety: 'סכנת חיים וביטחון', population: 'אוכלוסייה מושפעת', trend: 'מגמה', certainty: 'ודאות',
}

export const TIMELINE_KIND = {
  event: 'דיווח', event_status: 'עדכון', incident: 'קישור', forecast: 'תחזית', forecast_cleared: 'ירד מהתחזית', task: 'משימה',
}

export const LINK_KIND = { duplicate: 'אותו דיווח', related: 'קשור' }

export const clock = (iso) => (iso ? iso.slice(11, 16) : '—')
export const pct = (x) => `${Math.round((x || 0) * 100)}%`
export const num = (n) => (n == null ? '—' : Number(n).toLocaleString('he-IL'))
export const minutes = (m, likely) => (likely || m <= 0 ? 'כנראה כבר נפגע' : `בתוך ~${Math.round(m)} דק׳`)
// the same, as a badge on the map and in lists
export const etaText = (f) => (f.already_likely || f.within_minutes <= 0 ? 'כנראה כבר נפגע' : `צפוי להיפגע בעוד ${Math.round(f.within_minutes)} דק׳`)
export const etaUrgent = (f) => f.already_likely || f.within_minutes <= 15

// Copies of one report (duplicate_of from the ML) are counted once. Display grouping only.
export function distinctCount(events) {
  const seen = new Set()
  let distinct = 0
  events.forEach((e) => {
    if (seen.has(e.id)) return
    distinct++
    seen.add(e.id)
    ;(e.duplicate_of || []).forEach((d) => seen.add(d))
  })
  return distinct
}

// Incidents, worst first (score from the server; ties keep the server's priority order)
export function rankedIncidents(state) {
  const order = Object.fromEntries((state.priority || []).map((id, i) => [id, i]))
  return [...state.incidents].sort((a, b) => b.score - a.score || (order[a.lead_event_id] ?? 99) - (order[b.lead_event_id] ?? 99))
}

// Distance in metres between two {lat, lng}: only to fold labels of reports at the same spot
export function metres(a, b) {
  const k = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180)
  const dx = (a.lng - b.lng) * 111320 * k, dy = (a.lat - b.lat) * 110540
  return Math.sqrt(dx * dx + dy * dy)
}
