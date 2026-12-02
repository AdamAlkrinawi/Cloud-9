import { isFree, taskOfUnit } from '../util'
import Inbox, { waitingCount } from './Inbox'
import { Icon } from './icons'

// the unit states the system has: free (resources[].status), assigned (a task, not yet sent), and the field phases
const UNIT_STATES = [
  { key: 'free', he: 'פנויות', tone: 'ok' },
  { key: 'assigned', he: 'משויכות', tone: 'calm' },
  { key: 'dispatched', he: 'נשלחו', tone: 'accent' },
  { key: 'en_route', he: 'בדרך', tone: 'accent' },
  { key: 'arrived', he: 'הגיעו, לאשר', tone: 'warn' },
  { key: 'on_scene', he: 'בביצוע', tone: 'ok' },
]

// The operations column: what waits for the commander (the inbox) and one line with the units by state. It folds
// into a narrow strip (the map gets the room) and opens again from it; the strip keeps the count in sight.
export default function OpsPanel({ state, current, toast, onOpenIncident, onPick, onOpenUnits, collapsed, onToggle }) {
  if (collapsed) {
    const n = waitingCount(state)
    return (
      <aside className="ops ops--min" aria-label="מה מחכה לך, מכווץ">
        <button type="button" className={`ops__expand${n ? ' has-items' : ''}`} onClick={onToggle} title="פתיחת מה מחכה לך" aria-expanded="false">
          <Icon name="chevron" size={16} />
          {n > 0 && <span className="ops__expand-n num">{n}</span>}
          <span className="ops__expand-label">מה מחכה לך</span>
        </button>
      </aside>
    )
  }
  return (
    <aside className="ops" aria-label="פעילות מבצעית">
      <div className="ops__inbox">
        <Inbox state={state} current={current} onPick={onPick} toast={toast} onOpenIncident={onOpenIncident} onCollapse={onToggle} />
      </div>
      <UnitLine state={state} onOpen={onOpenUnits} />
    </aside>
  )
}

// The city's units in one line: how many, how many are free, and only the states that have someone in them.
// Counted from state.resources and state.tasks; nothing is estimated here.
export function UnitLine({ state, onOpen }) {
  const resources = state.resources || []
  const counts = Object.fromEntries(UNIT_STATES.map((s) => [s.key, 0]))
  resources.forEach((r) => {
    const task = taskOfUnit(state, r.id)
    const phase = task?.field?.unit_id === r.id ? task.field.phase : null
    counts[phase && counts[phase] != null ? phase : isFree(r) ? 'free' : 'assigned']++
  })
  const busy = UNIT_STATES.filter((s) => s.key !== 'free' && counts[s.key] > 0)
  return (
    <button type="button" className="unitline" onClick={onOpen} title="המשימות שאושרו והיחידות שלהן">
      <span className="unitline__icon" aria-hidden="true"><Icon name="truck" size={16} /></span>
      <span className="unitline__total"><b className="num">{resources.length}</b> יחידות בעיר</span>
      <span className="unitline__part unitline__part--ok"><b className="num">{counts.free}</b> פנויות</span>
      {busy.map((s) => (
        <span key={s.key} className={`unitline__part unitline__part--${s.tone}`}><b className="num">{counts[s.key]}</b> {s.he}</span>
      ))}
    </button>
  )
}
