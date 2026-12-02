import { useRef, useState } from 'react'
import { Icon } from './icons'

// Pop-ups live at the side of the map, stacked from the bottom: a unit that says it arrived, a new urgent
// suspicion, short notes. None of them covers the middle of the map. Each one can be moved (drag its top bar,
// or Alt + arrow keys on it) and closed (the X). Closing only hides the pop-up: what needs a decision stays in
// "מה מחכה לך".
export default function SideStack({ children }) {
  return <div className="sidestack" aria-live="polite">{children}</div>
}

export function Floating({ title, tone = 'info', icon = 'info', onClose, closeLabel = 'סגירה', children }) {
  const [off, setOff] = useState({ x: 0, y: 0 })
  const drag = useRef(null)
  const down = (e) => {
    if (e.button !== 0 || e.target.closest('button')) return
    drag.current = { x: e.clientX - off.x, y: e.clientY - off.y }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e) => { if (drag.current) setOff({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }) }
  const up = () => { drag.current = null }
  const keys = (e) => {
    if (!e.altKey) return
    const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[e.key]
    if (step) { e.preventDefault(); setOff((o) => ({ x: o.x + step[0], y: o.y + step[1] })) }
  }
  return (
    <section className={`float float--${tone}`} style={off.x || off.y ? { transform: `translate(${off.x}px, ${off.y}px)` } : undefined}
      onKeyDown={keys}>
      <header className="float__bar" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        title="גרירה להזזה (או Alt + חצים)">
        <span className="float__icon" aria-hidden="true"><Icon name={icon} size={14} /></span>
        <b className="float__title">{title}</b>
        <span className="float__grip" aria-hidden="true" />
        {onClose && (
          <button type="button" className="iconbtn iconbtn--sm" onClick={onClose} aria-label={closeLabel} title={closeLabel}>
            <Icon name="close" size={14} />
          </button>
        )}
      </header>
      <div className="float__body">{children}</div>
    </section>
  )
}
