import { useCallback, useEffect, useRef, useState } from 'react'
import { API, connectLive, get, post } from './api'
import { useBriefing, useToasts } from './hooks'
import { clock, eventLevel, incidentLevel, rankedIncidents, thousands, worldClockText } from './util'
import ArrivalPrompt from './components/ArrivalPrompt'
import Compare from './components/Compare'
import Copilot from './components/Copilot'
import Debrief from './components/Debrief'
import DecisionCard from './components/DecisionCard'
import DemoBar from './components/DemoBar'
import DependencyGraph from './components/DependencyGraph'
import FlowRail from './components/FlowRail'
import Inbox from './components/Inbox'
import MapCanvas from './components/MapCanvas'
import ModelsPanel from './components/ModelsPanel'
import Sitrep from './components/Sitrep'
import { Icon } from './components/icons'

const WIDE = '(min-width: 1181px)'

// Development without a server (AGENTS.md rule 6): ?state=<url of a state JSON> shows that state, frozen.
// The buttons still call the server, if there is one.
const FIXTURE = new URLSearchParams(location.search).get('state')
// The demo controls (scenario, speed, start, reset, 3D, drills) stand in for the real world: they are not part of
// the product, so they are hidden. ?demo in the address shows them; Ctrl+Shift+D (⌘⇧D) shows or hides them.
const DEMO_AT_START = new URLSearchParams(location.search).has('demo')
function loadFixture(setState, setConn, setClockOffset) {
  fetch(FIXTURE).then((r) => r.json()).then((s) => {
    setState(s); setConn('fixture')
    if (s.server_ms) setClockOffset(s.server_ms - Date.now())
  }).catch((e) => { console.error('state file', FIXTURE, e); setConn('offline') })
  return undefined
}
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const m = window.matchMedia(WIDE)
    const f = () => setWide(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  return wide
}

