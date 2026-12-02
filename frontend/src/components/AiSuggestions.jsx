import { useState } from 'react'
import { incidentTitle } from '../util'
import { Icon } from './icons'

// The AI's suggestions, in the side bar (never over the map): every report with a recommended task that nobody
// forwarded for a few minutes of the world's time, with the recommendation (life first) and the local AI's own checked
// reason. Forwarding is the commander's click; "לא עכשיו" puts one off for two minutes.
export default function AiSuggestions({ state, items, onForward, onOpen, onSnooze, limit = 3 }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all ? items : items.slice(0, limit)
  return (
    <section className="aisug" aria-label="הצעות ה-AI">
      <h3 className="aisug__h"><Icon name="spark" size={13} /> הצעות ה-AI <span className="num">{items.length}</span></h3>
      <ul className="aisug__list">
        {shown.map((n) => (
          <li key={n.inc.id} className="aisug__item">
            <button type="button" className="aisug__main" onClick={() => onOpen(n.inc.id)} title="פתיחת האירוע">
              <span className="aisug__title">{incidentTitle(state, n.inc)}</span>
              <span className="aisug__meta">ממתין {n.waited} דק׳ · {n.task.title} ← <b>{n.task.agency?.name || 'משימה פנימית'}</b></span>
              {n.note && <span className="aisug__note"><i>AI</i>{n.note}</span>}
            </button>
            <span className="aisug__actions">
              {n.task.agency && <button type="button" className="btn btn--sm" onClick={() => onForward(n)}>העברה ל{n.task.agency.name}</button>}
              <button type="button" className="btn btn--sm btn--quiet" onClick={() => onSnooze(n.inc.id)} title="להזכיר שוב בעוד 2 דקות">לא עכשיו</button>
            </span>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <button type="button" className="aisug__more linkish" onClick={() => setAll((v) => !v)}>
          {all ? 'פחות' : `עוד ${items.length - limit}`}
        </button>
      )}
    </section>
  )
}
