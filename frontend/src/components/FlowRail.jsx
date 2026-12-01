import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import { LEVEL_HE, PRIORITY, RESOURCE_TYPE, SOURCE, TASK_STATUS, clock, eventLevel, incidentLevel, rankedIncidents } from '../util'
import { Icon } from './icons'

const isOpen = (t) => t.status !== 'done' && t.status !== 'cancelled'

// The whole pipeline, live: reports in -> the ML joins them into incidents -> the urgent ones ->
// decisions waiting for the commander -> units in the field. A stage opens its list.
export default function FlowRail({ state, fresh, open, setOpen, current, onPick, toast }) {
  const [flowing, setFlowing] = useState(false)
  useEffect(() => {
    if (!fresh) return undefined
    setFlowing(false)
    const a = requestAnimationFrame(() => setFlowing(true))
    const t = setTimeout(() => setFlowing(false), 2200)
    return () => { cancelAnimationFrame(a); clearTimeout(t) }
  }, [fresh?.key])

  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const ranked = rankedIncidents(state)
  const levels = ranked.map((i) => incidentLevel(i, byId))
  const critical = levels.filter((l) => l === 'critical').length
  const high = levels.filter((l) => l === 'high').length
  const pending = state.suggested_tasks
  const pendingCritical = pending.filter((s) => s.priority === 'critical').length
  const active = state.tasks.filter(isOpen)
  const done = state.tasks.filter((t) => t.status === 'done').length
  const onWay = active.filter((t) => ['dispatched', 'en_route'].includes(t.field?.phase)).length
  const there = active.filter((t) => t.field?.phase === 'on_scene').length
  const toConfirm = (state.summary?.arrivals_to_confirm || []).length
  const last = [...state.events].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))[0]

  const stages = [
    { key: 'reports', n: state.events.length, label: 'דיווחים נכנסו', sub: last ? `${clock(last.timestamp)} · ${last.title}` : 'ממתין לדיווח ראשון' },
    { key: 'incidents', n: state.incidents.length, label: 'אירועים', sub: state.events.length ? `ה-ML איחד ${state.events.length} ל-${state.incidents.length}` : 'איחוד דיווחים כפולים' },
    { key: 'urgent', n: critical + high, label: 'דחופים', sub: `${critical} קריטיים · ${high} גבוהים`, alert: critical > 0 },
    { key: 'decide', n: pending.length, label: 'ממתינות לאישורך', sub: pending.length ? `${pendingCritical} קריטיות` : 'הכול אושר' },
    { key: 'field', n: active.length, label: 'בשטח', sub: toConfirm ? `${toConfirm} הגיעו, לאשר` : `${onWay} בדרך · ${there} בביצוע · ${done} הושלמו`, alert: toConfirm > 0 },
  ]

  return (
    <div className={`rail${flowing ? ' is-flowing' : ''}`}>
      {open && (
        <Sheet stage={stages.find((s) => s.key === open)} state={state} ranked={ranked} byId={byId} current={current}
          onClose={() => setOpen(null)} onPick={(id) => { onPick(id) }} toast={toast} />
      )}
      <nav className="rail__stages glass" aria-label="מהלך העבודה">
        {stages.map((s, i) => (
          <FragmentWithArrow key={s.key} arrow={i > 0}>
            <button type="button" className={`stage${s.alert ? ' stage--alert' : ''}${open === s.key ? ' is-open' : ''}`}
              aria-expanded={open === s.key} onClick={() => setOpen(open === s.key ? null : s.key)}>
              <span className="stage__n">{s.n}</span>
              <span className="stage__label">{s.label}</span>
              <span className="stage__sub">{s.sub}</span>
            </button>
          </FragmentWithArrow>
        ))}
      </nav>
    </div>
  )
}

function FragmentWithArrow({ arrow, children }) {
  return <>{arrow && <span className="stage__arrow" aria-hidden="true"><i /></span>}{children}</>
}

