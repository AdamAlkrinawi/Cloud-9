import { PHASE, RESOURCE_TYPE, isFree, shortUnit, taskOfUnit } from '../util'
import { Icon, RESOURCE_ICON } from './icons'

const ORDER = { arrived: 0, en_route: 1, dispatched: 2, on_scene: 3 }

// Every unit in the city: what it is doing, where it is going, and how long until it gets there. From
// state.resources and state.tasks; the minutes left come from tasks[].field, which the server works out from the
// unit's last reported position along its route. A click shows the unit on the map; "לאירוע" opens its incident.
export default function UnitsPanel({ state, onOpen, onFocus, focused }) {
  const rows = (state.resources || []).map((r) => {
    const t = taskOfUnit(state, r.id)
    const phase = t?.field?.unit_id === r.id ? t.field.phase : null
    return { r, t, phase }
  })
  const rank = (x) => ORDER[x.phase] ?? (x.t ? 4 : 5)
  rows.sort((a, b) => rank(a) - rank(b))
  const free = rows.filter((x) => !x.t && isFree(x.r)).length

  if (!rows.length) return <p className="dock__empty">אין יחידות בתרחיש הזה.</p>
  return (
    <div className="units">
      <p className="units__sum"><b className="num">{rows.length}</b> יחידות · <b className="num">{free}</b> פנויות · <b className="num">{rows.length - free}</b> במשימה</p>
      <ul className="units__list">
        {rows.map(({ r, t, phase }) => {
          const left = phase === 'en_route' ? t.field.eta_left_minutes : null
          const word = phase ? PHASE[phase]?.short : t ? 'משויכת' : isFree(r) ? 'פנויה' : 'לא זמינה'
          const tone = phase === 'arrived' ? 'warn' : phase === 'on_scene' ? 'ok' : phase ? 'accent' : t ? 'calm' : 'free'
          const base = typeof r.base === 'string' ? r.base : r.base?.name
          return (
            <li key={r.id} className="units__item">
              <button type="button" className={`urow urow--${tone}${focused === r.id ? ' is-focus' : ''}`} onClick={() => onFocus(r.id)}
                title="הצגה במפה">
                <span className="urow__icon" aria-hidden="true"><Icon name={RESOURCE_ICON[r.type] || 'truck'} size={15} /></span>
                <span className="urow__main">
                  <b>{shortUnit(r.name)}</b>
                  <span>{t ? `→ ${t.field?.to?.name || t.title}` : `${RESOURCE_TYPE[r.type] || r.type}${base ? ` · ${base}` : ''}`}</span>
                </span>
                <span className={`urow__state urow__state--${tone}`}>{left != null ? `~${left} דק׳` : word}</span>
              </button>
              {t?.event_ids[0] && (
                <button type="button" className="urow__inc linkish" onClick={() => onOpen(t.event_ids[0])}>לאירוע</button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
