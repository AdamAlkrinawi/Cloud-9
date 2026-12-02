import { useState } from 'react'
import { patch, post } from '../api'
import { RESOURCE_TYPE, clock, incidentLevel, incidentTitle, isFree, isOpenTask, minutesSince, rankedIncidents, shortUnit } from '../util'
import { answerArrival, arrivalsToConfirm } from './ArrivalPrompt'
import { Icon, Spinner } from './icons'

const PRIO = { critical: 0, high: 1, normal: 2 }
// life first (life_rank), as the state lists suggested_tasks: the first one is the system's recommendation
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

// how many things wait for a decision: what the inbox counts, and the collapsed column shows
export function waitingCount(state) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const incidents = new Set(state.suggested_tasks.flatMap((s) => s.event_ids.map((id) => byId[id]?.incident_id).filter(Boolean)))
  return incidents.size + arrivalsToConfirm(state).length + state.field_reports.filter((r) => r.status === 'needs_review').length
    + state.tasks.filter((t) => isOpenTask(t) && !t.resource_id && !t.forward).length
}

// What waits for the commander, and nothing else: reports not forwarded yet (with the recommended body, life first,
// and a mark where the AI would start elsewhere), units that say they arrived, radio messages the AI could not place,
// what was forwarded and waits for its body, tasks with no unit. A line opens its incident on the card. Where the
// units are is under "צוותי שטח", and what the ML expects next is on the map and in the dependency graph.
export default function Inbox({ state, current, onOpenIncident, onPick, toast, onCollapse, docked = false }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const toClassify = state.field_reports.filter((r) => r.status === 'needs_review')
  const pendingBy = {}
  state.suggested_tasks.forEach((s) => s.event_ids.forEach((id) => { const inc = byId[id]?.incident_id; if (inc) (pendingBy[inc] ||= []).push(s) }))
  const decisions = rankedIncidents(state).filter((i) => pendingBy[i.id])
  const arrivals = arrivalsToConfirm(state)
  const waiting = state.tasks.filter((t) => isOpenTask(t) && t.forward && !t.resource_id)
  const noUnit = state.tasks.filter((t) => isOpenTask(t) && !t.resource_id && !t.forward)
  const count = decisions.length + arrivals.length + toClassify.length + noUnit.length

  return (
    <aside className={`inbox${docked ? ' inbox--docked' : ' glass'}`} aria-label="מה מחכה לך">
      {!docked && <header className="inbox__head">
        <h2>מה מחכה לך</h2>
        {count > 0 && <span className="inbox__count num">{count}</span>}
        <span className="grow" />
        {onCollapse && (
          <button type="button" className="iconbtn iconbtn--sm inbox__collapse" onClick={onCollapse}
            aria-label="כיווץ העמודה" title="כיווץ העמודה: המפה מתרחבת">
            <Icon name="chevron" size={16} />
          </button>
        )}
      </header>}
      <div className="inbox__body">
        {!count && !waiting.length && (
          <p className="inbox__empty">אין כרגע החלטות שמחכות לך. דיווח עם משימה מוכנה יופיע כאן, עם הגורם המומלץ וכפתור העברה.</p>
        )}

        {decisions.length > 0 && (
          <Section title="להעביר" count={decisions.length}>
            {decisions.map((i) => <ForwardRow key={i.id} inc={i} state={state} byId={byId} pending={pendingBy[i.id]}
              current={current === i.id} onOpen={() => onOpenIncident(i.id)} toast={toast} />)}
          </Section>
        )}

        {arrivals.length > 0 && (
          <Section title="יחידות שדיווחו שהגיעו" count={arrivals.length}>
            {arrivals.map((t) => <ArrivalRow key={t.id} task={t} state={state} toast={toast} onPick={onPick} />)}
          </Section>
        )}

        {toClassify.length > 0 && (
          <Section title="הודעות קשר לסיווג" count={toClassify.length} note="ה-AI והכללים לא הסכימו, או שאין בהן עדכון מיקום">
            {toClassify.map((r) => <ClassifyRow key={r.id} report={r} state={state} toast={toast} />)}
          </Section>
        )}

        {noUnit.length > 0 && (
          <Section title="משימות בלי יחידה" count={noUnit.length}>
            {noUnit.map((t) => <AssignRow key={t.id} task={t} state={state} toast={toast} onPick={onPick} />)}
          </Section>
        )}

        {waiting.length > 0 && (
          <Section title="הועבר, ממתין לגורם" count={waiting.length}>
            {waiting.map((t) => (
              <button type="button" key={t.id} className="inrow" onClick={() => t.event_ids[0] && onPick(t.event_ids[0])}>
                <span className="phasechip">{t.forward.ack ? 'בתור' : 'נשלח'}</span>
                <span className="inrow__main">
                  <span className="inrow__title">{t.title}</span>
                  <span className="inrow__sub">{t.forward.agency} · {t.forward.ack ? 'אישר קבלה, אין יחידה פנויה' : 'עוד לא אישר קבלה'}{t.auto ? ' · נשלח אוטומטית' : ''}</span>
                </span>
              </button>
            ))}
          </Section>
        )}
      </div>
    </aside>
  )
}

// A unit said it arrived: the same answer as the pop-up, here for when the pop-up was closed.
function ArrivalRow({ task, state, toast, onPick }) {
  const [busy, setBusy] = useState(false)
  const unit = shortUnit(state.resources.find((r) => r.id === task.resource_id)?.name || task.resource_id)
  const said = [...(task.field?.updates || [])].reverse().find((u) => u.phase === 'arrived')
  const answer = async (confirmed) => { setBusy(true); await answerArrival(task, unit, confirmed, toast); setBusy(false) }
  return (
    <div className="inrow inrow--arrive">
      <button type="button" className="inrow__open" onClick={() => task.event_ids[0] && onPick(task.event_ids[0])}>
        <span className="inrow__main">
          <span className="inrow__title">{unit} → {task.field?.to?.name || task.title}</span>
          <span className="inrow__sub">{said?.time ? `${clock(said.time)} · ` : ''}דיווחה שהגיעה, ממתין לאישור שלך</span>
        </span>
      </button>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => answer(true)}><Icon name="check" size={13} /> במקום</button>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => answer(false)}>עוד לא</button>
    </div>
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
          <span className="inrow__title">{incidentTitle(state, inc)}</span>
          <span className="inrow__sub">
            <b className="inrow__to">{pick.agency ? `← ${pick.agency.name}` : pick.title}</b>
            {waited != null && waited > 0 ? ` · ממתין ${waited} דק׳` : ''}
            {aiDiffers && <span className="inrow__ai" title={`ה-AI היה מתחיל ב: ${own.title}${own.reason ? ` · ${own.reason}` : ''}`}>ה-AI חולק</span>}
          </span>
        </span>
      </button>
      <button type="button" className="btn btn--sm" disabled={busy} onClick={forward} title={`${pick.title} → ${pick.agency?.name || ''}`}>
        {busy ? <Spinner /> : 'העבר'}
      </button>
    </div>
  )
}

function Section({ title, count, note, children }) {
  return (
    <section className="insec">
      <h3>{title}{count > 1 ? <span className="insec__n num">{count}</span> : null}</h3>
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
            <button type="button" className={`btn btn--sm${aiPhase === 'en_route' ? ' btn--hint' : ''}`} disabled={busy || !taskId} onClick={() => send('en_route')}>בדרך</button>
            <button type="button" className={`btn btn--sm${aiPhase === 'arrived' ? ' btn--hint' : ''}`} disabled={busy || !taskId} onClick={() => send('arrived')}>הגיעה</button>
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
