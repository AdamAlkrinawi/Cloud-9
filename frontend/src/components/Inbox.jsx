import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import {
  LEVEL_HE, PHASE, RESOURCE_TYPE, incidentLevel, isFree, isOpenTask, rankedIncidents, shortUnit,
} from '../util'
import { Spinner } from './icons'

// What is waiting for the commander, in one place: radio messages the AI could not place, decisions, tasks
// with no unit; and, below, where every unit that was sent is now. A line opens its incident on the card.
export default function Inbox({ state, current, clockOffset, onOpenIncident, onPick, toast }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const toClassify = state.field_reports.filter((r) => r.status === 'needs_review')
  const pendingBy = {}
  state.suggested_tasks.forEach((s) => s.event_ids.forEach((id) => { const inc = byId[id]?.incident_id; if (inc) (pendingBy[inc] ||= new Set()).add(s.id) }))
  const decisions = rankedIncidents(state).filter((i) => pendingBy[i.id])
  const noUnit = state.tasks.filter((t) => isOpenTask(t) && !t.resource_id)
  const inField = state.tasks.filter((t) => isOpenTask(t) && t.field)
  const count = toClassify.length + decisions.length + noUnit.length
  // on half a screen the map is small: the list opens on demand
  const [opened, setOpen] = useState(false)
  const [wide, setWide] = useState(() => window.matchMedia?.('(min-width: 1181px)').matches ?? true)
  useEffect(() => {
    const m = window.matchMedia?.('(min-width: 1181px)')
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
        {!count && !inField.length && <p className="tiny inbox__empty">אין כרגע החלטות שמחכות לך.</p>}

        {toClassify.length > 0 && (
          <Section title="הודעות קשר שמחכות לך" note="מה שה-AI והכללים לא הסכימו עליו, או שאינו עדכון מיקום">
            {toClassify.map((r) => <ClassifyRow key={r.id} report={r} state={state} toast={toast} />)}
          </Section>
        )}

        {decisions.length > 0 && (
          <Section title="החלטות שמחכות לך" note="משימות מוכנות, לפי דחיפות">
            {decisions.map((i) => {
              const lvl = incidentLevel(i, byId)
              return (
                <button type="button" key={i.id} className={`inrow${current === i.id ? ' is-current' : ''}`} onClick={() => onOpenIncident(i.id)}>
                  <span className={`row__n row__n--${lvl}`}>{Math.round(i.score)}</span>
                  <span className="inrow__main">
                    <span className="inrow__title">{i.label}</span>
                    <span className="inrow__sub">{LEVEL_HE[lvl]} · {pendingBy[i.id].size === 1 ? 'משימה מוכנה אחת' : `${pendingBy[i.id].size} משימות מוכנות`}</span>
                  </span>
                </button>
              )
            })}
          </Section>
        )}

        {noUnit.length > 0 && (
          <Section title="משימות בלי יחידה" note="אושרו, ואין מי שיבצע">
            {noUnit.map((t) => <AssignRow key={t.id} task={t} state={state} toast={toast} onPick={onPick} />)}
          </Section>
        )}

        {inField.length > 0 && (
          <Section title="יחידות שנשלחו">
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
      </div>
      <RadioInput toast={toast} />
      </>}
    </aside>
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

// What a unit said on the radio, typed in by the dispatcher (or by the presenter): the AI classifies it.
function RadioInput({ toast }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async (e) => {
    e.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      await post('/field-reports', { text: text.trim(), source: 'radio' })
      setText('')                                  // what the AI made of it arrives with the state (/live)
    } catch (err) { toast(err.message, 'warn') }
    setBusy(false)
  }
  return (
    <form className="radio" onSubmit={send}>
      <input value={text} onChange={(e) => setText(e.target.value)} maxLength={400} aria-label="הודעת קשר מהשטח"
        placeholder='קשר: "ניידת 21, הגענו לשכונה ב׳"' disabled={busy} />
      <button type="submit" className="btn btn--sm" disabled={busy || !text.trim()}>{busy ? <Spinner /> : 'שליחה'}</button>
    </form>
  )
}
