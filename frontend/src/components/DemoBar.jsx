import { useEffect, useRef, useState } from 'react'
import { API, post } from '../api'
import { DRILLS, drillEvents } from '../drills'
import { Icon } from './icons'

// Demo controls: which scenario, how fast, start, reset, the 3D simulator. The rest is in the menu.
export default function DemoBar({ state, scenarios, scenarioId, setScenarioId, simDriven, speed, setSpeed, status, onStart, onReset, onSitrep, toast }) {
  const [menu, setMenu] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!menu) return undefined
    const close = (e) => { if (!ref.current?.contains(e.target)) setMenu(false) }
    const esc = (e) => { if (e.key === 'Escape') setMenu(false) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc) }
  }, [menu])

  const drill = async (kind) => {
    setMenu(false)
    try {
      const list = drillEvents(kind, state)
      for (const e of list) await post('/events', e)
      toast(`נשלחו ${list.length} דיווחי תרגיל. ראו מה המערכת סימנה.`, 'warn')
    } catch (e) { toast(e.message, 'warn') }
  }
  const fullscreen = () => {
    setMenu(false)
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    else document.documentElement.requestFullscreen?.().catch(() => {})
  }

  return (
    <div className="demo glass" ref={ref} role="group" aria-label="שליטה בהדגמה">
      {scenarios.length > 1 && (
        <select aria-label="תרחיש" value={scenarioId} onChange={(e) => setScenarioId(e.target.value)}>
          {scenarios.map((s) => <option key={s.scenario_id} value={s.scenario_id}>{s.title}</option>)}
        </select>
      )}
      <select aria-label="מהירות" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
        {[0, 5, 10, 20, 60].map((s) => <option key={s} value={s}>{s === 0 ? 'הכול מיד' : `מהירות ×${s}`}</option>)}
      </select>
      <button type="button" className="btn" onClick={onStart} title={simDriven ? 'לתרחיש הזה אין דיווחים כתובים: הסימולטור התלת-ממדי כותב אותם ממה שקורה בו' : 'איפוס והזרמת התרחיש מההתחלה'}>
        <Icon name={simDriven ? 'cube' : 'play'} filled={!simDriven} size={13} /> {simDriven ? 'בסימולטור' : 'הפעלה'}
      </button>
      {status?.total > 0 && <span className="demo__progress num" title="דיווחים שנשלחו מהתרחיש">{status.sent}/{status.total}</span>}
      <button type="button" className="iconbtn" onClick={onReset} title="איפוס: מחיקת כל הדיווחים והמשימות" aria-label="איפוס"><Icon name="reset" /></button>
      <button type="button" className="btn btn--quiet" onClick={() => window.open('/simulator.html', 'cloud9-simulator')} title="סימולטור תלת-ממדי: מטח טילים או רעידת אדמה בבאר שבע. הדיווחים שלו נשלחים לכאן">
        <Icon name="cube" /> 3D
      </button>
      <button type="button" className="iconbtn" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="menu" aria-label="עוד" title="עוד: דוח מצב, מתקפות סייבר, תרגילי הטעיה"><Icon name="more" /></button>
      {menu && (
        <div className="menu glass" role="menu">
          <button type="button" role="menuitem" onClick={() => { setMenu(false); onSitrep() }} disabled={!state.events.length}>
            <b>דוח מצב לראש העיר</b><span>עמוד אחד להדפסה או PDF</span>
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); window.open(`${API}/simulations/`, 'cloud9-attacks') }}>
            <b>מתקפות סייבר מדומות</b><span>דפים ששולחים דיווח SOC למערכת</span>
          </button>
          <button type="button" role="menuitem" onClick={fullscreen}><b>מסך מלא</b><span>להצגה על מקרן</span></button>
          <div className="menu__title">תרגיל הטעיה: דיווחים שמנסים לבלבל את המערכת</div>
          {DRILLS.map((d) => (
            <button type="button" role="menuitem" key={d.kind} onClick={() => drill(d.kind)}><b>{d.title}</b><span>{d.text}</span></button>
          ))}
        </div>
      )}
    </div>
  )
}
