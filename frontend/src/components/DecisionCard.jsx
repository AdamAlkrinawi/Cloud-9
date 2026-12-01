import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import { useAdvice, useElapsed } from '../hooks'
import {
  COMPONENT, FLAG, LEVEL_HE, PRIORITY, RESOURCE_STATUS, RESOURCE_TYPE, SOURCE, TASK_STATUS,
  clock, distinctCount, etaText, incidentLevel, isFree, num, pct,
} from '../util'
import { Icon, Spinner } from './icons'

const isOpen = (t) => t.status !== 'done' && t.status !== 'cancelled'
const PRIO = { critical: 0, high: 1, normal: 2 }

// One incident, and its whole way through the system, top to bottom:
// the report(s) -> the ML score -> what the local AI says to do -> your decision -> the unit in the field.
// Each step lights up when it is done. Nothing is sent anywhere until you press "approve".
export default function DecisionCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, onStart, toast }) {
  if (!inc) return <EmptyCard state={state} onStart={onStart} />
  return <IncidentCard key={inc.id} state={state} inc={inc} rank={rank} follow={follow} onFollow={onFollow} onStep={onStep} onPick={onPick} onUnit={onUnit} toast={toast} />
}

function IncidentCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, toast }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const evs = inc.event_ids.map((id) => byId[id]).filter(Boolean).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
  const lead = byId[inc.lead_event_id] || evs[0]
  const lvl = incidentLevel(inc, byId)
  const ids = new Set(inc.event_ids)
  const suggestions = state.suggested_tasks.filter((s) => s.event_ids.some((e) => ids.has(e))).sort((a, b) => (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3))
  const tasks = state.tasks.filter((t) => t.event_ids.some((e) => ids.has(e)))
  const forecast = state.forecast.filter((f) => f.event_ids.some((e) => ids.has(e)))
  const free = state.resources.filter(isFree).map((r) => r.id).join(',')
  const adviceKey = `${inc.event_ids.join(',')}|${Math.round(inc.score)}|${suggestions.map((s) => s.id + (s.suggested_resource_id || '')).join(',')}|${tasks.map((t) => t.id + t.status).join(',')}|${free}`
  const { advice, loading, error } = useAdvice(inc.id, adviceKey)
  const rec = advice?.options?.[0]

  // what "approve" does: the task the AI pointed at, else the AI's own words as a new task, else the system's top task
  const linked = (rec?.suggestion_id && suggestions.find((s) => s.id === rec.suggestion_id))
    || (rec?.resource_type && suggestions.find((s) => s.resource_type === rec.resource_type)) || null
  const primary = linked ? { kind: 'suggestion', s: linked }
    : rec && advice.source === 'ai' && !tasks.some((t) => t.title === rec.title) ? { kind: 'free', title: rec.title }
      : suggestions[0] ? { kind: 'suggestion', s: suggestions[0] } : null
  const others = suggestions.filter((s) => s !== primary?.s)

  const [units, setUnits] = useState({})            // the unit the commander picked, per suggestion
  const unitFor = (s) => (s.id in units ? units[s.id] : s.suggested_resource_id || '')
  const fieldUnit = tasks.find((t) => isOpen(t) && t.resource_id)?.resource_id
  const shownUnit = fieldUnit || (primary?.kind === 'suggestion' ? unitFor(primary.s) : '') || null
  useEffect(() => { onUnit(shownUnit) }, [shownUnit]) // eslint-disable-line react-hooks/exhaustive-deps

  const [busy, setBusy] = useState(null)
  const approve = async (p) => {
    setBusy(p.kind === 'suggestion' ? p.s.id : 'free')
    try {
      const t = p.kind === 'suggestion'
        ? await post('/tasks', { suggestion_id: p.s.id, resource_id: unitFor(p.s) || null })
        : await post('/tasks', { title: p.title, priority: lvl === 'critical' ? 'critical' : 'high', event_ids: inc.event_ids })
      toast(`אושר ונשלח: ${t.title}`, 'ok')
    } catch (e) { toast(e.message, 'warn') }
    setBusy(null)
  }

  const s3 = advice ? 'done' : 'active'
  const s4 = tasks.length && !suggestions.length ? 'done' : advice || suggestions.length ? 'active' : 'todo'
  const s5 = !tasks.length ? 'todo' : tasks.some(isOpen) ? 'active' : 'done'
  const flags = [...new Set(evs.flatMap((e) => e.confidence?.flags || []))]
  const distinct = distinctCount(evs)
  const sources = [...new Set(evs.map((e) => SOURCE[e.source] || e.source))]

  return (
    <section className={`card glass card--${lvl}`} aria-label={`אירוע ${inc.id}`}>
      <header className="card__top">
        <div className="card__nav">
          {follow
            ? <span className="card__follow"><i /> הדחוף ביותר עכשיו</span>
            : <button type="button" className="card__back" onClick={onFollow}>חזרה לדחוף ביותר</button>}
          <span className="grow" />
          <span className="card__pos">{rank.index + 1} מתוך {rank.total}</span>
          <button type="button" className="iconbtn" onClick={() => onStep(-1)} disabled={rank.index <= 0} aria-label="האירוע הדחוף יותר"><Icon name="prev" /></button>
          <button type="button" className="iconbtn" onClick={() => onStep(1)} disabled={rank.index >= rank.total - 1} aria-label="האירוע הבא"><Icon name="next" /></button>
        </div>
        <h2 className="card__title">{inc.label}</h2>
        <div className="card__meta">
          {lead?.location?.area && <span>{lead.location.area}</span>}
          <span>{clock(lead?.timestamp)}</span>
          <span>{inc.id}</span>
        </div>
      </header>

      <div className="card__body card__enter">
        <ol className="flow">
          {/* 1. what came in */}
          <Step n={1} state="done" label="דיווח" aside={evs.length > 1 ? `${evs.length} דיווחים` : SOURCE[lead?.source] || lead?.source}>
            <p className="quote"><b>{lead?.title}</b></p>
            {lead?.description && <p className="small clamp3">{lead.description}</p>}
            {evs.length > 1 && (
              <p className="small">
                {evs.length} דיווחים{distinct < evs.length ? ` (${distinct} שונים)` : ''} מ{sources.join(', ')}, {clock(evs[0].timestamp)}–{clock(evs[evs.length - 1].timestamp)}.
                {' '}ה-ML איחד אותם לאירוע אחד: <span className="muted">{inc.explanation}</span>
              </p>
            )}
            {flags.map((f) => <span key={f} className="warnline">{FLAG[f]?.he || f}</span>)}
          </Step>

          {/* 2. how bad: the ML score */}
          <Step n={2} state="done" label="ציון סיכון (ML)">
            <div className={`score score--${lvl}`}>
              <div>
                <div className="score__n">{Math.round(inc.score)}</div>
                <div className="score__lvl">{LEVEL_HE[lvl]}</div>
              </div>
              <div className="score__parts">
                {Object.entries(lead?.risk?.components || {}).map(([k, v]) => (
                  <div className="part" key={k}>
                    <span>{COMPONENT[k] || k}</span>
                    <span className="part__bar"><i style={{ width: `${Math.max(2, Math.min(100, v))}%` }} /></span>
                    <b>{Math.round(v)}</b>
                  </div>
                ))}
              </div>
            </div>
            {lead?.risk?.real_data && (
              <p className="source911">
                סכנת החיים נלמדה מ-{num(lead.risk.real_data.similar_calls)} קריאות 911 אמיתיות מסוג "{lead.risk.real_data.call_type_he}":
                {' '}{pct(lead.risk.real_data.p_emergency)} טופלו כחירום, {pct(lead.risk.real_data.p_large)} הצריכו 5 יחידות ומעלה.
              </p>
            )}
            {forecast.slice(0, 2).map((f) => (
              <p key={f.service_id} className="impact">צפוי: <b>{f.service_name}</b>, {etaText(f)}{f.population ? `, ${num(f.population)} תושבים` : ''}</p>
            ))}
          </Step>

          {/* 3. what to do: the local AI, from the procedures */}
          <Step n={3} state={s3} label="המלצת AI" aside={advice && loading ? 'מתעדכן…' : null}>
            <Recommendation advice={advice} loading={loading} error={error} writing={state.assistant?.writing === `advice:${inc.id}`} onPick={onPick} />
          </Step>

          {/* 4. the commander decides */}
          <Step n={4} state={s4} label="ההחלטה שלך">
            <div className="decide">
              {primary?.kind === 'suggestion' && (
                <SuggestionChoice s={primary.s} state={state} unit={unitFor(primary.s)} setUnit={(v) => setUnits((u) => ({ ...u, [primary.s.id]: v }))} main />
              )}
              {primary?.kind === 'free' && <p className="small">משימה חדשה: <b style={{ color: 'var(--text)', fontWeight: 500 }}>{primary.title}</b>. יחידה משבצים אחרי האישור.</p>}
              {!primary && !tasks.length && <p className="small">אין משימה מוכנה לאירוע הזה. {advice ? '' : 'ה-AI עוד כותב.'}</p>}
              {!primary && tasks.length > 0 && <p className="approved"><Icon name="check" /> אושר. אין עוד משימות ממתינות לאירוע הזה.</p>}
              {others.length > 0 && (
                <details className="more">
                  <summary className="small">עוד {others.length === 1 ? 'משימה מוכנה אחת' : `${others.length} משימות מוכנות`} לאירוע</summary>
                  {others.map((s) => (
                    <div key={s.id} className="more__item">
                      <span className={`prio prio--${s.priority}`}>{PRIORITY[s.priority]}</span>
                      <span>{s.title}<br /><span className="tiny">{s.suggested_resource_name || `אין ${RESOURCE_TYPE[s.resource_type] || 'יחידה'} פנויה`}</span></span>
                      <button type="button" className="btn btn--sm" disabled={!!busy} onClick={() => approve({ kind: 'suggestion', s })}>אישור</button>
                    </div>
                  ))}
                </details>
              )}
              <p className="tiny">המערכת רק ממליצה. שום יחידה לא זזה בלי האישור שלך.</p>
            </div>
          </Step>

          {/* 5. in the field */}
          <Step n={5} state={s5} label="ביצוע בשטח">
            {!tasks.length && <p className="small muted">מתחיל אחרי האישור.</p>}
            {tasks.map((t) => <TaskLine key={t.id} t={t} state={state} toast={toast} />)}
          </Step>
        </ol>
      </div>

      {/* the decision, always in reach */}
      {primary && (
        <footer className="card__act">
          <span className="card__act-what">
            {primary.kind === 'suggestion'
              ? <>{primary.s.title}{unitFor(primary.s) ? ` · ${state.resources.find((r) => r.id === unitFor(primary.s))?.name || ''}` : ' · בלי יחידה'}</>
              : primary.title}
          </span>
          <button type="button" className="btn btn--go btn--big" disabled={!!busy} onClick={() => approve(primary)}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {primary.kind === 'suggestion' ? 'אישור ושליחה' : 'אישור ההמלצה כמשימה'}
          </button>
        </footer>
      )}
    </section>
  )
}

