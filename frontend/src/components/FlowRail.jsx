import { useEffect, useRef, useState } from 'react'
import { patch, post } from '../api'
import { LEVEL_HE, PRIORITY, RESOURCE_TYPE, SOURCE, TASK_STATUS, clock, eventLevel, incidentLevel, incidentTitle, num, rankedIncidents, thousands } from '../util'
import { Icon } from './icons'
import './mlloop.css'

// why the ML ran again (state.inference.recent[].trigger, backend/inference.py)
const TRIGGER = { report: 'דיווח חדש', alert: 'התרעה או איום', status: 'עדכון לדיווח', batch: 'דיווחים יחד', clock: 'הזמן התקדם' }

// seconds between reports, in words
export function gapText(s) {
  if (s == null) return '—'
  if (s < 90) return `${Math.round(s)} ש׳`
  if (s < 90 * 60) return `${Math.round(s / 60)} דק׳`
  return `${Math.round((s / 3600) * 10) / 10} שע׳`
}

const isOpen = (t) => t.status !== 'done' && t.status !== 'cancelled'

// The whole pipeline, live: reports in -> the ML runs again on everything (its loop, and the pace of reports) ->
// the incidents it joined them into -> the urgent ones -> decisions waiting for the commander -> units in the field.
// A stage opens its list.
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
  const inf = state.inference || {}
  const pace = state.pace || {}

  const stages = [
    { key: 'reports', n: state.events.length, label: 'דיווחים נכנסו', short: 'דיווחים', sub: last ? `אחרון ${clock(last.timestamp)}` : 'ממתין לדיווח ראשון' },
    {
      // the inference loop: every fresh report (or alert) runs the ML again on everything it knows; the pace is the
      // live time between reports against a normal hour for a city this size (learned from real 911 calls)
      key: 'ml', n: inf.runs || 0, label: 'ריצות ML', short: 'ML', alert: !!pace.surge, beat: inf.runs || 0,
      sub: pace.surge ? `עומס ×${pace.times_normal}` : pace.mean_gap_s != null ? `דיווח כל ${gapText(pace.mean_gap_s)}` : 'ממתין לדיווח שני',
    },
    { key: 'incidents', n: state.incidents.length, label: 'אירועים', short: 'אירועים', sub: state.events.length ? `ה-ML איחד ${state.events.length} ל-${state.incidents.length}` : 'איחוד דיווחים כפולים' },
    {
      key: 'urgent', n: critical + high, label: 'דחופים', short: 'דחופים', sub: critical + high ? `${critical} קריטיים · ${high} גבוהים` : '', alert: critical > 0,
      // the two danger levels, each in its own colour, instead of one number
      body: critical + high > 0 && (
        <>
          {critical > 0 && <><span className="stage__n stage__n--critical">{critical}</span><span className="stage__label stage__label--lvl">קריטיים</span></>}
          {critical > 0 && high > 0 && <span className="stage__sep" aria-hidden="true">·</span>}
          {high > 0 && <><span className="stage__n stage__n--high">{high}</span><span className="stage__label stage__label--lvl">גבוהים</span></>}
        </>
      ),
    },
    { key: 'decide', n: pending.length, label: 'להעביר', short: 'להעביר', sub: pending.length ? (pendingCritical ? `${pendingCritical} קריטיות` : '') : 'הכול הועבר' },
    {
      key: 'field', n: active.length, label: 'בשטח', short: 'בשטח', attn: toConfirm > 0,
      sub: toConfirm ? `${toConfirm} הגיעו, לאשר` : active.length || done ? `${onWay} בדרך · ${there} בביצוע · ${done} הושלמו` : '',
    },
  ]

  // a click outside the open list closes it (the stages themselves toggle it)
  const railRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const outside = (e) => { if (!railRef.current?.contains(e.target)) setOpen(null) }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [open, setOpen])

  // nothing came in yet: one quiet line instead of five zeros
  if (!state.events.length) {
    return (
      <div className="rail" ref={railRef}>
        <p className="rail__idle"><span className="rail__idle-dot" aria-hidden="true" />ממתין לדיווח ראשון. דיווחים מהשטח יופיעו על המפה ברגע שהם נכנסים.</p>
      </div>
    )
  }

  return (
    <div className={`rail${flowing ? ' is-flowing' : ''}`} ref={railRef}>
      {open && (
        <Sheet stage={stages.find((s) => s.key === open)} state={state} ranked={ranked} byId={byId} current={current}
          onClose={() => setOpen(null)} onPick={(id) => { onPick(id) }} toast={toast} />
      )}
      <nav className="rail__stages glass" aria-label="מהלך העבודה">
        {stages.map((s, i) => (
          <FragmentWithArrow key={s.key} arrow={i > 0}>
            <button type="button" className={`stage${s.alert ? ' stage--alert' : ''}${s.attn ? ' stage--attn' : ''}${open === s.key ? ' is-open' : ''}`}
              aria-expanded={open === s.key} title={`${s.n} ${s.label}${s.sub ? `: ${s.sub}` : ''}. לחיצה פותחת את הרשימה`}
              onClick={() => setOpen(open === s.key ? null : s.key)}>
              {s.body || (
                <>
                  <span className="stage__n">{s.n}</span>
                  <span className="stage__label"><span className="stage__long">{s.label}</span><span className="stage__short">{s.short}</span></span>
                </>
              )}
              {s.sub && !s.body && <span className={`stage__sub${s.subOptional ? ' stage__sub--opt' : ''}`}>{s.sub}</span>}
              {s.beat > 0 && <i key={s.beat} className="mlbeat" aria-hidden="true" />}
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
    try {
      const t = await post('/tasks', s.agency ? { suggestion_id: s.id, forward: true } : { suggestion_id: s.id, resource_id: s.suggested_resource_id || null })
      toast(s.agency ? `הועבר ל${s.agency.name}: ${t.title}` : `אושר: ${t.title}`, 'ok')
    } catch (e) { toast(e.message, 'warn') }
  }
  const done = async (t) => { try { await patch(`/tasks/${t.id}`, { status: 'done' }) } catch (e) { toast(e.message, 'warn') } }

  let title = stage.label, note = '', rows = null
  if (stage.key === 'ml') {
    title = 'הלולאה של ה-ML: כל דיווח חדש מריץ אותו שוב'
    note = <PaceNote state={state} />
    rows = (state.inference?.recent || []).map((r) => (
      <Row key={r.n} onClick={() => r.reports?.length && onPick(r.reports[r.reports.length - 1])}
        lead={<span className={`row__time mlrun__n${r.trigger === 'alert' ? ' is-alert' : ''}`}>#{r.n}</span>}
        title={r.text}
        sub={`${TRIGGER[r.trigger] || r.trigger} · ${clock(r.at)} · ${r.ms} ms · ${r.events_total} דיווחים, ${r.incidents_total} אירועים${r.pace?.mean_gap_s != null ? ` · דיווח כל ${gapText(r.pace.mean_gap_s)}` : ''}`}
        end={r.trigger === 'alert' || r.surge_turn === 'on' ? <i className="dot dot--critical" title="התרעה או עומס חריג" /> : null} />
    ))
  } else if (stage.key === 'reports') {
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
          title={incidentTitle(state, i)} sub={`${i.event_ids.length === 1 ? 'דיווח אחד' : `${i.event_ids.length} דיווחים`} · ${LEVEL_HE[lvl]} · ${byId[i.lead_event_id]?.location?.area || i.id}`} />
      )
    })
  } else if (stage.key === 'decide') {
    note = 'מה להעביר ולמי. שום דבר לא יוצא עד שמעבירים.'
    rows = state.suggested_tasks.map((s) => (
      <Row key={s.id} current={current === byId[s.event_ids[0]]?.incident_id} onClick={() => onPick(s.event_ids[0])}
        lead={<span className={`prio prio--${s.priority} row__prio`}>{PRIORITY[s.priority]}</span>}
        title={s.title} sub={s.agency ? `אל: ${s.agency.name}` : s.suggested_resource_name || `אין ${RESOURCE_TYPE[s.resource_type] || 'יחידה'} פנויה`}
        end={<button type="button" className="btn btn--sm" onClick={() => approve(s)}
          title={s.agency ? `העברה ל${s.agency.name}` : 'אישור המשימה'}>{s.agency ? 'העבר' : 'אישור'}</button>} />
    ))
  } else {
    note = 'משימות שאושרו, והיחידות שלהן.'
    rows = state.tasks.map((t) => {
      const res = state.resources.find((r) => r.id === t.resource_id)
      return (
        <Row key={t.id} onClick={() => t.event_ids[0] && onPick(t.event_ids[0])}
          lead={<span className="row__time">{t.id}</span>}
          title={t.title} sub={`${TASK_STATUS[t.status] || t.status} · ${res ? res.name : 'אין יחידה'}`}
          end={isOpen(t) ? <button type="button" className="btn btn--sm" onClick={() => done(t)}>בוצע</button> : <span className="row__done" title="הושלמה"><Icon name="check" size={16} /></span>} />
      )
    })
  }
  return (
    <section className="sheet glass" aria-label={title}>
      <header className="sheet__head">
        <div className="grow"><h3>{title} <span className="sheet__count num">{rows?.length || 0}</span></h3><p>{note}</p></div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      <ul className="sheet__list">{rows?.length ? rows : <li className="empty-row">אין כרגע.</li>}</ul>
    </section>
  )
}