function Sheet({ stage, state, ranked, byId, current, onClose, onPick, toast }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const approve = async (s) => {
    try { const t = await post('/tasks', { suggestion_id: s.id, resource_id: s.suggested_resource_id || null }); toast(`אושר ונשלח: ${t.title}`, 'ok') } catch (e) { toast(e.message, 'warn') }
  }
  const done = async (t) => { try { await patch(`/tasks/${t.id}`, { status: 'done' }) } catch (e) { toast(e.message, 'warn') } }

  let title = stage.label, note = '', rows = null
  if (stage.key === 'reports') {
    note = 'כל מה שנכנס, לפי הזמן. כך נראה הבלגן לפני שה-ML מסדר אותו.'
    const list = [...state.events].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    rows = list.map((e) => (
      <Row key={e.id} current={current === e.incident_id} onClick={() => onPick(e.id)}
        lead={<span className="row__time">{clock(e.timestamp)}</span>}
        title={e.title} sub={`${e.id} · ${SOURCE[e.source] || e.source}${e.location?.area ? ` · ${e.location.area}` : ''} · באירוע ${e.incident_id}`}
        end={<i className={`dot dot--${eventLevel(e)}`} title={LEVEL_HE[eventLevel(e)]} />} />
    ))
  } else if (stage.key === 'incidents' || stage.key === 'urgent') {
    note = stage.key === 'incidents' ? 'דיווחים על אותו דבר אוחדו לאירוע אחד, לפי מקום, זמן, תוכן ותלות בין שירותים.' : 'לפי ציון הסיכון של ה-ML, מהגבוה לנמוך.'
    const list = stage.key === 'urgent' ? ranked.filter((i) => ['critical', 'high'].includes(incidentLevel(i, byId))) : ranked
    rows = list.map((i) => {
      const lvl = incidentLevel(i, byId)
      return (
        <Row key={i.id} current={current === i.id} onClick={() => onPick(i.lead_event_id)}
          lead={<span className={`row__n row__n--${lvl}`}>{Math.round(i.score)}</span>}
          title={i.label} sub={`${i.event_ids.length === 1 ? 'דיווח אחד' : `${i.event_ids.length} דיווחים`} · ${LEVEL_HE[lvl]} · ${byId[i.lead_event_id]?.location?.area || i.id}`} />
      )
    })
  } else if (stage.key === 'decide') {
    note = 'משימות שהמערכת הכינה. אף אחת לא מתבצעת עד שמאשרים.'
    rows = state.suggested_tasks.map((s) => (
      <Row key={s.id} current={current === byId[s.event_ids[0]]?.incident_id} onClick={() => onPick(s.event_ids[0])}
        lead={<span className={`prio prio--${s.priority}`} style={{ width: 44 }}>{PRIORITY[s.priority]}</span>}
        title={s.title} sub={s.suggested_resource_name || `אין ${RESOURCE_TYPE[s.resource_type] || 'יחידה'} פנויה`}
        end={<button type="button" className="btn btn--sm" onClick={() => approve(s)}>אישור</button>} />
    ))
  } else {
    note = 'משימות שאושרו, והיחידות שלהן.'
    rows = state.tasks.map((t) => {
      const res = state.resources.find((r) => r.id === t.resource_id)
      return (
        <Row key={t.id} onClick={() => t.event_ids[0] && onPick(t.event_ids[0])}
          lead={<span className="row__time">{t.id}</span>}
          title={t.title} sub={`${TASK_STATUS[t.status] || t.status} · ${res ? res.name : 'אין יחידה'}`}
          end={isOpen(t) ? <button type="button" className="btn btn--sm" onClick={() => done(t)}>בוצע</button> : <Icon name="check" />} />
      )
    })
  }
  return (
    <section className="sheet glass" aria-label={title}>
      <header className="sheet__head">
        <div className="grow"><h3>{title}</h3><p>{note}</p></div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      <ul className="sheet__list">{rows?.length ? rows : <li className="empty-row">אין כרגע.</li>}</ul>
    </section>
  )
}

function Row({ lead, title, sub, end, onClick, current }) {
  return (
    <li className={`row${current ? ' is-current' : ''}`}>
      {lead}
      <button type="button" className="row__main" onClick={onClick}>
        <span className="row__title">{title}</span>
        <span className="row__sub">{sub}</span>
      </button>
      {end}
    </li>
  )
}
