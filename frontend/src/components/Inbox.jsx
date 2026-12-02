import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import {
  LEVEL_HE, PHASE, RESOURCE_TYPE, etaText, incidentLevel, isFree, isOpenTask, minutesSince, pct, rankedIncidents, shortUnit,
} from '../util'
import { Spinner } from './icons'

const PRIO = { critical: 0, high: 1, normal: 2 }
// life first (life_rank), as the state lists suggested_tasks: the first one is the system's recommendation
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

// What is waiting for the commander, in one place: reports not forwarded yet (with what the AI suggests), radio
// messages the AI could not place, what was forwarded and is waiting for the body that got it; where every unit
// is; and what the ML expects to happen next. A line opens its incident on the card.
export default function Inbox({ state, current, clockOffset, onOpenIncident, onPick, toast }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const toClassify = state.field_reports.filter((r) => r.status === 'needs_review')
  const pendingBy = {}
  state.suggested_tasks.forEach((s) => s.event_ids.forEach((id) => { const inc = byId[id]?.incident_id; if (inc) (pendingBy[inc] ||= []).push(s) }))
  const decisions = rankedIncidents(state).filter((i) => pendingBy[i.id])
  const waiting = state.tasks.filter((t) => isOpenTask(t) && t.forward && !t.resource_id)
  const noUnit = state.tasks.filter((t) => isOpenTask(t) && !t.resource_id && !t.forward)
  const inField = state.tasks.filter((t) => isOpenTask(t) && t.field)
  const forecast = [...(state.forecast || [])].sort((a, b) => a.within_minutes - b.within_minutes)
  const count = toClassify.length + decisions.length + noUnit.length
  // docked in the operations column it is always open; only on a phone-sized screen it opens on demand
  const [opened, setOpen] = useState(false)
  const [wide, setWide] = useState(() => window.matchMedia?.('(min-width: 761px)').matches ?? true)
  useEffect(() => {
    const m = window.matchMedia?.('(min-width: 761px)')
    if (!m) return undefined
    const f = () => setWide(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  const open = wide || opened         // docked as a column it is always open; over the map it opens on demand

  return (
    <aside className={`inbox glass${open ? '' : ' is-closed'}`} aria-label="מה מחכה לך">
      <button type="button" className="inbox__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h2>מה מחכה לך</h2>
        {count > 0 && <span className="inbox__count">{count}</span>}
        {toClassify.length > 0 && <span className="inbox__flag">{toClassify.length} לסיווג</span>}
        <span className="grow" />
        <span className="inbox__toggle" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && <>
      <div className="inbox__body">
        {!count && !inField.length && !waiting.length && !forecast.length && <p className="tiny inbox__empty">אין כרגע מה שמחכה לך.</p>}

        {decisions.length > 0 && (
          <Section title="לא הועבר עדיין">
            {decisions.map((i) => <ForwardRow key={i.id} inc={i} state={state} byId={byId} pending={pendingBy[i.id]}
              current={current === i.id} onOpen={() => onOpenIncident(i.id)} toast={toast} />)}
          </Section>
        )}

        {toClassify.length > 0 && (
          <Section title="הודעות קשר לסיווג" note="ה-AI והכללים לא הסכימו, או שאין בהן עדכון מיקום">
            {toClassify.map((r) => <ClassifyRow key={r.id} report={r} state={state} toast={toast} />)}
          </Section>
        )}

        {waiting.length > 0 && (
          <Section title="הועבר, ממתין לגורם">
            {waiting.map((t) => (
              <button type="button" key={t.id} className="inrow" onClick={() => t.event_ids[0] && onPick(t.event_ids[0])}>
                <span className="phasechip">{t.forward.ack ? 'בתור' : 'נשלח'}</span>
                <span className="inrow__main">
                  <span className="inrow__title">{t.forward.agency} · {t.title}</span>
                  <span className="inrow__sub">{t.forward.ack ? 'אישר קבלה, אין יחידה פנויה' : 'עוד לא אישר קבלה'}</span>
                </span>
              </button>
            ))}
          </Section>
        )}

        {noUnit.length > 0 && (
          <Section title="משימות בלי יחידה">
            {noUnit.map((t) => <AssignRow key={t.id} task={t} state={state} toast={toast} onPick={onPick} />)}
          </Section>
        )}

        {inField.length > 0 && (
          <Section title="יחידות בדרך ובשטח">
            {inField.map((t) => {
              const unit = state.resources.find((r) => r.id === t.resource_id)
              const phase = t.field.phase
              const left = phase === 'en_route' ? t.field.eta_left_minutes : null     // from its last reported position
              return (
                <button type="button" key={t.id} className="inrow" onClick={() => t.event_ids[0] && onPick(t.event_ids[0])}>
                  <span className={`phasechip phasechip--${phase}`}>{phase === 'en_route' && left != null ? `~${left} דק׳` : PHASE[phase]?.short}</span>
                  <span className="inrow__main">
                    <span className="inrow__title">{shortUnit(unit?.name)} → {t.field.to?.name || t.title}</span>
                    <span className="inrow__sub">{PHASE[phase]?.he}</span>
                  </span>
                </button>
              )
            })}
          </Section>
        )}

        {/* what the ML expects to happen next: the cascade forecast on the dependency graph */}
        {forecast.length > 0 && (
          <Section title="מה צפוי לקרות" note="תחזית ה-ML לפי התלויות בין השירותים">
            {forecast.map((f) => (
              <button type="button" key={f.service_id} className="inrow" onClick={() => f.event_ids[0] && onPick(f.event_ids[0])}
                title={f.text}>
                <span className={`phasechip${f.already_likely || f.within_minutes <= 15 ? ' phasechip--soon' : ''}`}>
                  {f.already_likely || f.within_minutes <= 0 ? 'כבר' : `${Math.round(f.within_minutes)} דק׳`}
                </span>
                <span className="inrow__main">
                  <span className="inrow__title">{f.service_name}</span>
                  <span className="inrow__sub">{etaText(f)} · ודאות {pct(f.confidence)}{f.population ? ` · ${Math.round(f.population / 1000)} אלף תושבים` : ''}</span>
                </span>
              </button>
            ))}
          </Section>
        )}
      </div>
      </>}
    </aside>
  )
}

// An incident whose reports nobody forwarded yet: the recommended task (life first), to whom, and how long the report
// has waited; marked when the local AI, choosing by itself, would start with another task. One click forwards it.
function ForwardRow({ inc, state, byId, pending, current, onOpen, toast }) {
  const lvl = incidentLevel(inc, byId)
  const pick = [...pending].sort(lifeOrder)[0]
  const own = state.assistant?.ai_choices?.[inc.id]
  const aiDiffers = own && own.agrees === false
  const first = inc.event_ids.map((id) => byId[id]?.timestamp).filter(Boolean).sort()[0]
  const waited = minutesSince(state, first)
  const [busy, setBusy] = useState(false)
  const forward = async (e) => {
    e.stopPropagation()
    setBusy(true)
    try {
      await post('/tasks', pick.agency ? { suggestion_id: pick.id, forward: true } : { suggestion_id: pick.id, resource_id: pick.suggested_resource_id || null })
      toast(`הועבר ל${pick.agency?.name || 'ביצוע'}: ${pick.title}`, 'ok')
    } catch (err) { toast(err.message, 'warn') }
    setBusy(false)
  }
  return (
    <div className={`inrow inrow--fwd${current ? ' is-current' : ''}`}>
      <button type="button" className="inrow__open" onClick={onOpen}>
        <span className={`row__n row__n--${lvl}`}>{Math.round(inc.score)}</span>
        <span className="inrow__main">
          <span className="inrow__title">{inc.label}</span>
          <span className="inrow__sub">
            מומלץ: {pick.agency ? `ל${pick.agency.name}` : pick.title}
            {waited != null && waited > 0 ? ` · ממתין ${waited} דק׳` : ''}
          </span>
          {aiDiffers && <span className="inrow__ai" title={`ה-AI היה מתחיל ב: ${own.title}${own.reason ? ` · ${own.reason}` : ''}`}>ה-AI חולק</span>}
        </span>
      </button>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={forward} title={`${pick.title} → ${pick.agency?.name || ''}`}>
        {busy ? <Spinner /> : 'העבר'}
      </button>
    </div>
  )
}

function Section({ title, note, children }) {
  return (
    <section className="insec">
      <h3>{title}</h3>
      {note && <p className="tiny">{note}</p>}
      <div className="insec__list">{children}</div>
    </section>
  )
}

function ClassifyRow({ report, state, toast }) {
  const candidates = state.tasks.filter((t) => isOpenTask(t) && t.field && t.field.phase !== 'on_scene')
  const guess = report.classification?.task_id
  const [taskId, setTaskId] = useState(guess || candidates[0]?.id || '')
  const aiPhase = guess && guess === taskId ? report.classification?.phase : null   // the AI's guess, ready to confirm
  const [busy, setBusy] = useState(false)
  const send = async (phase) => {
    setBusy(true)
    try { await post(`/field-reports/${report.id}/classify`, { task_id: phase === 'ignore' ? null : taskId, phase }); toast('הדיווח סווג', 'ok') } catch (e) { toast(e.message, 'warn') }
    setBusy(false)
  }
  const name = (t) => `${shortUnit(state.resources.find((r) => r.id === t.resource_id)?.name)} → ${t.field.to?.name || t.title}`
  return (
    <div className="classify">
      <p className="classify__quote">"{report.text}"</p>
      <p className="tiny">{report.classification?.reason || 'לא סווג'}{guess && report.classification?.unit
        ? ` · ה-AI חושב: ${shortUnit(report.classification.unit)} ${report.classification.phase === 'en_route' ? 'בדרך' : report.classification.phase === 'arrived' ? 'הגיעה' : ''}` : ''}</p>
      {candidates.length > 0 ? (
        <>
          <label className="unitpick">
            <span>מאיזו יחידה</span>
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              {candidates.map((t) => <option key={t.id} value={t.id}>{name(t)}</option>)}
            </select>
          </label>
          <div className="classify__actions">
            <button type="button" className={`btn btn--sm${aiPhase === 'en_route' ? ' btn--go' : ''}`} disabled={busy || !taskId} onClick={() => send('en_route')}>בדרך</button>
            <button type="button" className={`btn btn--sm${aiPhase === 'arrived' ? ' btn--go' : ''}`} disabled={busy || !taskId} onClick={() => send('arrived')}>הגיעה</button>
            <button type="button" className="btn btn--sm btn--quiet" disabled={busy} onClick={() => send('ignore')}>ראיתי</button>
          </div>
        </>
      ) : <button type="button" className="btn btn--sm btn--quiet" disabled={busy} onClick={() => send('ignore')}>ראיתי</button>}
    </div>
  )
}

function AssignRow({ task, state, toast, onPick }) {
  const free = state.resources.filter(isFree)
  return (
    <div className="classify">
      <button type="button" className="linkish" onClick={() => task.event_ids[0] && onPick(task.event_ids[0])}>{task.title}</button>
      <label className="unitpick">
        <span>יחידה</span>
        <select value="" onChange={async (e) => {
          if (!e.target.value) return
          try { await patch(`/tasks/${task.id}`, { resource_id: e.target.value }); toast('היחידה נשלחה', 'ok') } catch (err) { toast(err.message, 'warn') }
        }}>
          <option value="">בחירת יחידה פנויה…</option>
          {free.map((r) => <option key={r.id} value={r.id}>{r.name} · {RESOURCE_TYPE[r.type] || r.type}</option>)}
        </select>
      </label>
    </div>
  )
}
