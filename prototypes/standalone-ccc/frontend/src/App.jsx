import { useCallback, useEffect, useRef, useState } from 'react'
import { api, connectWS, getToken, setToken } from './api'
import { LEVEL, fmtEta } from './util'
import CityMap from './components/CityMap'
import IncidentPanel from './components/IncidentPanel'
import { Assistant, IncidentList, Tasks, Timeline } from './components/Panels'
import { AuditView, BeforeAfter, RedTeam, ReportModal, ScenarioModal } from './components/Views'

const ROLE_HINT = { commander: 'כל ההרשאות', mayor: 'תמונה מסכמת + דוחות', police: 'תנועה ושטח', fire: 'הצלה ובריאות', it: 'סייבר ויומן ביקורת', observer: 'צפייה בלבד' }

function Login({ onLogin }) {
  const [err, setErr] = useState(null)
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const demo = async (role) => {
    try { const r = await api('/api/auth/demo-login', { method: 'POST', body: { role } }); onLogin(r) } catch (e) { setErr(e.message) }
  }
  const login = async (e) => {
    e.preventDefault()
    try { const r = await api('/api/auth/login', { method: 'POST', body: { username: u, password: p } }); onLogin(r) } catch (er) { setErr(er.message) }
  }
  const roles = { commander: 'מנהל אירוע', mayor: 'ראש העיר', police: 'משטרה', fire: 'כיבוי והצלה', it: 'IT וסייבר', observer: 'צופה' }
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand" style={{ marginBottom: 10 }}><div className="logo" /><span className="badge-sim">סימולציה</span></div>
        <h1>מרכז שליטה מאוחד לחירום</h1>
        <div className="dim">רמת-אופק (עיר בדיונית) · Common Operational Picture</div>
        <div className="roles">
          {Object.entries(roles).map(([k, v]) => <button key={k} onClick={() => demo(k)}><b>{v}</b><small>{ROLE_HINT[k]}</small></button>)}
        </div>
        <form onSubmit={login} style={{ display: 'flex', gap: 6 }}>
          <input className="select" style={{ flex: 1 }} placeholder="משתמש" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" />
          <input className="select" style={{ flex: 1 }} type="password" placeholder="סיסמה" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" />
          <button className="btn">כניסה</button>
        </form>
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  )
}

function Headline({ state, onOpen }) {
  const h = state.headline
  const c = h.countdown
  const col = LEVEL[h.level]?.color || 'var(--ok)'
  return (
    <div className={`headline ${h.level}`} style={{ '--lvl': col }}>
      <div className="lvl-chip"><small>רמת מצב</small><span>{h.level_he}</span></div>
      <div className="hl-title">
        <h1>{h.title}</h1>
        <p>הצעד הבא: <b>{h.next_step}</b></p>
      </div>
      {c ? (
        <div className={`countdown ${c.eta_min <= 10 ? 'urgent' : ''}`}>
          <div className="v">{fmtEta(c.eta_min)}</div>
          <div className="l">עד פגיעה צפויה ב<b>{c.asset_name}</b> ({Math.round(c.prob * 100)}%)</div>
        </div>
      ) : <div className="countdown"><div className="v" style={{ color: 'var(--ok)' }}>—</div><div className="l">אין צפי להתפשטות</div></div>}
      {h.incident_id && <button className="btn primary" style={{ position: 'relative' }} onClick={() => onOpen(h.incident_id)}>פתח החלטה ←</button>}
    </div>
  )
}

