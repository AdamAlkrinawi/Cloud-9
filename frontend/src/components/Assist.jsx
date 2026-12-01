import { useEffect, useState } from 'react'
import { get, post } from '../api'
import { RESOURCE_TYPE } from '../util'

// ------------------------------------------------------------------ services under cyber attack
// Ported from PR #5 (UnderAttackBar.tsx). Only filters the state: category, status,
// affected_services and confidence come from the backend as they are.
const CLOSED = new Set(['resolved', 'false_alarm'])

export function attackedServices(state) {
  const names = Object.fromEntries(state.services.map((s) => [s.id, s.name]))
  const by = {}
  for (const e of state.events) {
    if (e.category !== 'cyber' || CLOSED.has(e.status)) continue
    for (const id of e.affected_services?.length ? e.affected_services : [e.id]) {
      const t = (by[id] ||= { id, name: names[id] || e.title, events: [], confidence: 0 })
      t.events.push(e)
      t.confidence = Math.max(t.confidence, e.confidence?.value || 0)
    }
  }
  return Object.values(by).sort((a, b) => b.confidence - a.confidence)
}

export function UnderAttackBar({ state, onSelect }) {
  const targets = attackedServices(state)
  if (!targets.length) return null
  return (
    <section className="attack-bar" role="alert" aria-live="assertive">
      <b>⚠ {targets.length === 1 ? 'שירות אחד' : `${targets.length} שירותים`} תחת מתקפת סייבר</b>
      {targets.map((t) => (
        <button key={t.id} onClick={() => onSelect(t.events[0].id)} title={t.events.map((e) => `${e.id}: ${e.title}`).join('\n')}>
          <i className="beacon" /> <b>{t.name}</b>
          <span className="num">{t.confidence >= 0.995 ? 'ודאות 100% · מאומת' : `ודאות ${Math.round(t.confidence * 100)}%`}</span>
          <span className="num dim" dir="ltr">{t.events.map((e) => e.id).join(', ')}</span>
        </button>
      ))}
    </section>
  )
}

