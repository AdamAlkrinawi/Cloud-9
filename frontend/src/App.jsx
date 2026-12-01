import { useEffect, useRef, useState } from 'react'
import { API, connectLive, get, post } from './api'
import { clock, level, minutes, num } from './util'
import CityMap from './components/CityMap'
import IncidentPanel from './components/IncidentPanel'
import { Briefing, IncidentList, Tasks, Timeline, useToasts } from './components/Panels'
import { BeforeAfter, SitrepModal, Verification } from './components/Views'
import { AskBox, UnderAttackBar } from './components/Assist'

const LENSES = { commander: 'עדשה: מנהל אירוע', mayor: 'עדשה: ראש העיר', police: 'עדשה: משטרה', fire: 'עדשה: כיבוי והצלה', it: 'עדשה: IT וסייבר' }

// The "continuity" counter must stay visible for the whole demo (frontend/README.md)
function Headline({ state, onOpen }) {
  const top = [...state.incidents].sort((a, b) => b.score - a.score)[0]
  const lv = top ? level(top.score) : { key: 'low', he: 'שגרה', color: 'var(--ok)' }
  const next = state.suggested_tasks.find((s) => s.priority === 'critical') || state.suggested_tasks[0]
  const soon = [...state.forecast].sort((a, b) => a.within_minutes - b.within_minutes)[0]
  const down = state.services.filter((s) => s.status === 'down').length
  const degraded = state.services.filter((s) => s.status === 'degraded').length
  const atRisk = state.services.filter((s) => s.status === 'at_risk').length
  const prot = state.services.filter((s) => s.protected).length
  return (
    <div className={`headline ${lv.key}`} style={{ '--lvl': lv.color }}>
      <div className="lvl-chip"><small>רמת מצב</small><span>{lv.he}</span></div>
      <div className="hl-title">
        <h1>{top ? top.label : 'אין אירועים פעילים'}</h1>
        <p>{next ? <>הצעד הבא: <b>לאשר "{next.title}"</b></> : top ? 'אין הצעות שממתינות לאישור' : 'הפעל תרחיש כדי להתחיל'}</p>
        <div className="continuity">
          <span><b style={{ color: 'var(--crit)' }}>{down}</b> מושבתים</span>
          <span><b style={{ color: 'var(--high)' }}>{degraded}</b> פגועים חלקית</span>
          <span><b style={{ color: 'var(--med)' }}>{atRisk}</b> בסיכון</span>
          <span><b style={{ color: 'var(--ok)' }}>{prot}</b> מוגנים</span>
          <span><b style={{ color: state.summary.unassigned_critical_tasks ? 'var(--crit)' : 'var(--ok)' }}>{state.summary.unassigned_critical_tasks}</b> משימות קריטיות ללא מטפל</span>
        </div>
      </div>
      {soon ? (
        <div className={`countdown ${soon.already_likely || soon.within_minutes <= 10 ? 'urgent' : ''}`}>
          <div className="v" style={{ fontSize: soon.already_likely ? 20 : 30 }}>{soon.already_likely ? 'כבר נפגע?' : `~${Math.round(soon.within_minutes)}′`}</div>
          <div className="l">{soon.service_name} · {num(soon.population)} תושבים</div>
        </div>
      ) : <div className="countdown"><div className="v" style={{ color: 'var(--ok)' }}>—</div><div className="l">אין תחזית לפגיעה</div></div>}
      {top && <button className="btn primary" style={{ position: 'relative' }} onClick={() => onOpen(top.id)}>פתח תקרית ←</button>}
    </div>
  )
}