// The console: the city map is the screen. The card shows one incident at a time, from the report to
// the unit in the field; by default the most urgent one, and it follows as the picture changes.
export default function App() {
  const [state, setState] = useState(null)
  const [conn, setConn] = useState('connecting')
  const [follow, setFollow] = useState(true)
  const [selected, setSelected] = useState(null)
  const [unitId, setUnitId] = useState(null)
  const [sheet, setSheet] = useState(null)
  const [fresh, setFresh] = useState(null)
  const [sitrep, setSitrep] = useState(false)
  const [graph, setGraph] = useState(false)          // the dependency graph over the map
  const [models, setModels] = useState(false)        // the models and how far to trust them, over the map
  const [debrief, setDebrief] = useState(false)      // the debrief of the run (תחקיר), over the map
  const [compare, setCompare] = useState(null)       // A (the card) against B: B's incident id, '' = the next most urgent
  const [newcomer, setNewcomer] = useState(null)     // a new urgent suspicion while you handle another incident
  const seenIncidents = useRef(null)
  const [demo, setDemo] = useState(DEMO_AT_START)
  useEffect(() => {
    const k = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyD') { e.preventDefault(); setDemo((d) => !d) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
  const [scenarios, setScenarios] = useState([])
  const [scenarioId, setScenarioId] = useState('')
  const [speed, setSpeed] = useState(20)
  const [status, setStatus] = useState(null)
  const [briefingTick, setBriefingTick] = useState(0)
  const [clockOffset, setClockOffset] = useState(0)   // server clock - this clock: units move in step with the server
  const [toasts, toast] = useToasts()
  const selectedEvents = useRef([])
  const freshKey = useRef(0)
  const wide = useWide()

  const loadScenarios = useCallback(() => get('/scenarios').then((l) => {
    setScenarios(l)
    const active = l.find((x) => x.active)
    setScenarioId((cur) => active?.scenario_id || cur || l[0]?.scenario_id || '')
  }).catch(() => {}), [])

  useEffect(() => (FIXTURE ? loadFixture(setState, setConn, setClockOffset) : connectLive((msg) => {
    const s = msg.state
    setState(s)
    if (s.server_ms) setClockOffset(s.server_ms - Date.now())
    if (msg.reason === 'reset') {
      setSelected(null); setFollow(true); setSheet(null)
      loadScenarios() // the 3D simulator may have switched the city
      return
    }
    if (msg.reason === 'briefing') { setBriefingTick((t) => t + 1); return }
    if (msg.reason.startsWith('event:')) {
      const id = msg.reason.slice(6)
      setFresh({ key: ++freshKey.current, ids: [id] })
      const ev = s.events.find((e) => e.id === id)
      if (ev && eventLevel(ev) === 'critical') toast(`דיווח קריטי: ${ev.title}`, 'critical')
    } else if (msg.reason === 'scenario:loaded') {
      setFresh({ key: ++freshKey.current, ids: s.events.map((e) => e.id) })
    } else if (msg.reason.startsWith('field:')) {
      const r = (s.field_reports || []).find((x) => x.id === msg.reason.slice(6))
      if (r?.status === 'applied' && r.classification?.phase === 'en_route') toast(`הודעת קשר: ${r.classification.unit} בדרך (ה-AI והכללים הסכימו)`, 'info')
      else if (r?.status === 'needs_review') toast(r.classification?.agreement === 'ai_only'
        ? `הודעת קשר: ה-AI חושב ש${r.classification.unit} ${r.classification.phase === 'arrived' ? 'הגיעה' : 'בדרך'}. מחכה לאישורך ב"מה מחכה לך"`
        : 'הודעת קשר שלא סווגה: מחכה לך ב"מה מחכה לך"', 'warn')
    }
  }, setConn)), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadScenarios()
    const i = setInterval(() => get('/scenario/status').then(setStatus).catch(() => {}), 1500)
    return () => clearInterval(i)
  }, [loadScenarios])

  const { briefing, error: briefingError } = useBriefing(state, briefingTick)

  // the incident on the card: the one the commander picked (followed through merges), else the most urgent
  const ranked = state ? rankedIncidents(state) : []
  let inc = null
  if (state && !follow && selected) {
    inc = state.incidents.find((i) => i.id === selected)
      || state.incidents.find((i) => i.event_ids.some((x) => selectedEvents.current.includes(x))) || null
  }
  if (state && !inc) inc = ranked[0] || null
  useEffect(() => {
    if (inc) selectedEvents.current = inc.event_ids
    else setUnitId(null)
  }, [inc?.id, inc?.event_ids.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // a new critical or high incident appears while the card shows another: say so on the same screen
  const incidentIds = state ? state.incidents.map((i) => i.id).join(',') : ''
  useEffect(() => {
    if (!state) return
    const ids = state.incidents.map((i) => i.id)
    if (seenIncidents.current === null) { seenIncidents.current = new Set(ids); return }
    const events = Object.fromEntries(state.events.map((e) => [e.id, e]))
    const fresh = state.incidents.filter((i) => !seenIncidents.current.has(i.id))
    ids.forEach((id) => seenIncidents.current.add(id))
    const hot = fresh.filter((i) => ['critical', 'high'].includes(incidentLevel(i, events))).sort((x, y) => y.score - x.score)[0]
    if (hot) setNewcomer(hot.id)
  }, [incidentIds]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!state) {
    return (
      <main className="connect">
        <div className="connect__card glass">
          <span className="brand__mark" style={{ margin: '0 auto' }} aria-hidden="true" />
          <h1>מתחבר לשרת…</h1>
          <p>{API}/live</p>
          <p className="muted">השרת לא רץ? מתיקיית הפרויקט: <code>./dev.sh</code></p>
        </div>
      </main>
    )
  }

  const pick = (eventId) => {
    const e = state.events.find((x) => x.id === eventId)
    if (!e?.incident_id) return
    setSelected(e.incident_id); setFollow(false)
  }
  const rank = { index: inc ? ranked.findIndex((i) => i.id === inc.id) : -1, total: ranked.length }
  const step = (d) => { const n = ranked[rank.index + d]; if (n) { setSelected(n.id); setFollow(false) } }
  const simDriven = scenarios.find((s) => s.scenario_id === scenarioId)?.driven_by === 'simulator'
  const start = async () => {
    // the missile salvo has no written reports: the 3D simulator writes them from what happens in it
    if (simDriven) { window.open('/simulator.html', 'cloud9-simulator'); return }
    try { await post(`/scenario/start?speed=${speed}${scenarioId ? `&scenario_id=${encodeURIComponent(scenarioId)}` : ''}`) } catch (e) { toast(e.message, 'warn') }
  }
  const reset = async () => { try { await post('/scenario/reset') } catch (e) { toast(e.message, 'warn') } }

  return (
    <div className="console">
      <header className="hud">
        <div className="brand glass">
          <span className="brand__mark" aria-hidden="true" />
          <b className="brand__name">Cloud-9</b>
          <span className="brand__city">{state.city?.name || ''}</span>
          <span className="simtag">סימולציה</span>
          <span className="grow" />
          <span className={`brand__live${conn === 'live' ? ' is-on' : ''}`}><i />{conn === 'live' ? 'חי' : conn === 'fixture' ? 'קובץ מצב' : 'מתחבר'}</span>
          <WorldClock state={state} />
          <button type="button" className="modelchip" onClick={() => { setModels((v) => !v); setGraph(false) }} aria-pressed={models}
            title="אילו מודלים רצים, איך נבדקו, ומה טעו מאז ההפעלה">
            AI מקומי · {state.models?.llm?.model || state.assistant?.model || 'כבוי'}
          </button>
          <button type="button" className="iconbtn" onClick={() => setSitrep(true)} disabled={!state.events.length}
            title="דוח מצב לראש העיר (הדפסה או PDF)" aria-label="דוח מצב"><Icon name="doc" /></button>
          <button type="button" className="modelchip" onClick={() => { setDebrief((v) => !v); setModels(false); setGraph(false); setCompare(null) }}
            aria-pressed={debrief} disabled={!state.events.length} title="תחקיר: מה קרה מתי, וכמה מהר הגבנו">תחקיר</button>
        </div>
        <Copilot state={state} briefing={briefing} error={briefingError} />
        <Continuity state={state} onOpen={() => { setGraph(true); setModels(false) }} />
        {demo && (
          <DemoBar state={state} scenarios={scenarios} scenarioId={scenarioId} setScenarioId={setScenarioId} simDriven={simDriven} speed={speed} setSpeed={setSpeed}
            status={status} onStart={start} onReset={reset} onSitrep={() => setSitrep(true)} toast={toast} />
        )}
      </header>

      <div className="mapwrap">
        <MapCanvas state={state} incident={inc} unitId={unitId} fresh={fresh} wide={wide} onPick={pick} clockOffset={clockOffset}
          graphOpen={graph} onGraph={() => { setGraph((g) => !g); setModels(false) }} />
        {graph && <DependencyGraph state={state} focus={inc} onPick={pick} onClose={() => setGraph(false)} />}
        {debrief && <Debrief state={state} incidentId={inc?.id} onPick={(id) => { setSelected(id); setFollow(false); setDebrief(false) }} onClose={() => setDebrief(false)} />}
        {models && <ModelsPanel state={state} onPick={(id) => { pick(id); setModels(false) }} onClose={() => setModels(false)} />}
        {compare !== null && inc && (
          <Compare state={state} a={inc}
            b={state.incidents.find((i) => i.id === compare && i.id !== inc.id) || ranked.find((i) => i.id !== inc.id) || null}
            setB={(i) => setCompare(i?.id || '')} onPick={pick} onClose={() => setCompare(null)} />
        )}
      </div>

      <Inbox state={state} current={inc?.id} clockOffset={clockOffset} onPick={pick} toast={toast}
        onOpenIncident={(id) => { setSelected(id); setFollow(false) }} />
      <ArrivalPrompt state={state} onPick={pick} toast={toast} />

      <FlowRail state={state} fresh={fresh} open={sheet} setOpen={setSheet} current={inc?.id} onPick={pick} toast={toast} />

      <DecisionCard state={state} inc={inc} rank={rank} follow={follow || !selected} onFollow={() => { setFollow(true); setSelected(null) }}
        onStep={step} onPick={pick} onUnit={setUnitId} onStart={demo ? start : null} toast={toast} clockOffset={clockOffset}
        newcomer={newcomer && inc && newcomer !== inc.id ? state.incidents.find((i) => i.id === newcomer) || null : null}
        onCompare={(id) => { setCompare(id || ''); setGraph(false); setModels(false) }}
        onSwitch={(i) => { setSelected(i.id); setFollow(false); setNewcomer(null) }} onDismissNew={() => setNewcomer(null)} />

      {sitrep && <Sitrep state={state} onClose={() => setSitrep(false)} />}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast toast--${t.tone}`}>{t.text}</div>)}
      </div>
    </div>
  )
}

// Functional continuity, the goal above everything: what still works, who is without power or water, what the
// forecast expects to fail next (state.continuity). A click opens the dependency graph.
function Continuity({ state, onOpen }) {
  const c = state.continuity
  if (!c?.services) return null
  const s = c.services
  const hit = (s.down || 0) + (s.degraded || 0)
  return (
    <button type="button" className={`continuity${hit ? ' is-hit' : s.at_risk ? ' is-risk' : ''}`} onClick={onOpen}
      title="רציפות תפקודית: כמה שירותים בעיר עובדים, מי בלי חשמל או מים, ומה ה-ML צופה שייפגע הבא. לחיצה: גרף התלויות">
      <span className="continuity__label">רציפות תפקודית</span>
      <b className="num">{s.ok}/{s.total}</b>
      {c.without_power > 0 && <span>{thousands(c.without_power)} בלי חשמל</span>}
      {c.without_water > 0 && <span>{thousands(c.without_water)} בלי מים</span>}
      {c.next && <span className="continuity__next">הבא: {c.next.name} · {c.next.within_minutes} דק׳</span>}
    </button>
  )
}

// The world's time: the time of the last report, moving on as the world runs (state.clock), not a frozen stamp.
function WorldClock({ state }) {
  return <b className="brand__clock num" title="שעת המידע האחרון שהתקבל (דיווח, קשר או מיקום של יחידה)">{worldClockText(state)}</b>
}