// ------------------------------------------------------------------ what to do: procedures (RAG) + local AI
// GET /incidents/{id}/advice: the procedures database finds the playbooks for this incident and the
// local model proposes options that follow them. Approving one creates a task (POST /tasks).
export function Advice({ inc, state, toast, historic }) {
  const [advice, setAdvice] = useState(null)
  const [err, setErr] = useState(null)
  const [open, setOpen] = useState(null)
  const [done, setDone] = useState({})
  const key = `${inc.id}|${inc.event_ids.join(',')}|${inc.score}`
  useEffect(() => {
    let alive = true
    setAdvice(null); setErr(null); setOpen(null)
    // reports may still be joining this incident: ask once it has been quiet for a moment,
    // so the model is not kept busy writing advice for versions nobody will see
    const t = setTimeout(() => get(`/incidents/${encodeURIComponent(inc.id)}/advice`)
      .then((r) => alive && setAdvice(r)).catch((e) => alive && setErr(e.message)), 1200)
    return () => { alive = false; clearTimeout(t) }
  }, [key]) // eslint-disable-line

  const approve = async (o) => {
    try {
      const t = await post('/tasks', { title: o.title, priority: 'high', event_ids: inc.event_ids })
      setDone({ ...done, [o.title]: t.id })
      toast(`אושר כמשימה ${t.id}: ${t.title}`, 'info')
    } catch (e) { toast(e.message, 'warning') }
  }
  const books = Object.fromEntries((advice?.procedures || []).map((b) => [b.doc_id, b]))

  return (
    <div className="card full advice">
      <h4>
        <span>🧭 מה עושים? חלופות מתוך הנהלים</span>
        {advice && <span className={`chip ${advice.source === 'ai' ? 'good' : 'warn'}`}>
          {advice.source === 'ai' ? `AI מקומי · ${advice.model || ''} · ${advice.seconds ?? ''}ש׳` : 'נהלים בלבד (בלי מודל שפה)'}
        </span>}
      </h4>
      {err && <div className="err">{err}</div>}
      {!advice && !err && (
        <div className="advice-wait"><div className="msg ai typing"><span /><span /><span /></div>
          <span className="dim">מאתר נהלים במאגר ומנסח חלופות עם המודל המקומי…</span></div>
      )}
      {advice && (
        <>
          {(advice.conflicts || []).map((c, i) => (
            <div key={i} className="conflict advice-conflict">
              ⚠ <b>אין {RESOURCE_TYPE[c.kind_of_unit] || c.kind_of_unit} פנוי לתקרית הזו</b>
              {c.same_kind_suggested_for.length > 0
                ? <> · {c.same_kind_suggested_for.map((h) => `${h.unit} מוצע ל"${h.task}" (${h.for_reports.join(', ')})`).join('; ')}. ההחלטה בין האתרים של המפקד.</>
                : <> · אין יחידה כזו בעיר.</>}
            </div>
          ))}
          {advice.summary && <div className="advice-sum">{advice.summary}</div>}
          <div className="advice-opts">
            {advice.options.map((o, i) => (
              <div key={i} className="advice-opt">
                <div className="advice-top">
                  <b>{i + 1}. {o.title}</b>
                  <button className="chip violet" onClick={() => setOpen(open === o.procedure ? null : o.procedure)} title={books[o.procedure]?.title}>📖 {o.procedure}</button>
                  {o.resource_type && <span className="chip">{RESOURCE_TYPE[o.resource_type] || o.resource_type}</span>}
                </div>
                {o.why && <div className="dim" style={{ fontSize: 12.5 }}>{o.why}</div>}
                {o.steps?.length > 0 && <ul>{o.steps.map((s, j) => <li key={j}>{s}</li>)}</ul>}
                {!historic && (done[o.title]
                  ? <span className="chip good">✓ אושר כמשימה {done[o.title]}</span>
                  : <button className="btn sm primary" onClick={() => approve(o)}>אשר כמשימה</button>)}
              </div>
            ))}
          </div>
          {open && books[open] && (
            <div className="advice-book">
              <b>{books[open].title}</b> <span className="chip warn">טיוטה, לא נוהל מאושר</span>
              <ul>{books[open].steps.map((s, j) => <li key={j}>{s}</li>)}</ul>
              {books[open].limits && <div className="dim" style={{ fontSize: 12 }}>מגבלות: {books[open].limits}</div>}
            </div>
          )}
          {advice.caution && <div className="advice-caution">⚠ {advice.caution}</div>}
          <div className="dim" style={{ fontSize: 11.5, marginTop: 6 }}>
            נשלפו מהמאגר: {(advice.procedures || []).map((b) => b.doc_id).join(', ') || '—'} · המערכת רק מציעה, משימה נוצרת רק באישור
          </div>
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ ask the assistant (POST /ask)
// The local model answers from the state and the procedures database. An answer whose numbers or
// ids are not in the state is not shown (the server says so instead).
const QUICK = ['מה הכי דחוף עכשיו?', 'מה צפוי לקרות בחצי השעה הקרובה?', 'אילו כוחות עדיין פנויים?', 'מה עושים עם התקרית החמורה ביותר?']

export function AskBox({ state, onSelectEvent }) {
  const [q, setQ] = useState('')
  const [log, setLog] = useState([])
  const [busy, setBusy] = useState(false)
  const enabled = state.assistant?.enabled
  const ask = async (text) => {
    const question = (text ?? q).trim()
    if (!question || busy) return
    setQ(''); setBusy(true)
    setLog((l) => [...l.slice(-5), { question }])
    try {
      const r = await post('/ask', { question })
      setLog((l) => [...l.slice(0, -1), { question, ...r }])
    } catch (e) {
      setLog((l) => [...l.slice(0, -1), { question, answer: e.message, source: 'none' }])
    }
    setBusy(false)
  }
  if (!state.events.length) return null
  return (
    <div className="askbox">
      {log.length > 0 && (
        <div className="chat ask-log">
          {log.map((m, i) => (
            <div key={i} className="chat">
              <div className="msg user">{m.question}</div>
              {m.answer === undefined
                ? <div className="msg ai typing"><span /><span /><span /></div>
                : <div className="msg ai">{m.answer}
                    {(m.event_ids?.length > 0 || m.procedures?.length > 0) && (
                      <div className="src">
                        {m.event_ids?.map((id) => <button key={id} className="tool" onClick={() => onSelectEvent(id)}>{id}</button>)}
                        {m.procedures?.map((p) => <span key={p.doc_id} className="tool" title={p.title}>📖 {p.doc_id}</span>)}
                        {m.source === 'ai' && <span>· {m.model} · {m.seconds}ש׳</span>}
                      </div>
                    )}
                  </div>}
            </div>
          ))}
        </div>
      )}
      {log.length === 0 && enabled && (
        <div className="quick">{QUICK.map((x) => <button key={x} onClick={() => ask(x)} disabled={busy}>{x}</button>)}</div>
      )}
      <div className="ask">
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ask()} maxLength={300}
          placeholder={enabled ? 'שאל את העוזר על המצב…' : 'מודל השפה כבוי'} disabled={!enabled || busy} />
        <button className="btn sm primary" onClick={() => ask()} disabled={!enabled || busy || !q.trim()}>{busy ? '…' : 'שאל'}</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ what the AI assistant is doing now
export function aiStatus(state, briefing) {
  const a = state.assistant || {}
  if (!a.enabled) return { cls: 'warn', text: 'תדריך גיבוי · מודל השפה כבוי' }
  if (briefing?.source === 'ai') return { cls: 'good', text: `תדריך AI מקומי · ${briefing.model} · ${briefing.seconds}ש׳` }
  if (a.writing === 'briefing' || briefing?.pending) return { cls: 'violet', text: 'ה-AI המקומי כותב תדריך חדש…', busy: true }
  if (briefing?.error) return { cls: 'warn', text: 'תדריך גיבוי · המודל לא זמין' }
  return { cls: 'warn', text: 'תדריך גיבוי' }
}
