import { useDome } from '../map/worldLink'
import { incidentLevel, rankedIncidents } from '../util'
import { Icon } from './icons'

const CLOSED = new Set(['resolved', 'false_alarm'])

// The navigation column. Most items open a view in the side dock next to the map, a second click closes it (like a
// code editor's side bar); the map item fills the screen. Collapsed: icons only, with tooltips.
export default function SideNav({ state, active, collapsed, onCollapse, onNavigate, aiCount = 0, inboxCount = 0 }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const open = rankedIncidents(state).filter((i) => i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
  const top = open[0] ? incidentLevel(open[0], byId) : null
  const critical = open.filter((i) => incidentLevel(i, byId) === 'critical').length
  const toConfirm = (state.summary?.arrivals_to_confirm || []).length
  const services = (state.services || []).filter((s) => s.status && s.status !== 'ok').length
  const cyber = state.events.filter((e) => e.category === 'cyber').length
  const flagged = state.events.filter((e) => (e.confidence?.flags || []).some((f) => f.startsWith('suspected_'))).length
  // the salvo in the 3D world: how many fell on built-up areas so far, while it runs
  const dome = useDome()
  const domeHits = dome?.mode === 'missiles' && dome.stats ? dome.stats.impacts.built : 0

  // the views of the side dock (reports, cyber, dependency graph, infrastructure, units, AI), the map, the incidents
  const items = [
    { key: 'inbox', icon: 'tasks', label: 'מה מחכה לך', hint: 'מה ממתין להחלטה שלך: דיווחים להעביר, יחידות שהגיעו, הודעות לסיווג', badge: inboxCount || null, tone: inboxCount ? 'warn' : null },
    { key: 'map', icon: 'map', label: 'מפה מלאה', hint: 'המפה במסך מלא' },
    { key: 'reports', icon: 'radio', label: 'דיווחים', hint: 'כל דיווח שנכנס, עם הציון של ה-ML', badge: state.events.length || null },
    { key: 'incidents', icon: 'alert', label: 'אירועים', hint: 'האירועים, לפי דחיפות', badge: open.length || null, tone: critical ? 'crit' : null },
    { key: 'cyber', icon: 'monitor', label: 'סייבר', hint: 'מרחב הסייבר: מה הותקף, מה זה מפיל, ניסיונות הטעיה', badge: cyber + flagged || null, tone: cyber ? 'crit' : flagged ? 'warn' : null },
    { key: 'graph', icon: 'pulse', label: 'תלויות', hint: 'גרף התלויות: מה תלוי במה, ומה ה-ML צופה שייפגע', badge: services || null },
    { key: 'infra', icon: 'bolt', label: 'תשתיות', hint: 'שירותי העיר: מצב ותחזית' },
    { key: 'units', icon: 'truck', label: 'צוותי שטח', hint: 'איפה כל יחידה ומה היא עושה', badge: toConfirm || null, tone: toConfirm ? 'warn' : null },
    { key: 'dome', icon: 'shield', label: 'פיקוד העורף', hint: 'המטח בעולם התלת-ממדי: כמה זוהו, יורטו ונפלו, הסוללות ומתקפת הסייבר', badge: domeHits || null, tone: domeHits ? 'crit' : null },
    { key: 'ai', icon: 'spark', label: 'עוזר AI', hint: 'הצעות ה-AI, סיכום התמונה ושאלות ל-AI המקומי', badge: aiCount || null, tone: aiCount ? 'warn' : null },
  ]
  const status = !state.events.length ? { key: 'idle', he: 'שגרה', sub: 'אין דיווחים' }
    : top === 'critical' ? { key: 'critical', he: 'מצב חירום', sub: `${critical} אירועים קריטיים` }
      : top === 'high' ? { key: 'high', he: 'כוננות גבוהה', sub: 'אין אירועים קריטיים' }
        : { key: 'calm', he: 'מצב רגיל', sub: open.length ? `${open.length} אירועים פתוחים` : 'אין אירועים פתוחים' }

  return (
    <nav className={`nav${collapsed ? ' is-collapsed' : ''}`} aria-label="ניווט ראשי">
      <ul className="nav__list">
        {items.map((it) => (
          <li key={it.key}>
            <button type="button" className={`nav__item${active === it.key ? ' is-active' : ''}`} onClick={() => onNavigate(it.key)} disabled={it.disabled}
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
        <span className="nav__status-text"><b>{status.he}</b></span>
      </div>
      <button type="button" className="nav__collapse" onClick={onCollapse} aria-expanded={!collapsed}
        title={collapsed ? 'הרחבת התפריט' : 'כיווץ התפריט'} aria-label={collapsed ? 'הרחבת התפריט' : 'כיווץ התפריט'}>
        <Icon name="chevron" size={16} />
        <span className="nav__label">כיווץ</span>
      </button>
    </nav>
  )
}
