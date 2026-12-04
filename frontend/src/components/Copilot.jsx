import { useEffect, useRef, useState } from 'react'
import { post } from '../api'
import { useElapsed } from '../hooks'
import { incidentTitle, rankedIncidents } from '../util'
import { tourAnswer } from '../tourScript'
import AiText, { RefButton, resolveRef } from './AiText'
import { Icon, Spinner } from './icons'

const QUICK = ['מה הכי דחוף עכשיו?', 'אילו כוחות עדיין פנויים?', 'מה צפוי לקרות בחצי השעה הקרובה?']

// One line from the local AI about the whole picture (GET /briefing headline), and a place to ask it.
// The question box opens and closes with "שאלה"; Escape, the X or a click outside closes it. The answers stay.
// docked: the same, as the "עוזר AI" view of the side dock: the summary on top, the questions under it, always open.
// onOpen(eventId, what the AI said): a report or incident id in the AI's text is a button that goes there.
// scripted: the judges' tour is running; the answer comes from tourScript.js (from the state), not from the model.
export default function Copilot({ state, briefing, error, openSignal = 0, onOpenChange, docked = false, onOpen = null, ask: asked = null, top = null, scripted = false }) {
  const [open, setOpen] = useState(false)
  // the navigation's "AI assistant" opens the same question box
  useEffect(() => { if (openSignal) setOpen(true) }, [openSignal])
  useEffect(() => { onOpenChange?.(open) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const [q, setQ] = useState('')
  const [log, setLog] = useState([])
  const [busy, setBusy] = useState(false)
  const elapsed = useElapsed(busy)
  const ref = useRef(null)
  const askBtn = useRef(null)
  const scroller = useRef(null)
  // a new question or answer: the conversation scrolls to it (the question box stays in sight under it)
  useEffect(() => {
    const el = scroller.current
    if (el && log.length) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [log])
  const enabled = scripted || state.assistant?.enabled
  const writing = state.assistant?.writing === 'briefing'

  const close = (refocus) => {
    setOpen(false)
    if (refocus) askBtn.current?.focus()
  }
  useEffect(() => {
    if (!open || docked) return undefined
    const outside = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') close(true) }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', esc) }
  }, [open])

  // a question handed in from elsewhere (the card's "ask the AI about this incident"): ask it once
  useEffect(() => { if (asked?.q) ask(asked.q) }, [asked?.key]) // eslint-disable-line react-hooks/exhaustive-deps
  const ask = async (text) => {
    const question = (text ?? q).trim()
    if (!question || busy) return
    setQ(''); setBusy(true)
    setLog((l) => [...l.slice(-1), { question }])
    try {
      const r = scripted ? await new Promise((done) => setTimeout(() => done(tourAnswer(state, question)), 1700)) : await post('/ask', { question })
      setLog((l) => [...l.slice(0, -1), { question, ...r }])
    } catch (e) {
      setLog((l) => [...l.slice(0, -1), { question, answer: e.message, source: 'none' }])
    }
    setBusy(false)
  }

  let text
  if (!state.events.length) text = 'ה-AI המקומי יסכם כאן את התמונה ויגיד מה לעשות קודם.'
  else if (briefing?.headline) text = briefing.headline
  else if (error) text = `התדריך לא נטען: ${error}`
  else text = 'קורא את תמונת המצב…'

  const status = scripted ? null : (writing || briefing?.pending) && state.events.length > 0
    ? <span className="copilot__state"><Spinner /> מעדכן</span>
    : briefing && briefing.source !== 'ai' && state.events.length > 0
      ? <span className="copilot__state">{enabled ? 'בלי מודל כרגע' : 'מודל השפה כבוי'}</span> : null
  const conversation = (
    <>
      {log.length > 0 && (
        <div className="copilot__log">
          {log.map((m, i) => (
            <div key={i} className="qa">
              <span className="qa__q">{m.question}</span>
              {m.answer === undefined
                ? <span className="qa__a is-none"><Spinner /> בודק את תמונת המצב… {elapsed} ש׳</span>
                : <span className={`qa__a${m.source === 'ai' ? '' : ' is-none'}`}>
                  {m.source === 'ai' ? <AiText text={m.answer} state={state} onOpen={onOpen} /> : m.answer || 'אין תשובה.'}
                </span>}
              {(m.event_ids?.length > 0 || m.procedures?.length > 0) && (
                <span className="qa__src">
                  {m.event_ids?.length > 0 && <>דיווחים: {onOpen
                    ? m.event_ids.map((id) => {
                      const ref = resolveRef(state, id)
                      return ref ? <RefButton key={id} token={id} onClick={() => onOpen(ref.eventId, m.answer)} /> : <span key={id} className="num">{id} </span>
                    })
                    : <span className="num">{m.event_ids.join(', ')}</span>}</>}
                  {m.event_ids?.length > 0 && m.procedures?.length > 0 && ' · '}
                  {m.procedures?.length > 0 && <>נוהל: {m.procedures.map((p) => p.title).join(', ')}</>}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {!log.length && enabled && <div className="copilot__quick">{QUICK.map((x) => <button type="button" key={x} onClick={() => ask(x)}>{x}</button>)}</div>}
    </>
  )
  const form = (
    <form className="copilot__form" onSubmit={(e) => { e.preventDefault(); ask() }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} autoFocus={!docked} aria-label="שאלה ל-AI"
        placeholder={enabled ? 'שאלה על המצב, בעברית…' : 'מודל השפה כבוי'} disabled={!enabled || busy} />
      <button type="submit" className="btn" disabled={!enabled || busy || !q.trim()}>{busy ? <Spinner /> : null}שליחה</button>
    </form>
  )
  const qa = <>{conversation}{form}</>

  if (docked) {
    return (
      <div className="copilot copilot--docked">
        <div className="copilot__summary">
          <span className="copilot__mark" aria-hidden="true">AI</span>
          <span className="copilot__sumtext"><small>סיכום התמונה</small><span><AiText text={text} state={state} onOpen={briefing?.headline === text ? onOpen : null} /></span></span>
          {status}
        </div>
        {/* everything scrolls between the summary and the question box: the box is always in sight */}
        <div className="copilot__scroll" ref={scroller}>
          {top}
          <AiPerIncident state={state} onOpen={onOpen} />
          {conversation}
        </div>
        {form}
      </div>
    )
  }

  return (
    <div className="copilot" ref={ref}>
      <div className="copilot__bar glass">
        <span className="copilot__mark" aria-hidden="true">AI</span>
        <p className="copilot__text" title={text}>{text}</p>
        {status}
        <button type="button" ref={askBtn} className={`copilot__ask${open ? ' is-on' : ''}`} onClick={() => setOpen((o) => !o)}
          aria-expanded={open} aria-controls="copilot-drop" title={open ? 'סגירה (Esc)' : 'שאלה ל-AI על תמונת המצב'}>
          {busy && !open && <Spinner />}שאלה
        </button>
      </div>
      {open && (
        <div className="copilot__drop glass" id="copilot-drop" role="dialog" aria-label="שאלה ל-AI">
          <header className="copilot__head">
            <span>שאלה ל-AI על תמונת המצב</span>
            <span className="copilot__hint">התשובה רק מהנתונים במערכת</span>
            <button type="button" className="iconbtn iconbtn--sm" onClick={() => close(true)} aria-label="סגירה" title="סגירה (Esc)">
              <Icon name="close" size={15} />
            </button>
          </header>
          {qa}
        </div>
      )}
    </div>
  )
}

// What the local AI said about each incident it already advised on (state.assistant: its checked sentence on why the
// first action comes first, and its blind pick), most urgent first. A row opens the incident with that sentence.
function AiPerIncident({ state, onOpen }) {
  const notes = state.assistant?.notes || {}
  const picks = state.assistant?.ai_choices || {}
  const list = rankedIncidents(state).filter((i) => notes[i.id] || picks[i.id])
  if (!list.length || !onOpen) return null
  return (
    <section className="aiinc" aria-label="מה ה-AI אומר על כל אירוע">
      <h3 className="aiinc__h">ה-AI על כל אירוע</h3>
      {list.map((i) => {
        const pick = picks[i.id]
        return (
          <button type="button" key={i.id} className="aiinc__row" onClick={() => onOpen(i.lead_event_id, notes[i.id] || pick?.reason || incidentTitle(state, i))}>
            <span className="aiinc__title"><span className="num">{Math.round(i.score)}</span> {incidentTitle(state, i)}</span>
            {notes[i.id] && <span className="aiinc__note">{notes[i.id]}</span>}
            {pick && <span className={`aiinc__pick${pick.agrees ? '' : ' is-diff'}`}>{pick.agrees ? 'בבחירה עיוורת: מסכים עם ההמלצה' : `בבחירה עיוורת היה מתחיל ב: ${pick.title}`}</span>}
          </button>
        )
      })}
    </section>
  )
}