export default function App() {
  const [live, setLive] = useState(null)
  const [conn, setConn] = useState('…')
  const [history, setHistory] = useState([]) // [{seq, time, state}] kept on the client so we can look back
  const [viewIdx, setViewIdx] = useState(null)
  const [tab, setTab] = useState('cop')
  const [side, setSide] = useState('brief')
  const [selected, setSelected] = useState(null)
  const [preview, setPreview] = useState(null)
  const [mapMode, setMapMode] = useState('map')
  const [lens, setLens] = useState('commander')
  const [wall, setWall] = useState(false)
  const [sitrep, setSitrep] = useState(false)
  const [scenarios, setScenarios] = useState([])
  const [scenarioId, setScenarioId] = useState('')
  const [speed, setSpeed] = useState(20)
  const [status, setStatus] = useState(null)
  const [briefingTick, setBriefingTick] = useState(0) // bumps when the AI finished a briefing (/live reason "briefing")
  const [toasts, toast] = useToasts()
  const lastReason = useRef('')

  useEffect(() => connectLive((msg) => {
    lastReason.current = msg.reason
    const s = msg.state
    setLive(s)
    if (msg.reason === 'reset') {
      setHistory([]); setViewIdx(null); setSelected(null); setPreview(null)
      // the city may have changed (the 3D simulator switches to the earthquake): follow the server
      get('/scenarios').then((l) => { setScenarios(l); const a = l.find((x) => x.active); if (a) setScenarioId(a.scenario_id) }).catch(() => {})
      return
    }
    if (msg.reason === 'briefing') { setBriefingTick((t) => t + 1); return }
    const seq = s.timeline.length ? s.timeline[s.timeline.length - 1].seq : 0
    setHistory((h) => (h.length && h[h.length - 1].seq === seq ? [...h.slice(0, -1), { seq, time: s.generated_at, state: s }] : [...h, { seq, time: s.generated_at, state: s }]))
    if (msg.reason.startsWith('event:') && s.events.length) {
      const id = msg.reason.slice(6), ev = s.events.find((e) => e.id === id)
      if (ev && ev.risk?.score >= 75) toast(`דיווח קריטי ${id}: ${ev.title}`, 'critical')
      if (ev && (ev.confidence?.flags || []).includes('suspected_disinformation')) toast(`${id}: חשד למידע מזויף`, 'warning')
    }
  }, setConn), []) // eslint-disable-line

  useEffect(() => {
    get('/scenarios').then((l) => { setScenarios(l); setScenarioId(l.find((x) => x.active)?.scenario_id || l[0]?.scenario_id || '') }).catch(() => {})
    const i = setInterval(() => get('/scenario/status').then(setStatus).catch(() => {}), 1500)
    return () => clearInterval(i)
  }, [])

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { setSelected(null); setPreview(null) } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  const start = async () => {
    try { await post(`/scenario/start?speed=${speed}${scenarioId ? `&scenario_id=${encodeURIComponent(scenarioId)}` : ''}`) } catch (e) { toast(e.message, 'warning') }
  }
  const reset = async () => { try { await post('/scenario/reset') } catch (e) { toast(e.message, 'warning') } }
  const travel = (i) => setViewIdx(i >= history.length - 1 ? null : i)

  if (!live) {
    return (
      <div className="login"><div className="login-card">
        <div className="brand" style={{ marginBottom: 10 }}><div className="logo" /><b>Cloud-9</b><span className="badge-sim">סימולציה</span></div>
        <h1>מתחבר לשרת…</h1>
        <div className="dim" style={{ marginTop: 8 }}>{API}/live · {conn}</div>
        <div className="dim" style={{ marginTop: 12, fontSize: 12.5 }}>השרת לא רץ? מתיקיית השורש: <code>./dev.sh</code></div>
      </div></div>
    )
  }

  const historic = viewIdx != null && history[viewIdx]
  const state = historic ? history[viewIdx].state : live
  const inc = state.incidents.find((i) => i.id === selected)
  const selectEvent = (id) => { const e = state.events.find((x) => x.id === id); if (e?.incident_id) { setTab('cop'); setSelected(e.incident_id) } }

  return (
    <div className={`app ${wall ? 'wall' : ''}`}>
      <header className="header">
        <div className="brand"><div className="logo" /><b>Cloud-9 · מרכז שליטה מאוחד</b><span className="badge-sim">סימולציה</span></div>
        <div className="tabs">
          {[['cop', 'תמונת מצב'], ['ba', 'לפני / אחרי'], ['rt', 'אימות מידע']].map(([k, v]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{v}</button>)}
        </div>
        <div className="spacer" />
        <select className="select" value={lens} onChange={(e) => setLens(e.target.value)} title="אותו מצב, עדשה אחרת">
          {Object.entries(LENSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className="btn" onClick={() => window.open('/simulator.html', 'cloud9-simulator')} title="סימולטור תלת-ממדי: רעידת אדמה בבאר שבע, הדיווחים נשלחים לכאן בזמן אמת">🌍 סימולטור</button>
        <button className="btn" onClick={() => window.open(`${API}/simulations/`, 'cloud9-attacks')} title="מתקפות סייבר מדומות ששולחות דיווח SOC">🛰 סייבר</button>
        <button className="btn" onClick={() => setSitrep(true)} disabled={!live.events.length}>SITREP</button>
        <button className={`btn ${wall ? 'on' : ''}`} onClick={() => { setWall(!wall); if (!wall) document.documentElement.requestFullscreen?.().catch(() => {}) }} title="מסך קיר">⛶</button>
        <div className="clock">
          <span className={`live-dot ${conn !== 'live' ? 'off' : ''}`} title={conn === 'live' ? 'מחובר ל-/live' : 'מנותק'} />
          <span className="t">{clock(state.generated_at)}</span>
          {status && <span className="dim" style={{ fontSize: 11 }}>{status.sent}/{status.total}{status.running ? ' ▸' : ''}</span>}
        </div>
        <div className="ctrl">
          {scenarios.length > 1 && <select className="select" value={scenarioId} onChange={(e) => setScenarioId(e.target.value)}>{scenarios.map((s) => <option key={s.scenario_id} value={s.scenario_id}>{s.title}</option>)}</select>}
          <select className="select" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} title="מהירות">{[0, 5, 10, 20, 60].map((s) => <option key={s} value={s}>{s === 0 ? 'הכול מיד' : `×${s}`}</option>)}</select>
          <button className="btn primary" onClick={start} title="איפוס והזרמת התרחיש">▶ תרחיש</button>
          <button className="btn" onClick={reset} title="איפוס">↺</button>
        </div>
      </header>

      <div>{/* one grid row (.app rows: header, this, main, timeline) */}
        <Headline state={state} onOpen={(id) => { setTab('cop'); setSelected(id) }} />
        <UnderAttackBar state={state} onSelect={selectEvent} />
      </div>

      {tab === 'cop' && (
        <div className="main">
          <aside className="side side-right"><IncidentList state={state} selected={selected} onSelect={(id) => { setSelected(id); setPreview(null) }} lens={lens} /></aside>
          <section className="center">
            {historic && <div className="history-banner">⏪ מצב היסטורי · {clock(state.generated_at)} – מה ידענו אז <button className="btn sm" onClick={() => setViewIdx(null)}>חזרה לזמן אמת</button></div>}
            <div className="map-tools">
              <button className={`btn sm ${mapMode === 'map' ? 'on' : ''}`} onClick={() => setMapMode('map')}>🗺 מפה</button>
              <button className={`btn sm ${mapMode === 'graph' ? 'on' : ''}`} onClick={() => setMapMode('graph')}>🕸 גרף תלויות</button>
              {preview && !preview.noImpact && <span className="chip good" style={{ alignSelf: 'center' }}>תצוגה מקדימה: {preview.title}</span>}
            </div>
            <CityMap state={state} preview={preview} mode={mapMode} selectedIncident={selected} onSelectEvent={selectEvent} />
            <div className="map-legend">
              <span>● דיווח (צבע = ציון)</span><span>▢ שירות</span><span>◆ משאב</span>
              <span style={{ color: 'var(--crit)' }}>- - - התפשטות צפויה</span><span style={{ color: 'var(--violet)' }}>··· קישור בין דיווחים</span>
            </div>
            {inc && <IncidentPanel inc={inc} state={state} lens={lens} historic={!!historic} onClose={() => { setSelected(null); setPreview(null) }} onPreview={setPreview} preview={preview} toast={toast} />}
          </section>
          <aside className="side side-left">
            <div className="seg">
              <button className={side === 'brief' ? 'on' : ''} onClick={() => setSide('brief')}>🤖 תדריך AI</button>
              <button className={side === 'tasks' ? 'on' : ''} onClick={() => setSide('tasks')}>☑ משימות ומשאבים {state.summary.unassigned_critical_tasks > 0 && <span className="chip hot" style={{ marginInlineStart: 4 }}>{state.summary.unassigned_critical_tasks}</span>}</button>
            </div>
            {side === 'brief'
              ? <><Briefing state={live} tick={briefingTick} onSelectEvent={selectEvent} toast={toast} /><AskBox state={live} onSelectEvent={selectEvent} /></>
              : <Tasks state={state} toast={toast} lens={lens} historic={!!historic} />}
          </aside>
        </div>
      )}
      {tab === 'ba' && <div style={{ minHeight: 0 }}><BeforeAfter state={state} /></div>}
      {tab === 'rt' && <div style={{ minHeight: 0 }}><Verification state={live} toast={toast} /></div>}

      <Timeline state={state} live={live} history={history} viewSeq={historic ? history[viewIdx].seq : null} onTravel={travel} />
      {sitrep && <SitrepModal state={live} onClose={() => setSitrep(false)} />}
      <div className="toast">{toasts.map((t) => <div key={t.id} className={t.level}>{t.text}</div>)}</div>
    </div>
  )
}
