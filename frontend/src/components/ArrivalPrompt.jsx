import { useState } from 'react'
import { post } from '../api'
import { Icon, Spinner } from './icons'

const byWhom = (u) => (u?.by === 'ai' ? `ה-AI סיווג את ההודעה כ"הגענו"${u.confidence != null ? ` (${Math.round(u.confidence * 100)}%)` : ''}`
  : u?.by === 'rules' ? 'סווג לפי מילות ההודעה' : 'סווג על ידך')

// A unit said on the radio that it arrived. Until the commander confirms, it does not count as there.
export default function ArrivalPrompt({ state, onPick, toast }) {
  const [busy, setBusy] = useState(null)
  const tasks = (state.summary?.arrivals_to_confirm || []).map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean)
  if (!tasks.length) return null

  const answer = async (task, unit, confirmed) => {
    setBusy(task.id)
    try {
      await post(`/tasks/${task.id}/arrival`, { confirmed })
      toast(confirmed ? `אושר: ${unit} במקום, המשימה בביצוע` : `${unit}: עוד לא במקום, ממשיכה בדרך`, confirmed ? 'ok' : 'info')
    } catch (e) { toast(e.message, 'warn') }
    setBusy(null)
  }

  return (
    <div className="arrivals" role="alertdialog" aria-label="יחידה דיווחה שהגיעה">
      {tasks.slice(0, 2).map((task) => {
        const unit = state.resources.find((r) => r.id === task.resource_id)?.name || task.resource_id
        const said = [...(task.field?.updates || [])].reverse().find((u) => u.phase === 'arrived')
        return (
          <section key={task.id} className="arrival glass">
            <header className="arrival__head">
              <span className="arrival__pin" aria-hidden="true" />
              <div>
                <b>{unit} דיווחה שהגיעה</b>
                <span>אל {task.field?.to?.name || 'האתר'} · {task.title}</span>
              </div>
            </header>
            {said?.text && <p className="arrival__quote">"{said.text}"</p>}
            <p className="tiny">{byWhom(said)}. היחידה נחשבת במקום רק אחרי האישור שלך.</p>
            <div className="arrival__actions">
              <button type="button" className="btn btn--go btn--big" disabled={busy === task.id} onClick={() => answer(task, unit, true)}>
                {busy === task.id ? <Spinner /> : <Icon name="check" />} כן, הם במקום
              </button>
              <button type="button" className="btn btn--big" disabled={busy === task.id} onClick={() => answer(task, unit, false)}>עוד לא</button>
              <button type="button" className="btn btn--quiet" onClick={() => task.event_ids[0] && onPick(task.event_ids[0])}>הצג</button>
            </div>
          </section>
        )
      })}
      {tasks.length > 2 && <div className="arrival__more glass">ועוד {tasks.length - 2} יחידות שדיווחו שהגיעו</div>}
    </div>
  )
}