// a small probability in words: "פחות מאחד למיליון" rather than 7.8e-7
function chance(p) {
  if (p == null) return ''
  if (p < 1e-6) return 'פחות מאחד למיליון'
  if (p < 1e-3) return 'פחות מאחד לאלף'
  return `${Math.round(p * 1000) / 10}%`
}

// The pace of reports in words: now, against a normal hour for a city this size (from real 911 calls), a surge when
// that many reports in 10 minutes is more than chance, and the incidents that may still draw repeat calls.
function PaceNote({ state }) {
  const pace = state.pace || {}
  const calls = state.models?.calls
  const people = state.city?.population
  const learned = calls?.reports?.train
  if (!pace.reports) return <>כל דיווח חדש מריץ את ה-ML שוב על כל מה שידוע: מקשר, מדרג, צופה, ואומר מה השתנה.</>
  return (
    <>
      עכשיו: {pace.last_10_min} דיווחים ב-10 הדקות האחרונות{pace.mean_gap_s != null ? <>, בממוצע <b>דיווח כל {gapText(pace.mean_gap_s)}</b></> : null}.
      {pace.normal_gap_s != null && people ? <> בשעה כזו עיר של {thousands(people)} תושבים מקבלת בדרך כלל דיווח כל {gapText(pace.normal_gap_s)}{learned ? ` (נלמד מ-${num(learned)} קריאות 911 אמיתיות בסן פרנסיסקו)` : ''}.</> : null}
      {pace.surge ? <> <b className="mlsurge">עומס חריג: פי {pace.times_normal} מהרגיל</b>, כמות שקורית במקרה בסיכוי של {chance(pace.p_value)}.</> : null}
      {pace.listening_count ? <> {pace.listening_count} אירועים עדיין עשויים לקבל שיחות חוזרות (90% מהשיחות החוזרות מגיעות תוך {Math.round(pace.listen_min)} דק׳ מהראשונה).</> : null}
      {' '}כל דיווח חדש, התרעה, או שינוי בקצב מריצים את ה-ML שוב על כל מה שידוע; כל ריצה אומרת מה השתנה.
    </>
  )
}

function Row({ lead, title, sub, end, onClick, current }) {
  return (
    <li className={`row${current ? ' is-current' : ''}`} aria-current={current || undefined}>
      {lead}
      <button type="button" className="row__main" onClick={onClick}>
        <span className="row__title">{title}</span>
        <span className="row__sub">{sub}</span>
      </button>
      {end}
    </li>
  )
}