export default function App() {
  const [user, setUser] = useState(null)
  const [health, setHealth] = useState(null)
  const [city, setCity] = useState(null)
  const [live, setLive] = useState(null)
  const [conn, setConn] = useState('…')
  const [hist, setHist] = useState(null)
  const [viewMinute, setViewMinute] = useState(null)
  const [tab, setTab] = useState('cop')
  const [side, setSide] = useState('ai')
  const [selected, setSelected] = useState(null)
  const [preview, setPreview] = useState(null)
  const [mapMode, setMapMode] = useState('map')
  const [lens, setLens] = useState('commander')
  const [wall, setWall] = useState(false)
  const [modal, setModal] = useState(null)
  const [toasts, setToasts] = useState([])
  const seen = useRef(new Set())

  const toast = useCallback((text, level = 'info') => {
    const id = Math.random()
    setToasts((t) => [...t.slice(-3), { id, text, level }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200)
  }, [])

  useEffect(() => { api('/api/health').then(setHealth).catch(() => {}) }, [])
  useEffect(() => {
    if (!getToken()) return
    api('/api/me').then((u) => setUser(u)).catch(() => setToken(null))
  }, [])
  useEffect(() => {
    if (!user) return
    setLens(['mayor', 'police', 'fire', 'it'].includes(user.role) ? user.role : 'commander')
    api('/api/city').then(setCity)
    return connectWS(setLive, (s) => { setConn(s); if (s === 'auth') { setToken(null); setUser(null) } })
  }, [user])

  // alerts → toasts (only new ones)
  useEffect(() => {
    if (!live) return
    if (live.sim.t === 0) seen.current = new Set()
    live.alerts.forEach((a) => {
      if (!seen.current.has(a.id)) {
        seen.current.add(a.id)
        if (live.sim.t > 0 && seen.current.size > 0) toast(`${a.title}: ${a.text}`, a.level)
      }
    })
  }, [live, toast])

  const travel = async (m) => {
    if (!live) return
    if (m >= Math.floor(live.sim.t / 60)) { setViewMinute(null); setHist(null); return }
    setViewMinute(m)
    try { setHist(await api(`/api/state/at?minute=${m}`)) } catch { /* ignore */ }
  }

  const control = async (action, speed) => {
    try { await api('/api/sim/control', { method: 'POST', body: { action, speed } }) } catch (e) { toast(e.message, 'warning') }
    if (action === 'reset') { setSelected(null); setPreview(null); setViewMinute(null); setHist(null) }
  }

  // keyboard: space = play/pause, Esc = close drawer
  useEffect(() => {
    const k = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if (e.code === 'Space' && live && user?.perms.includes('control')) { e.preventDefault(); control(live.sim.running ? 'pause' : 'play') }
      if (e.key === 'Escape') { setSelected(null); setPreview(null) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  if (!user) return <Login onLogin={(r) => { setToken(r.token); setUser(r.user) }} />
  if (!live || !city) return <div className="login"><div className="dim">מתחבר למרכז השליטה…</div></div>

  const state = hist || live
  const historic = !!hist
  const inc = state.incidents.find((i) => i.id === selected)
  const canCtl = user.perms.includes('control')

  return (
    <div className={`app ${wall ? 'wall' : ''}`}>
      <header className="header">
        <div className="brand"><div className="logo" /><b>מרכז שליטה מאוחד · {city.name}</b><span className="badge-sim">סימולציה</span></div>
        <div className="tabs">
          {[['cop', 'תמונת מצב'], ['ba', 'לפני / אחרי'], ['rt', 'Red Team'], ['audit', 'יומן ביקורת']].map(([k, v]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{v}</button>)}
        </div>
        <div className="spacer" />
        <select className="select" value={lens} onChange={(e) => setLens(e.target.value)} title="תצוגה לפי תפקיד – אותו COP, עדשה אחרת">
          {Object.entries({ commander: 'עדשה: מנהל אירוע', mayor: 'עדשה: ראש העיר', police: 'עדשה: משטרה', fire: 'עדשה: כיבוי והצלה', it: 'עדשה: IT וסייבר' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {user.perms.includes('report') && <><button className="btn" onClick={() => setModal('sitrep')}>SITREP</button><button className="btn" onClick={() => setModal('aar')}>AAR</button></>}
        {canCtl && <button className="btn" onClick={() => setModal('scenario')} title="מחולל תרחישים והזרקה ידנית">🎬</button>}
        <button className={`btn ${wall ? 'on' : ''}`} onClick={() => { setWall(!wall); if (!wall) document.documentElement.requestFullscreen?.().catch(() => {}) }} title="מצב מסך קיר">⛶</button>
        <div className="clock">
          <span className={`live-dot ${conn !== 'live' ? 'off' : ''}`} title={conn} />
          <span className="t">{state.sim.clock}</span>
          <span className="dim" style={{ fontSize: 11 }}>×{live.sim.speed}</span>
        </div>
        {canCtl && (
          <div className="ctrl">
            <button className="btn primary" onClick={() => control(live.sim.running ? 'pause' : 'play')} style={{ minWidth: 40 }}>{live.sim.running ? '❚❚' : '▶'}</button>
            <select className="select" value={live.sim.speed} onChange={(e) => control('speed', Number(e.target.value))}>{[1, 5, 10, 20, 40, 60].map((s) => <option key={s} value={s}>×{s}</option>)}</select>
            <button className="btn" onClick={() => control('reset')} title="איפוס">↺</button>
          </div>
        )}
        <button className="btn ghost sm" onClick={() => { setToken(null); setUser(null) }} title="התנתקות">{user.role_name} ⎋</button>
      </header>

      <Headline state={state} onOpen={(id) => { setTab('cop'); setSelected(id) }} />

      {tab === 'cop' && (
        <div className="main">
          <aside className="side side-right"><IncidentList state={state} city={city} selected={selected} onSelect={(id) => { setSelected(id); setPreview(null) }} lens={lens} /></aside>
          <section className="center">
            {historic && <div className="history-banner">⏪ מצב היסטורי · {state.sim.clock} – מה ידענו אז <button className="btn sm" onClick={() => travel(9999)}>חזרה לזמן אמת</button></div>}
            <div className="map-tools">
              <button className={`btn sm ${mapMode === 'map' ? 'on' : ''}`} onClick={() => setMapMode('map')}>🗺 מפה</button>
              <button className={`btn sm ${mapMode === 'graph' ? 'on' : ''}`} onClick={() => setMapMode('graph')}>🕸 גרף תלויות</button>
              {preview && <span className="chip good" style={{ alignSelf: 'center' }}>תצוגה מקדימה: {preview.option_title}</span>}
            </div>
            <CityMap city={city} state={state} preview={preview} mode={mapMode} selected={selected} onSelectIncident={(id) => setSelected(id)} />
            <div className="map-legend">
              <span><i style={{ background: 'var(--crit)' }} />מושבת / נפרץ</span><span><i style={{ background: 'var(--high)' }} />פגוע חלקית</span><span><i style={{ background: 'var(--ok)' }} />תקין</span>
              <span style={{ color: 'var(--crit)' }}>- - - התפשטות צפויה</span><span>✂ קשר נותק בהחלטה</span>
            </div>
            {inc && <IncidentPanel inc={inc} state={state} city={city} user={user} lens={lens} historic={historic} onClose={() => { setSelected(null); setPreview(null) }} onPreview={setPreview} preview={preview} toast={toast} />}
          </section>
          <aside className="side side-left">
            <div className="seg">
              <button className={side === 'ai' ? 'on' : ''} onClick={() => setSide('ai')}>🤖 עוזר המפקד</button>
              <button className={side === 'tasks' ? 'on' : ''} onClick={() => setSide('tasks')}>☑ משימות ומשאבים {state.metrics.cop.unassigned_critical > 0 && <span className="chip hot" style={{ marginInlineStart: 4 }}>{state.metrics.cop.unassigned_critical}</span>}</button>
            </div>
            {side === 'ai' ? <Assistant user={user} health={health} toast={toast} /> : <Tasks state={state} user={user} toast={toast} lens={lens} historic={historic} />}
          </aside>
        </div>
      )}
      {tab === 'ba' && <div style={{ minHeight: 0 }}><BeforeAfter state={state} city={city} /></div>}
      {tab === 'rt' && <div style={{ minHeight: 0 }}><RedTeam state={live} user={user} toast={toast} /></div>}
      {tab === 'audit' && <div style={{ minHeight: 0 }}><AuditView user={user} /></div>}

      <Timeline state={state} liveState={live} viewMinute={viewMinute} onTravel={travel} />

      {modal === 'sitrep' && <ReportModal kind="sitrep" onClose={() => setModal(null)} />}
      {modal === 'aar' && <ReportModal kind="aar" onClose={() => setModal(null)} />}
      {modal === 'scenario' && <ScenarioModal city={city} onClose={() => setModal(null)} toast={toast} />}
      <div className="toast">{toasts.map((t) => <div key={t.id} className={t.level}>{t.text}</div>)}</div>
    </div>
  )
}