function Step({ n, state, label, aside, children }) {
  return (
    <li className={`step step--${state}`}>
      <span className="step__node" aria-hidden="true">{state === 'done' ? <Icon name="check" size={13} /> : state === 'todo' ? n : null}</span>
      <div className="step__head">
        <span className="step__label">{label}</span>
        {aside && <span className="step__aside">{aside}</span>}
      </div>
      <div className="step__body">{children}</div>
    </li>
  )
}

function Recommendation({ advice, loading, error, writing, onPick }) {
  const elapsed = useElapsed(loading && !advice)
  const [open, setOpen] = useState(false)
  if (!advice) {
    if (error) return <p className="small">ה-AI לא ענה ({error}). אפשר לאשר את המשימה המוכנה.</p>
    return (
      <div className="thinking" role="status">
        <div className="thinking__head"><Spinner /> {writing ? 'ה-AI המקומי כותב המלצה' : 'ה-AI קורא את הנהלים'} · {elapsed} ש׳</div>
        <div className="skel skel--big" />
        <div className="skel" style={{ width: '70%' }} />
      </div>
    )
  }
  const rec = advice.options?.[0]
  const book = (advice.procedures || []).find((b) => b.doc_id === rec?.procedure)
  const unitWord = (t) => RESOURCE_TYPE[t] || advice.resource_words?.[t] || t
  return (
    <div className="rec">
      {(advice.conflicts || []).map((c, i) => (
        <div key={i} className="callout" role="alert">
          <b>אין יחידת {unitWord(c.kind_of_unit)} פנויה לאירוע הזה.</b>{' '}
          {c.same_kind_suggested_for?.length
            ? c.same_kind_suggested_for.map((h, j) => (
              <span key={j}>{h.unit} מוצעת ל"{h.task}" ({h.for_reports.map((id, k) => <span key={id}>{k ? ', ' : ''}<button type="button" className="card__back" onClick={() => onPick(id)}>{id}</button></span>)}). </span>
            ))
            : 'אין בעיר יחידה מהסוג הזה. '}
          ההחלטה בין האתרים היא שלך.
        </div>
      ))}
      {rec && <p className="rec__do">{rec.title}</p>}
      {rec?.why && <p className="rec__why">{rec.why}</p>}
      {rec?.steps?.length > 0 && <ol className="rec__steps">{rec.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      {advice.alternative && <p className="rec__alt"><b>חלופה:</b> {advice.alternative}</p>}
      {advice.caution && <p className="caution">זהירות: {advice.caution}</p>}
      <div className="rec__foot">
        {rec?.procedure && <button type="button" className="rec__proc" aria-expanded={open} onClick={() => setOpen(!open)}>נוהל {rec.procedure}</button>}
        <span>{advice.source === 'ai' ? `מודל מקומי ${advice.model || ''}${advice.seconds != null ? ` · ${advice.seconds} ש׳` : ''}` : 'בלי מודל שפה: המשימה המוכנה והנוהל'}</span>
      </div>
      {open && book && (
        <div className="proc">
          <b>{book.title}</b>
          <ol>{book.steps.slice(0, 8).map((s, i) => <li key={i}>{s}</li>)}</ol>
          <span className="tiny">טיוטת נוהל מתוך מאגר הנהלים, לא נוהל מאושר.</span>
        </div>
      )}
    </div>
  )
}

function SuggestionChoice({ s, state, unit, setUnit }) {
  const pool = state.resources.filter((r) => r.type === s.resource_type)
  return (
    <>
      <p className="small"><span className={`prio prio--${s.priority}`}>{PRIORITY[s.priority]}</span> · המשימה: <b style={{ color: 'var(--text)', fontWeight: 500 }}>{s.title}</b></p>
      {s.impact && <p className="impact">מונע כ-{s.impact.harm_avoided_pct}% מהפגיעה הצפויה בשעה הקרובה, {num(s.impact.residents_protected)} תושבים.</p>}
      {pool.length > 0 && (
        <label className="unitpick">
          <span>יחידה</span>
          <select value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="">בלי יחידה (לשבץ אחר כך)</option>
            {pool.map((r) => <option key={r.id} value={r.id}>{r.name} · {RESOURCE_STATUS[r.status]?.he || r.status}</option>)}
          </select>
        </label>
      )}
      {!s.suggested_resource_id && <p className="warnline">אין {RESOURCE_TYPE[s.resource_type] || 'יחידה'} פנויה: אפשר לקחת יחידה שמוצעת למשימה אחרת.</p>}
    </>
  )
}

function TaskLine({ t, state, toast }) {
  const res = state.resources.find((r) => r.id === t.resource_id)
  const upd = async (body) => { try { await patch(`/tasks/${t.id}`, body) } catch (e) { toast(e.message, 'warn') } }
  return (
    <div className="task">
      <div className="task__head">
        <b>{t.title}</b>
        <span className={`task__status${t.status === 'done' ? ' task__status--done' : ''}`}>{TASK_STATUS[t.status] || t.status}</span>
      </div>
      <div className="task__who">{t.id} · {res ? res.name : 'אין יחידה משובצת'}</div>
      {isOpen(t) && (
        <div className="task__actions">
          {!t.resource_id && (
            <select value="" aria-label="שיבוץ יחידה" onChange={(e) => e.target.value && upd({ resource_id: e.target.value })}>
              <option value="">שיבוץ יחידה…</option>
              {state.resources.filter(isFree).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
          {t.status !== 'in_progress' && <button type="button" className="btn btn--sm" onClick={() => upd({ status: 'in_progress' })}>בביצוע</button>}
          <button type="button" className="btn btn--sm" onClick={() => upd({ status: 'done' })}>בוצע</button>
        </div>
      )}
    </div>
  )
}

function EmptyCard({ state, onStart }) {
  const quake = state.scenario_id === 'scenario-quake'
  return (
    <section className="card glass" aria-label="ממתין לדיווחים">
      <div className="card__empty">
        <h2>שקט כרגע. ממתין לדיווחים.</h2>
        <p>כל דיווח שנכנס עובר כאן חמישה שלבים:</p>
        <ol>
          <li>נקודה על המפה, ברגע שהדיווח נכנס</li>
          <li>ה-ML מאחד דיווחים על אותו אירוע ונותן ציון סיכון</li>
          <li>ה-AI המקומי קורא את הנהלים ואומר מה לעשות</li>
          <li>אתה מאשר, ויחידה יוצאת</li>
          <li>הביצוע בשטח, עד שהמשימה הושלמה</li>
        </ol>
        <button type="button" className="btn btn--go btn--big" onClick={onStart}><Icon name="play" filled /> {quake ? 'הפעלת רעידת האדמה בבאר שבע' : 'הפעלת התרחיש'}</button>
        <p className="tiny">או פתחו את הסימולטור התלת-ממדי: הדיווחים שלו יופיעו כאן בזמן אמת.</p>
      </div>
    </section>
  )
}
