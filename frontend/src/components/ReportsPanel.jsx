import { useState } from 'react'
import { FLAG, LEVEL_HE, SOURCE, clock, eventLevel } from '../util'

const URGENT = ['critical', 'high']
const FILTERS = [
  { key: 'all', he: 'הכול' },
  { key: 'urgent', he: 'דחופים' },
  { key: 'check', he: 'לבדיקה' },
]

// Every report as it came in, highest ML risk score first (or newest first): when, from whom, where, the ML's risk score, what the checks flagged
// (not verified, possibly fake, instructions aimed at the AI, a flood of identical posts), and whether the link
// model put it together with other reports. A click opens its incident. Nothing here is ranked or filtered away
// unless the commander picks a filter.
const PRIO = { critical: 0, high: 1, normal: 2 }
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

export default function ReportsPanel({ state, current, onOpen, top = null }) {
  const [filter, setFilter] = useState('all')
  const [order, setOrder] = useState('score')            // by the ML's risk score (default), or by time
  const incidents = Object.fromEntries(state.incidents.map((i) => [i.id, i]))
  // per incident: the recommended body (life first) while something waits, else the body it went to
  const route = {}
  state.incidents.forEach((inc) => {
    const mine = (x) => x.event_ids.some((id) => inc.event_ids.includes(id))
    const next = state.suggested_tasks.filter(mine).sort(lifeOrder)[0]
    const sent = state.tasks.find((t) => t.forward && mine(t))
    route[inc.id] = next ? { to: next.agency?.name || null, task: next.title, waiting: true } : sent ? { to: sent.forward.agency, waiting: false } : null
  })
  const notes = state.assistant?.notes || {}
  const byTime = (a, b) => String(b.timestamp).localeCompare(String(a.timestamp))
  const all = [...state.events].sort(order === 'score' ? (a, b) => (b.risk?.score ?? 0) - (a.risk?.score ?? 0) || byTime(a, b) : byTime)
  const flagged = (e) => (e.confidence?.flags || []).length > 0
  const counts = { all: all.length, urgent: all.filter((e) => URGENT.includes(eventLevel(e))).length, check: all.filter(flagged).length }
  const list = all.filter((e) => filter === 'all' || (filter === 'urgent' ? URGENT.includes(eventLevel(e)) : flagged(e)))

  if (!all.length) return <p className="dock__empty">עוד לא נכנס דיווח. כל דיווח מהשטח יופיע כאן ברגע שהוא נכנס, עם הציון שה-ML נתן לו.</p>
  return (
    <div className="reports">
      {top}
      <div className="sortbar">
        <span>מיון</span>
        <button type="button" className={`sortbar__b${order === 'score' ? ' is-on' : ''}`} aria-pressed={order === 'score'} onClick={() => setOrder('score')}>לפי ציון</button>
        <button type="button" className={`sortbar__b${order === 'time' ? ' is-on' : ''}`} aria-pressed={order === 'time'} onClick={() => setOrder('time')}>לפי זמן</button>
      </div>
      <div className="segs" role="tablist" aria-label="סינון הדיווחים">
        {FILTERS.map((f) => (
          <button type="button" key={f.key} role="tab" aria-selected={filter === f.key} className={`seg${filter === f.key ? ' is-on' : ''}`}
            onClick={() => setFilter(f.key)}>
            {f.he} <span className="num">{counts[f.key]}</span>
          </button>
        ))}
      </div>
      <ul className="reports__list">
        {!list.length && <li className="dock__empty">אין דיווחים בסינון הזה.</li>}
        {list.map((e) => {
          const lvl = eventLevel(e)
          const inc = incidents[e.incident_id]
          const flags = (e.confidence?.flags || []).filter((f) => FLAG[f])
          const others = inc ? inc.event_ids.length - 1 : 0
          return (
            <li key={e.id}>
              <button type="button" className={`rep rep--${lvl}${current && e.incident_id === current ? ' is-current' : ''}`}
                onClick={() => onOpen(e.id)}
                title={[`${e.id}: פתיחת האירוע בכרטיס ובמפה`, e.duplicate_of?.length ? `אותו דיווח כמו ${e.duplicate_of.join(', ')}` : '',
                  others > 0 ? `מודל הקישור (ML) חיבר אותו ל-${others} דיווחים נוספים` : ''].filter(Boolean).join('\n')}>
                <span className="rep__score num" title={`ציון הסיכון של ה-ML: ${LEVEL_HE[lvl]}`}>{Math.round(e.risk?.score ?? 0)}</span>
                <span className="rep__main">
                  <span className="rep__title">{e.title}</span>
                  <span className="rep__meta">
                    <span className="num">{clock(e.timestamp)}</span> · {SOURCE[e.source] || e.source}{e.location?.area ? ` · ${e.location.area}` : ''}
                    {route[e.incident_id] && (
                      <span className={`rep__route${route[e.incident_id].waiting ? '' : ' is-sent'}`}>
                        {route[e.incident_id].waiting ? <>← {route[e.incident_id].to || 'פנימי'}</> : <>הועבר ← {route[e.incident_id].to}</>}
                      </span>
                    )}
                  </span>
                  {inc?.lead_event_id === e.id && notes[inc.id] && (
                    <span className="rep__ai" title="ההסבר של ה-AI המקומי, נבדק מול המצב"><i>AI</i>{notes[inc.id]}</span>
                  )}
                  {flags.length > 0 && (
                    <span className="rep__tags">
                      {flags.slice(0, 2).map((f) => <span key={f} className={`rtag rtag--${FLAG[f].tone}`}>{FLAG[f].he}</span>)}
                    </span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
