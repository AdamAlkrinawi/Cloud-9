import { LEVEL_HE, incidentLevel, rankedIncidents } from '../util'
import { Icon } from './icons'

const CLOSED = new Set(['resolved', 'false_alarm'])

// The navigation column. Every item opens a view that already exists (the map, the pipeline lists, the
// infrastructure list built from state.services, the AI question box). Collapsed: icons only, with tooltips.
export default function SideNav({ state, active, collapsed, onCollapse, onNavigate }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const open = rankedIncidents(state).filter((i) => i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
  const top = open[0] ? incidentLevel(open[0], byId) : null
  const critical = open.filter((i) => incidentLevel(i, byId) === 'critical').length
  const pending = state.suggested_tasks.length
  const toConfirm = (state.summary?.arrivals_to_confirm || []).length
  const services = (state.services || []).filter((s) => s.status && s.status !== 'ok').length

  const items = [
    { key: 'command', icon: 'grid', label: 'מרכז שליטה', hint: 'המסך הראשי: מפה, אירועים והחלטות' },
    { key: 'map', icon: 'map', label: 'מפה חיה', hint: 'המפה במסך מלא' },
    { key: 'incidents', icon: 'alert', label: 'אירועים', hint: 'כל האירועים, לפי דחיפות', badge: open.length || null, tone: critical ? 'crit' : null },
    { key: 'tasks', icon: 'tasks', label: 'משימות', hint: 'החלטות שממתינות לאישורך', badge: pending || null, tone: pending ? 'warn' : null },
    { key: 'units', icon: 'truck', label: 'צוותי שטח', hint: 'יחידות בשטח: בדרך, הגיעו, בביצוע', badge: toConfirm || null, tone: toConfirm ? 'warn' : null },
    { key: 'infra', icon: 'bolt', label: 'תשתיות', hint: 'שירותי העיר: מצב ותחזית', badge: services || null },
    { key: 'ai', icon: 'spark', label: 'עוזר AI', hint: 'שאלה ל-AI על תמונת המצב' },
  ]
  const status = !state.events.length ? { key: 'idle', he: 'שגרה', sub: 'אין דיווחים' }
    : top === 'critical' ? { key: 'critical', he: 'חירום קריטי', sub: `${critical} אירועים קריטיים` }
      : top === 'high' ? { key: 'high', he: 'כוננות גבוהה', sub: 'אין אירועים קריטיים' }
        : { key: 'calm', he: 'מצב רגיל', sub: open.length ? `${open.length} אירועים פתוחים` : 'אין אירועים פתוחים' }

  return (
    <nav className={`nav${collapsed ? ' is-collapsed' : ''}`} aria-label="ניווט ראשי">
      <ul className="nav__list">
        {items.map((it) => (
          <li key={it.key}>
            <button type="button" className={`nav__item${active === it.key ? ' is-active' : ''}`} onClick={() => onNavigate(it.key)}
              aria-current={active === it.key ? 'page' : undefined} title={collapsed ? `${it.label}: ${it.hint}` : it.hint}
              data-tip={collapsed ? it.label : undefined}>
              <span className="nav__icon"><Icon name={it.icon} size={19} /></span>
              <span className="nav__label">{it.label}</span>
              {it.badge != null && <span className={`nav__badge${it.tone ? ` nav__badge--${it.tone}` : ''}`}>{it.badge}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="nav__grow" />
      <div className={`nav__status nav__status--${status.key}`} title={`מצב חירום: ${status.he} · ${status.sub}`} data-tip={collapsed ? status.he : undefined}>
        <span className="nav__status-dot" aria-hidden="true" />
        <span className="nav__status-text">
          <small>מצב חירום</small>
          <b>{status.he}</b>
          <span>{status.sub}{top && state.events.length ? ` · הדחוף: ${LEVEL_HE[top]}` : ''}</span>
        </span>
      </div>
      <button type="button" className="nav__collapse" onClick={onCollapse} aria-expanded={!collapsed}
        title={collapsed ? 'הרחבת התפריט' : 'כיווץ התפריט'} aria-label={collapsed ? 'הרחבת התפריט' : 'כיווץ התפריט'}>
        <Icon name="chevron" size={16} />
        <span className="nav__label">כיווץ</span>
      </button>
    </nav>
  )
}
