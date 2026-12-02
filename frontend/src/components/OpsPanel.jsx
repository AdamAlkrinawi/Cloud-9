import { CATEGORY, LEVEL_HE, PHASE, TASK_STATUS, clock, incidentLevel, isFree, isOpenTask, rankedIncidents, taskOfUnit } from '../util'
import Inbox from './Inbox'
import { Icon, categoryIcon } from './icons'

const CLOSED = new Set(['resolved', 'false_alarm'])
// the unit states the system has: free (resources[].status), assigned (a task, not yet sent), and the field phases
const UNIT_STATES = [
  { key: 'free', he: 'פנויים', tone: 'ok' },
  { key: 'assigned', he: 'משויכים', tone: 'calm' },
  { key: 'dispatched', he: PHASE.dispatched.short, tone: 'accent' },
  { key: 'en_route', he: PHASE.en_route.short, tone: 'accent' },
  { key: 'arrived', he: 'הגיעו', tone: 'warn' },
  { key: 'on_scene', he: PHASE.on_scene.short, tone: 'ok' },
]

// The live operations column: what waits for the commander (the existing inbox: decisions, radio messages,
// units in the field), the units by state, and the live feed of active incidents. Each part scrolls on its own.
export default function OpsPanel({ state, current, clockOffset, toast, onOpenIncident, onPick, onSelectIncident, onOpenUnits }) {
  return (
    <aside className="ops" aria-label="פעילות מבצעית חיה">
      <div className="ops__inbox">
        <Inbox state={state} current={current} clockOffset={clockOffset} onPick={onPick} toast={toast} onOpenIncident={onOpenIncident} />
      </div>
      <UnitStatus state={state} onOpen={onOpenUnits} />
      <IncidentFeed state={state} current={current} onSelect={onSelectIncident} onDetails={onOpenIncident} />
    </aside>
  )
}

function UnitStatus({ state, onOpen }) {
  const counts = Object.fromEntries(UNIT_STATES.map((s) => [s.key, 0]))
  ;(state.resources || []).forEach((r) => {
    const task = taskOfUnit(state, r.id)
    const phase = task?.field?.unit_id === r.id ? task.field.phase : null
    const key = phase && counts[phase] != null ? phase : isFree(r) ? 'free' : 'assigned'
    counts[key]++
  })
  return (
    <section className="opsec opsec--units" aria-label="מצב יחידות">
      <header className="opsec__head">
        <Icon name="truck" size={15} />
        <h2>מצב יחידות</h2>
        <span className="opsec__count num">{(state.resources || []).length}</span>
        <span className="grow" />
        <button type="button" className="opsec__link" onClick={onOpen}>יחידות בשטח</button>
      </header>
      <ul className="unitgrid">
        {UNIT_STATES.map((s) => (
          <li key={s.key} className={`unitgrid__cell unitgrid__cell--${s.tone}${counts[s.key] ? '' : ' is-zero'}`}>
            <b className="num">{counts[s.key]}</b>
            <span>{s.he}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function statusOf(state, inc) {
  const ids = new Set(inc.event_ids)
  const tasks = state.tasks.filter((t) => isOpenTask(t) && t.event_ids.some((e) => ids.has(e)))
  const field = tasks.map((t) => t.field?.phase).find(Boolean)
  if (field) return { he: PHASE[field]?.short || field, tone: field === 'arrived' ? 'warn' : 'ok' }
  if (tasks.length) return { he: TASK_STATUS[tasks[0].status] || tasks[0].status, tone: 'accent' }
  if (state.suggested_tasks.some((s) => s.event_ids.some((e) => ids.has(e)))) return { he: 'ממתין לאישורך', tone: 'warn' }
  return { he: 'חדש', tone: 'calm' }
}

function IncidentFeed({ state, current, onSelect, onDetails }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const active = rankedIncidents(state).filter((i) => i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
  return (
    <section className="opsec opsec--feed" aria-label="פיד אירועים חי">
      <header className="opsec__head">
        <span className="livedot" aria-hidden="true" />
        <h2>פיד אירועים חי</h2>
        <span className="opsec__count num">{active.length}</span>
      </header>
      <ul className="feed">
        {active.length === 0 && <li className="feed__empty">אין אירועים פעילים.</li>}
        {active.map((inc) => {
          const lead = byId[inc.lead_event_id]
          const lvl = incidentLevel(inc, byId)
          const st = statusOf(state, inc)
          const cat = lead?.category
          return (
            <li key={inc.id} className={`fcard fcard--${lvl}${inc.id === current ? ' is-current' : ''}`}>
              <button type="button" className="fcard__main" onClick={() => onSelect(inc)} title="הדגשה במפה">
                <span className="fcard__icon" aria-hidden="true"><Icon name={categoryIcon(cat)} size={15} /></span>
                <span className="fcard__text">
                  <span className="fcard__title">{inc.label || lead?.title || inc.id}</span>
                  <span className="fcard__meta">
                    <span className={`lvlword lvlword--${lvl}`}>{LEVEL_HE[lvl]}</span>
                    {cat && <span>{CATEGORY[cat]?.he || cat}</span>}
                    {lead?.timestamp && <span className="num">{clock(lead.timestamp)}</span>}
                    <span className="num">{inc.lead_event_id}</span>
                    {inc.event_ids.some((id) => byId[id]?.raw?.manual) && <span className="manualtag" title="דווח ידנית על ידי המפעיל, לא מאומת">דיווח ידני</span>}
                  </span>
                  <span className={`fcard__status fcard__status--${st.tone}`}>{st.he}</span>
                </span>
                <span className={`fcard__score num fcard__score--${lvl}`} aria-label={`ציון סיכון ${Math.round(inc.score)}`}>{Math.round(inc.score)}</span>
              </button>
              <button type="button" className="fcard__open" onClick={() => onDetails(inc.id)} title="פתיחת פרטי האירוע וההחלטה">
                פרטים<Icon name="chevron" size={13} />
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
