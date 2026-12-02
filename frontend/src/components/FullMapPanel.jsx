import { CATEGORY, LEVEL_HE, incidentLevel, rankedIncidents, worldClockText } from '../util'
import { Icon, categoryIcon } from './icons'
import LiveClock from './LiveClock'

const CLOSED = new Set(['resolved', 'false_alarm'])

// Full map mode: a compact, collapsible list of the active incidents, floating over the side of the map.
// One line each: category picture, title, severity (word + colour), risk score, id. No descriptions or
// recommendations here; "פרטים" opens the full decision card. Nothing is computed: order and scores are the state's.
export default function FullMapPanel({ state, conn, current, levels, collapsed, onCollapse, onFocus, onDetails }) {
  const byId = Object.fromEntries((state.events || []).map((e) => [e.id, e]))
  const active = rankedIncidents(state).filter((inc) => inc.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
  const shown = active.filter((inc) => levels.includes(incidentLevel(inc, byId)))
  const hidden = active.length - shown.length

  return (
    <aside className={`fmp glass${collapsed ? ' is-collapsed' : ''}`} aria-label="רשימת אירועים פעילים">
      <div className="fmp__head">
        <span className="brand__mark" aria-hidden="true" />
        <b className="fmp__brand">Cloud-9</b>
        <span className={`brand__live${conn === 'live' ? ' is-on' : ''}`} title={conn === 'live' ? 'חיבור חי לשרת' : 'מתחבר לשרת'}><i />{conn === 'live' ? 'חי' : 'מתחבר'}</span>
        <LiveClock compact />
        <span className="grow" />
        <button type="button" className="fmp__toggle" onClick={onCollapse} aria-expanded={!collapsed}
          title={collapsed ? 'הצגת רשימת האירועים' : 'הסתרת הרשימה (מפה פתוחה)'}>
          <Icon name="list" size={16} />
          <span className="num">{shown.length}</span>
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="fmp__title">
            אירועים פעילים
            {hidden > 0 && <span className="fmp__hidden">{hidden} מוסתרים בסינון</span>}
            <span className="grow" />
            <span className="fmp__world" title="שעת המידע האחרון שהתקבל">מידע אחרון <b className="num">{worldClockText(state)}</b></span>
          </div>
          <ul className="fmp__list">
            {shown.length === 0 && <li className="fmp__empty">{active.length ? 'כל האירועים מוסתרים בסינון החומרה.' : 'אין אירועים פעילים.'}</li>}
            {shown.map((inc) => {
              const lead = byId[inc.lead_event_id]
              const lvl = incidentLevel(inc, byId)
              const title = inc.label || lead?.title || inc.id
              const cat = lead?.category
              return (
                <li key={inc.id} className={`fmc fmc--${lvl}${inc.id === current ? ' is-current' : ''}`}>
                  <button type="button" className="fmc__main" onClick={() => onFocus(inc)}
                    title={lead?.location ? 'מיקוד המפה על האירוע' : 'לאירוע אין מיקום: המפה תציג את כל העיר'}>
                    <span className="fmc__icon" aria-hidden="true"><Icon name={categoryIcon(cat)} size={15} /></span>
                    <span className="fmc__text">
                      <span className="fmc__title">{title}</span>
                      <span className="fmc__meta">
                        <span className={`lvlword lvlword--${lvl}`}>{LEVEL_HE[lvl]}</span>
                        {cat && <span>{CATEGORY[cat]?.he || cat}</span>}
                        <span className="num">{inc.lead_event_id}</span>
                        {inc.event_ids.some((id) => byId[id]?.raw?.manual) && <span className="manualtag">דיווח ידני</span>}
                      </span>
                    </span>
                    <span className={`fmc__score num fmc__score--${lvl}`} aria-label={`ציון סיכון ${Math.round(inc.score)}`}>{Math.round(inc.score)}</span>
                  </button>
                  <button type="button" className="fmc__details" onClick={() => onDetails(inc)} title="פתיחת כרטיס האירוע המלא (יציאה ממסך מלא)">
                    <Icon name="info" size={15} /><span className="visually-hidden">פרטים מלאים</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="fmp__foot">Esc או <Icon name="collapse" size={12} /> ליציאה ממסך מלא</div>
        </>
      )}
    </aside>
  )
}
