import { incidentLevel, isOpenTask, rankedIncidents } from '../util'
import { Icon } from './icons'

const CLOSED = new Set(['resolved', 'false_alarm'])

// The operational numbers above the map. Counts of what the state already holds (the same ones the pipeline
// rail shows); no new score or assessment is computed here. A card opens the matching list.
export default function StatsRow({ state, onOpen }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const active = rankedIncidents(state).filter((i) => i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
  const levels = active.map((i) => incidentLevel(i, byId))
  const critical = levels.filter((l) => l === 'critical').length
  const high = levels.filter((l) => l === 'high').length
  const pending = state.suggested_tasks.length
  const pendingCritical = state.suggested_tasks.filter((s) => s.priority === 'critical').length
  const open = state.tasks.filter(isOpenTask)
  const deployed = open.filter((t) => ['dispatched', 'en_route', 'arrived', 'on_scene'].includes(t.field?.phase)).length
  const done = state.tasks.filter((t) => t.status === 'done').length

  const cards = [
    { key: 'incidents', icon: 'pulse', n: active.length, label: 'אירועים פעילים', sub: `${state.events.length} דיווחים`, tone: 'accent' },
    { key: 'urgent', icon: 'alert', n: critical, label: 'קריטיים', sub: critical ? 'דורשים טיפול מיידי' : 'אין', tone: critical ? 'crit' : 'calm' },
    { key: 'urgent', icon: 'chart', n: high, label: 'עדיפות גבוהה', sub: high ? 'בטיפול לפי דחיפות' : 'אין', tone: high ? 'warn' : 'calm' },
    { key: 'decide', icon: 'tasks', n: pending, label: 'ממתינות לאישור', sub: pending ? (pendingCritical ? `${pendingCritical} קריטיות` : 'החלטות פתוחות') : 'הכול אושר', tone: pending ? 'warn' : 'calm' },
    { key: 'field', icon: 'truck', n: deployed, label: 'יחידות בשטח', sub: `${open.length} משימות פתוחות`, tone: 'accent' },
    { key: 'field', icon: 'check', n: done, label: 'משימות שהושלמו', sub: done ? 'הושלמו בשטח' : 'עדיין אין', tone: done ? 'ok' : 'calm' },
  ]
  return (
    <section className="stats" aria-label="נתונים מבצעיים">
      {cards.map((c) => (
        <button type="button" key={c.label} className={`stat stat--${c.tone}`} onClick={() => onOpen(c.key)} title={`${c.n} ${c.label}. לחיצה פותחת את הרשימה`}>
          <span className="stat__icon" aria-hidden="true"><Icon name={c.icon} size={18} /></span>
          <span className="stat__text">
            <b className="stat__n num">{c.n}</b>
            <span className="stat__label">{c.label}</span>
            <span className="stat__sub">{c.sub}</span>
          </span>
        </button>
      ))}
    </section>
  )
}
