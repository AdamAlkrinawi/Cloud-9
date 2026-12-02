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

// ------------------------------------------------------------------ units in the field (tasks[].field)
export const PHASE = {
  dispatched: { he: 'קיבלה את המשימה', short: 'יוצאת' },
  en_route: { he: 'בדרך', short: 'בדרך' },
  arrived: { he: 'דיווחה שהגיעה, ממתין לאישור שלך', short: 'הגיעה? לאשר' },
  on_scene: { he: 'במקום, בביצוע', short: 'בביצוע' },
}
export const PHASE_ORDER = ['dispatched', 'en_route', 'arrived', 'on_scene']
export const isOpenTask = (t) => t.status !== 'done' && t.status !== 'cancelled'
export const taskOfUnit = (state, unitId) => state.tasks.find((t) => t.resource_id === unitId && isOpenTask(t)) || null
export const shortUnit = (name) => String(name || '').split(' — ')[0]

// Before a unit is sent there is no route yet: the same rule of thumb as backend/routing.py
// (streets are ~1.35 times the straight line, 45 km/h in town, a minute to get going).
export function estimateDrive(from, to) {
  if (!from || !to) return null
  const km = (metres(from, to) / 1000) * 1.35
  return { km: Math.round(km * 10) / 10, minutes: Math.max(1, Math.round(1 + (km / 45) * 60)) }
}

// how far along its drive a unit is (0..1), on the server's clock
export function tripProgress(field, clockOffset = 0) {
  const trip = field?.trip
  if (!trip) return field?.phase === 'arrived' || field?.phase === 'on_scene' ? 1 : 0
  if (!trip.duration_ms) return 1
  return Math.min(1, Math.max(0, (Date.now() + clockOffset - trip.started_ms) / trip.duration_ms))
}

// the point at fraction p of a route ([[lat, lng], ...]), and the route from there to the end
export function alongRoute(route, p) {
  if (!route?.length) return null
  if (route.length === 1 || p <= 0) return { at: route[0], rest: route }
  const seg = []
  let total = 0
  for (let i = 1; i < route.length; i++) {
    const d = metres({ lat: route[i - 1][0], lng: route[i - 1][1] }, { lat: route[i][0], lng: route[i][1] })
    seg.push(d); total += d
  }
  let left = Math.min(1, p) * total
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i] || i === seg.length - 1) {
      const f = seg[i] ? Math.min(1, left / seg[i]) : 1
      const a = route[i], b = route[i + 1]
      const at = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
      return { at, rest: [at, ...route.slice(i + 1)] }
    }
    left -= seg[i]
  }
  return { at: route[route.length - 1], rest: [route[route.length - 1]] }
}

// minutes left on the drive, in the world's minutes
export function minutesLeft(field, clockOffset = 0) {
  const total = field?.eta_reported ?? field?.eta_minutes
  if (!total) return null
  return Math.max(0, Math.ceil(total * (1 - tripProgress(field, clockOffset))))
}

// How a radio message was classified. Not a probability: which checks agreed (ai/field.py, measured in ai/eval_field.py).
export const AGREEMENT = {
  both: 'ה-AI והכללים הסכימו',
  ai_only: 'רק ה-AI זיהה, מחכה לאישורך',
  rules_only: 'זוהה לפי שם היחידה ומילות ההודעה',
  disagree: 'ה-AI והכללים לא הסכימו',
  unsure: 'לא ברור מאיזו יחידה או מה נאמר',
  commander: 'סווג על ידך',
  commander_agreed_with_ai: 'אישרת את הזיהוי של ה-AI',
}
export const howClassified = (u) => AGREEMENT[u?.agreement]
  || (u?.by === 'commander' ? AGREEMENT.commander : u?.by === 'rules' ? AGREEMENT.rules_only : 'סווג על ידי ה-AI')
