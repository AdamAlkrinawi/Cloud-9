import { useState } from 'react'
import { post } from '../api'
import { useElapsed } from '../hooks'
import { Spinner } from './icons'

const QUICK = ['מה הכי דחוף עכשיו?', 'אילו כוחות עדיין פנויים?', 'מה צפוי לקרות בחצי השעה הקרובה?']

// One line from the local AI about the whole picture (GET /briefing headline), and a place to ask it.
export default function Copilot({ state, briefing, error }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [log, setLog] = useState([])
  const [busy, setBusy] = useState(false)
  const elapsed = useElapsed(busy)
  const enabled = state.assistant?.enabled
  const writing = state.assistant?.writing === 'briefing'

  const ask = async (text) => {
    const question = (text ?? q).trim()
    if (!question || busy) return
    setQ(''); setBusy(true)
    setLog((l) => [...l.slice(-1), { question }])
    try {
      const r = await post('/ask', { question })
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

  return (
    <div className="copilot">
      <div className="copilot__bar glass">
        <span className="copilot__mark" aria-hidden="true">AI</span>
        <p className="copilot__text" title={text}>{text}</p>
        {(writing || briefing?.pending) && state.events.length > 0 && <span className="copilot__state"><Spinner /> מעדכן</span>}
        {briefing && briefing.source !== 'ai' && !writing && !briefing.pending && state.events.length > 0 && <span className="copilot__state">{enabled ? 'בלי מודל כרגע' : 'מודל השפה כבוי'}</span>}
        <button type="button" className={`copilot__ask${open ? ' is-on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>שאלה</button>
      </div>
      {open && (
        <div className="copilot__drop glass">
          {log.map((m, i) => (
            <div key={i} className="qa">
              <span className="qa__q">{m.question}</span>
              {m.answer === undefined
                ? <span className="qa__a is-none"><Spinner /> בודק את תמונת המצב… {elapsed} ש׳</span>
                : <span className={`qa__a${m.source === 'ai' ? '' : ' is-none'}`}>{m.answer || 'אין תשובה.'}</span>}
            </div>
          ))}
          {!log.length && enabled && <div className="copilot__quick">{QUICK.map((x) => <button type="button" key={x} onClick={() => ask(x)}>{x}</button>)}</div>}
          <form className="copilot__form" onSubmit={(e) => { e.preventDefault(); ask() }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} autoFocus aria-label="שאלה ל-AI"
              placeholder={enabled ? 'שאלה על המצב, בעברית…' : 'מודל השפה כבוי'} disabled={!enabled || busy} />
            <button type="submit" className="btn btn--go" disabled={!enabled || busy || !q.trim()}>שליחה</button>
          </form>
        </div>
      )}
    </div>
  )
}
