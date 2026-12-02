import { useState } from 'react'
import { post } from '../api'
import { clock, howClassified, shortUnit } from '../util'
import { Floating } from './SideStack'
import { Icon, Spinner } from './icons'

// The commander's answer to "we arrived": the unit counts as there only after it (POST /tasks/{id}/arrival).
export async function answerArrival(task, unit, confirmed, toast) {
  try {
    await post(`/tasks/${task.id}/arrival`, { confirmed })
    toast(confirmed ? `אושר: ${unit} במקום, המשימה בביצוע` : `${unit}: עוד לא במקום, ממשיכה בדרך`, confirmed ? 'ok' : 'info')
  } catch (e) { toast(e.message, 'warn') }
}

export const arrivalsToConfirm = (state) => (state.summary?.arrivals_to_confirm || [])
  .map((id) => state.tasks.find((t) => t.id === id)).filter(Boolean)

// A unit said on the radio that it arrived: a pop-up at the side of the map. Closing it ("later") only hides the
// pop-up; the arrival stays in "מה מחכה לך" until the commander answers.
export default function ArrivalPrompt({ state, onPick, toast, dismissed = [], onDismiss }) {
  const [busy, setBusy] = useState(null)
  const tasks = arrivalsToConfirm(state).filter((t) => !dismissed.includes(t.id))
  if (!tasks.length) return null
  const answer = async (task, unit, confirmed) => { setBusy(task.id); await answerArrival(task, unit, confirmed, toast); setBusy(null) }

  return tasks.slice(0, 2).map((task) => {
    const unit = shortUnit(state.resources.find((r) => r.id === task.resource_id)?.name || task.resource_id)
    const said = [...(task.field?.updates || [])].reverse().find((u) => u.phase === 'arrived')
    return (
      <Floating key={task.id} title="אישור הגעה" tone="warn" icon="truck" onClose={() => onDismiss(task.id)}
        closeLabel="אחר כך: נשאר ב'מה מחכה לך'">
        <div className="arrival">
          <p className="arrival__line"><b>{unit}</b> דיווחה שהגיעה אל {task.field?.to?.name || 'האתר'}</p>
          {said?.text && (
            <p className="arrival__quote">{said.time && <span className="num">{clock(said.time)} </span>}"{said.text}"</p>
          )}
          <p className="arrival__how">{said ? `${howClassified(said) || 'סווג כ"הגענו"'}. ` : ''}נחשבת במקום רק אחרי האישור שלך.</p>
          <div className="arrival__actions">
            <button type="button" className="btn btn--go btn--sm" disabled={busy === task.id} onClick={() => answer(task, unit, true)}>
              {busy === task.id ? <Spinner /> : <Icon name="check" size={15} />} כן, במקום
            </button>
            <button type="button" className="btn btn--sm" disabled={busy === task.id} onClick={() => answer(task, unit, false)}>עוד לא</button>
            <button type="button" className="btn btn--sm btn--quiet" onClick={() => task.event_ids[0] && onPick(task.event_ids[0])} title="הצגת האירוע בכרטיס ובמפה">
              <Icon name="target" size={14} /> הצג
            </button>
          </div>
        </div>
      </Floating>
    )
  })
}
