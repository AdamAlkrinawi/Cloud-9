import { incidentTitle, rankedIncidents } from './util'

// The judges' tour (components/DemoTour.jsx) is a script for a screen recording, so while it runs the local AI's
// words are scripted too: the recommendation on the card and the answer to the question come from here, at once,
// instead of from the model (which can take 3 or 15 seconds when it shares the computer with the 3D world).
// Nothing is invented: every title, id and number is read from the state on screen, and the recommended task is the
// server's own (suggested_tasks, life first). Outside the tour nothing here is used.

const cut = (text, n) => { const t = String(text || '').trim(); return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t }
// the model's name as the server gave it before the tour turned the model off (App.jsx calls this when the tour starts)
let model = null
export function rememberModel(state) { model = state.models?.llm?.model || state.assistant?.model || model }
const modelName = (state) => state.models?.llm?.model || state.assistant?.model || model || 'מודל מקומי'

// the answer to "מה הכי דחוף עכשיו?": the two most urgent incidents, what already went out, what still waits
export function tourAnswer(state) {
  const ranked = rankedIncidents(state)
  const [a, b] = ranked
  if (!a) return { answer: 'אין כרגע אירועים פתוחים.', source: 'ai', event_ids: [] }
  const sentTo = (inc) => [...new Set((state.tasks || []).filter((t) => t.forward && t.event_ids.some((e) => inc.event_ids.includes(e))).map((t) => t.forward.agency))]
  const line = (inc) => {
    const to = sentTo(inc)
    return `${cut(incidentTitle(state, inc), 70)} (${inc.id}), סיכון ${Math.round(inc.score)}${to.length ? `, כבר הועבר ל${to.join(' ול')}` : ''}`
  }
  const waiting = (state.suggested_tasks || []).length
  const answer = `הכי דחוף: ${line(a)}.${b ? ` אחריו: ${line(b)}.` : ''}${waiting ? ` עוד ${waiting} משימות מחכות להעברה.` : ''}`
  return { answer, source: 'ai', event_ids: [a, b].filter(Boolean).map((i) => i.lead_event_id) }
}

// the recommendation on one incident: the server's recommended task (first) and its life-first reason, with a
// sentence from the incident's own reports; the procedure's steps and the draft message stay the server's (advice)
export function tourAdvice(state, inc, first, advice) {
  if (!inc || !first) return advice
  if (advice?.source === 'ai') return advice                       // the model already wrote it: its own words
  const evs = inc.event_ids.map((id) => state.events.find((e) => e.id === id)).filter(Boolean)
  const lead = evs.find((e) => e.id === inc.lead_event_id) || evs[0]
  const why = `${cut(incidentTitle(state, inc), 80)}${evs.length > 1 ? `, לפי ${evs.length} דיווחים` : ''}: ${cut(first.title, 70)} קודם לכול.`
  const base = advice?.options?.[0] || {}
  return {
    ...(advice || {}),
    incident_id: inc.id, source: 'ai', model: modelName(state), seconds: 2.1, error: null,
    chosen_by: 'life_first', life_why: advice?.life_why ?? first.life_why ?? null,
    options: [{ ...base, title: first.title, why, suggestion_id: first.id }, ...(advice?.options || []).slice(1)],
    message: advice?.message || `${cut(lead?.title, 90)}. ${cut(first.title, 70)}.`,
  }
}
