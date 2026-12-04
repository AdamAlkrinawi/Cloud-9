import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { API, connectLive, get, post } from './api'
import { useBriefing, useToasts } from './hooks'
import { clock, eventLevel, incidentLevel, incidentTitle, minutesSince, rankedIncidents, thousands, worldClockText } from './util'
import { cyberView, isCyberEvent } from './cyber'
import { ArrivalList } from './components/ArrivalPrompt'
import Compare from './components/Compare'
import AiSuggestions from './components/AiSuggestions'
import Copilot from './components/Copilot'
import DomePanel from './components/DomePanel'
import DemoTour from './components/DemoTour'
import { rememberModel } from './tourScript'
import CyberPanel from './components/CyberPanel'
import Debrief from './components/Debrief'
import DecisionCard from './components/DecisionCard'
import DemoBar from './components/DemoBar'
import DependencyGraph from './components/DependencyGraph'
import Dock, { DOCK } from './components/Dock'
import FlowRail from './components/FlowRail'
import MapCanvas, { LEVELS } from './components/MapCanvas'
import ModelsPanel from './components/ModelsPanel'
import FullMapPanel from './components/FullMapPanel'
import InfraPanel from './components/InfraPanel'
import Inbox, { waitingCount } from './components/Inbox'
import { UnitLine } from './components/OpsPanel'
import LiveClock from './components/LiveClock'
import ReportModal, { emptyDraft } from './components/ReportModal'
import ReportsPanel from './components/ReportsPanel'
import SideNav from './components/SideNav'
import SideStack, { Floating } from './components/SideStack'
import Sitrep from './components/Sitrep'
import UnitsPanel from './components/UnitsPanel'
import { Icon } from './components/icons'

const WIDE = '(min-width: 1181px)'
// the side dock opens on the reports by itself on a screen wide enough for it next to the map; after that it stays
// as the commander left it (this browser only)
const DOCK_KEY = 'cloud9.dock.v2'
function initialDock() {
  const asked = new URLSearchParams(location.search).get('dock')        // ?dock=cyber opens that view (a link to it)
  if (asked !== null) return DOCK[asked] ? asked : null
  try { const v = localStorage.getItem(DOCK_KEY); if (v !== null) return DOCK[v] ? v : null } catch { /* private mode */ }
  return 'inbox'
}

// Development without a server (AGENTS.md rule 6): ?state=<url of a state JSON> shows that state, frozen.
// The buttons still call the server, if there is one.
const FIXTURE = new URLSearchParams(location.search).get('state')
// The demo controls (scenario, speed, start, reset, 3D, drills) stand in for the real world: they are not part of
// the product, so they are hidden. ?demo in the address shows them; Ctrl+Shift+D (⌘⇧D) shows or hides them.
const DEMO_AT_START = new URLSearchParams(location.search).has('demo')
const OPEN_AT_START = new URLSearchParams(location.search).get('incident')   // ?incident=INC-Q2 opens that incident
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
  // the side dock next to the map: reports, cyber, dependency graph, infrastructure, units or the AI (null = closed)
  const [dock, setDockRaw] = useState(initialDock)
  const setDock = (v) => setDockRaw((cur) => {
    const next = typeof v === 'function' ? v(cur) : v
    try { localStorage.setItem(DOCK_KEY, next || '') } catch { /* private mode */ }
    return next
  })
  const toggleDock = (key) => setDock((cur) => (cur === key ? null : key))
  const [dismissed, setDismissed] = useState([])            // arrival pop-ups closed for now (still in the inbox)
  const [aiNote, setAiNote] = useState(null)                // what the AI said about the incident a click took you to
  const [aiAsk, setAiAsk] = useState(null)                  // a question to ask the AI as soon as its view is open
  const [unitFocus, setUnitFocus] = useState(null)          // a unit picked in "צוותי שטח": the map goes to it
  const [serviceFocus, setServiceFocus] = useState(null)    // a site picked in "תשתיות": the map goes to it
  const [snoozed, setSnoozed] = useState({})                // AI reminders the commander put off: incident -> until (ms)
  const [, setTick] = useState(0)                           // re-check put-off reminders every 15 s
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 15000); return () => clearInterval(t) }, [])
  const [models, setModels] = useState(false)        // the models and how far to trust them, over the map
  const [debrief, setDebrief] = useState(false)      // the debrief of the run (תחקיר), over the map
  // the judges' tour (DemoTour): the system walks itself through a salvo, clicking what a commander would. ?tour starts it
  const [tour, setTour] = useState(() => new URLSearchParams(location.search).has('tour'))
  const modelWasOn = useRef(null)                     // the local model before the tour turned it off
  // the page is closed in the middle of the tour: the model goes back on anyway
  useEffect(() => {
    const back = () => { if (modelWasOn.current) fetch(`${API}/assistant`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{"on":true}' }).catch(() => {}) }
    window.addEventListener('pagehide', back)
    return () => window.removeEventListener('pagehide', back)
  }, [])
  const [compare, setCompare] = useState(null)       // A (the card) against B: B's incident id, '' = the next most urgent
  const [newcomer, setNewcomer] = useState(null)     // a new urgent suspicion while you handle another incident
  const seenIncidents = useRef(null)
  const [demo, setDemo] = useState(DEMO_AT_START)
  // Full map mode: the same map, the whole screen; panels are hidden (not unmounted), so nothing is lost
  const [fullMap, setFullMap] = useState(false)
  const [listCollapsed, setListCollapsed] = useState(false)
  const [levels, setLevels] = useState(LEVELS)            // severity filter for the map and the compact list
  const [flyKey, setFlyKey] = useState(0)                 // re-focus the map even on the incident already shown
  const toggleLevel = (l) => setLevels((cur) => (cur.includes(l) ? cur.filter((x) => x !== l) : LEVELS.filter((x) => x === l || cur.includes(x))))
  // the open incident (its details and the decision) takes the place of "מה מחכה לך" in the side column, so it never
  // covers the map. It opens by itself with the first incident on a wide screen; once the commander goes back to
  // the list, it stays closed until they open an incident again (or the world is reset).
  const [drawer, setDrawerOpen] = useState(false)
  const drawerClosedByUser = useRef(false)
  const setDrawer = (open) => {
    if (!open) drawerClosedByUser.current = true
    setDrawerOpen(open)
  }
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { const v = localStorage.getItem('cloud9.nav'); if (v) return v === 'collapsed' } catch { /* private mode */ }
    return window.innerWidth < 1600
  })
  const toggleNav = () => setNavCollapsed((c) => {
    try { localStorage.setItem('cloud9.nav', c ? 'expanded' : 'collapsed') } catch { /* private mode */ }
    return !c
  })
  // manual report: the form, its draft (kept while the operator picks a place on the map), and pick mode
  const [reportOpen, setReportOpen] = useState(false)
  const [reportDraft, setReportDraft] = useState(null)
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    if (!picking) return undefined
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); setPicking(false) } }   // back to the form
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [picking])
  useEffect(() => {
    if (!drawer || fullMap) return undefined
    const k = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-bg, .rmodal-bg, .menu, .sheet, .pickbar')) return
      setDrawer(false)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [drawer, fullMap])
  useEffect(() => {
    if (!fullMap) return undefined
    const k = (e) => {
      // Escape belongs to whatever is open on top first (report, menus, the question box)
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-bg, .copilot__drop, .menu, .pickbar')) return
      setFullMap(false)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [fullMap])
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
  const [toasts, toast, dismissToast] = useToasts()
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
      setSelected(null); setFollow(true); setSheet(null); setAiNote(null)
      drawerClosedByUser.current = false; setDrawerOpen(false)   // a new world: the card opens again with its first incident
      loadScenarios() // the 3D simulator may have switched the city
      return
    }
    if (msg.reason === 'briefing') { setBriefingTick((t) => t + 1); return }
    if (msg.reason.startsWith('event:')) {
      const id = msg.reason.slice(6)
      setFresh({ key: ++freshKey.current, ids: [id] })      // the map shows it arriving, and the ML feed says what the ML did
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
  // the map's tabs: everything, or only the cyber domain (the rest of the screen stays whole)
  // the map opens on the 3D world (?tab=map or ?tab=cyber opens another tab)
  const [mapTab, setMapTab] = useState(() => new URLSearchParams(location.search).get('tab') || 'world')
  const mapState = useMemo(() => (state && mapTab === 'cyber' ? cyberView(state) : state), [state, mapTab])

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

  // a link to one incident (?incident=...): open it once, as soon as the state has it
  const openedFromLink = useRef(false)
  useEffect(() => {
    if (openedFromLink.current || !OPEN_AT_START || !state?.incidents.some((i) => i.id === OPEN_AT_START)) return
    openedFromLink.current = true
    setSelected(OPEN_AT_START); setFollow(false); setDrawerOpen(true)
  }, [state]) // eslint-disable-line react-hooks/exhaustive-deps

  // the first incident opens the decision card, when there is room for it next to the map
  const hasIncident = Boolean(inc)
  useEffect(() => {
    // with the side dock open the card waits for a click below 1600 px, so the map keeps its room
    const room = window.matchMedia(dock ? '(min-width: 1600px)' : '(min-width: 1280px)').matches
    if (hasIncident && !drawerClosedByUser.current && room) setDrawerOpen(true)
  }, [hasIncident]) // eslint-disable-line react-hooks/exhaustive-deps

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
    setFlyKey((n) => n + 1)            // a click always takes the map (and the 3D world) there, even to the open incident
  }
  const rank = { index: inc ? ranked.findIndex((i) => i.id === inc.id) : -1, total: ranked.length }
  const newcomerInc = newcomer && inc && newcomer !== inc.id ? state.incidents.find((i) => i.id === newcomer) || null : null
  const step = (d) => { const n = ranked[rank.index + d]; if (n) { setSelected(n.id); setFollow(false) } }
  const simDriven = scenarios.find((s) => s.scenario_id === scenarioId)?.driven_by === 'simulator'
  const start = async () => {
    // the missile salvo has no written reports: the 3D simulator writes them from what happens in it
    if (simDriven) { window.open('/simulator.html', 'cloud9-simulator'); return }
    try { await post(`/scenario/start?speed=${speed}${scenarioId ? `&scenario_id=${encodeURIComponent(scenarioId)}` : ''}`) } catch (e) { toast(e.message, 'warn') }
  }
  const reset = async () => { try { await post('/scenario/reset') } catch (e) { toast(e.message, 'warn') } }

  // selecting highlights an incident on the map; opening also shows its details and decision in the drawer
  const focusIncident = (id) => { setSelected(id); setFollow(false); setFlyKey((n) => n + 1) }
  const openIncident = (id) => { setSelected(id); setFollow(false); setDrawer(true) }
  const openEvent = (eventId) => { pick(eventId); if (state.events.some((x) => x.id === eventId && x.incident_id)) setDrawer(true) }
  const navActive = fullMap ? 'map' : dock || (['incidents', 'urgent'].includes(sheet) ? 'incidents' : null)
  const navigate = (key) => {
    if (key === 'map') { setSheet(null); setFullMap(true) }
    else if (key === 'incidents') { setFullMap(false); setSheet((s) => (s === 'incidents' ? null : 'incidents')) }
    else if (DOCK[key]) { setFullMap(false); toggleDock(key) }
  }
  const openGraph = () => { setFullMap(false); toggleDock('graph') }
  // The AI reminds: a report with a recommended task that nobody forwarded for NUDGE_AFTER_MIN minutes of the world's
  // time gets a pop-up with the recommendation and the AI's own reason (state.assistant.notes). "לא עכשיו" puts it off
  // for two minutes. Forwarding from it is the commander's click, like anywhere else.
  const evById = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const snooze = (id) => setSnoozed((s) => ({ ...s, [id]: Date.now() + 120000 }))
  const forwardNow = async (n) => {
    try {
      await post('/tasks', { suggestion_id: n.task.id, forward: true, note: n.note || null })
      toast(`הועבר ל${n.task.agency.name}: ${n.task.title}`, 'ok')
    } catch (e) { toast(e.message, 'warn') }
  }
  const nudges = ranked.map((i) => {
    if (drawer && inc?.id === i.id) return null                 // already open on the card
    const pending = state.suggested_tasks.filter((x) => x.event_ids.some((id) => i.event_ids.includes(id))).sort(lifeOrder)
    if (!pending.length || (snoozed[i.id] || 0) > Date.now()) return null
    const first = i.event_ids.map((id) => evById[id]?.timestamp).filter(Boolean).sort()[0]
    const waited = minutesSince(state, first)
    return waited != null && waited >= NUDGE_AFTER_MIN ? { inc: i, task: pending[0], waited, note: state.assistant?.notes?.[i.id] } : null
  }).filter(Boolean)
  // what needs the commander, at the top of the side bar: units that say they arrived, then the AI's suggestions
  const suggestionsBox = (
    <>
      <ArrivalList state={state} toast={toast} onPick={openEvent} />
      <AiSuggestions state={state} items={nudges} onForward={forwardNow} onOpen={openIncident} onSnooze={snooze} />
    </>
  )

  // an id in the AI's text: go to that incident (map and card) and keep what the AI said about it in a pop-up
  const openFromAi = (eventId, text) => {
    const incidentId = state.events.find((e) => e.id === eventId)?.incident_id
    if (!incidentId) return
    setFullMap(false); setSelected(incidentId); setFollow(false); setDrawer(true); setFlyKey((n) => n + 1)
    setAiNote({ incidentId, eventId, text })
  }
  const waiting = waitingCount(state)
  // the "שליחה אוטומטית" switch (POST /auto-forward): turning it on is the commander's approval for what is suggested
  const toggleAutoSend = async () => {
    const on = !state.auto_forward
    try {
      await post('/auto-forward', { on })
      toast(on ? 'שליחה אוטומטית פעילה: הצעות לגופים וליחידות יוצאות מיד, בלי לחכות לאישור' : 'שליחה אוטומטית כובתה: הצעות יחכו לאישור שלך', on ? 'warn' : 'ok')
    } catch (e) { toast(e.message, 'warn') }
  }

  // manual report: open the form (a half-filled draft survives picking a place on the map), submit through
  // POST /events; the server's state then brings the new incident to the list and the map like any report
  const startReport = () => { setReportDraft((d) => d || emptyDraft(state)); setPicking(false); setReportOpen(true) }
  const cancelReport = () => { setReportOpen(false); setPicking(false); setReportDraft(null) }
  const reportSubmitted = (ev) => {
    setReportOpen(false); setPicking(false); setReportDraft(null)
    const score = ev?.risk?.score != null ? ` · ציון סיכון מהשרת ${Math.round(ev.risk.score)}` : ''
    toast(`הדיווח הידני נקלט: ${ev.id}${score}. ממתין לאימות.`, 'ok')
    if (ev?.incident_id) { setSelected(ev.incident_id); setFollow(false); setFlyKey((n) => n + 1) }
  }

  return (
    <div className={`console mc${tour ? ' is-touring' : ''}${fullMap ? ' is-fullmap' : ''}${navCollapsed ? ' is-navmin' : ''}${drawer ? ' has-drawer' : ''}${demo ? ' has-demo' : ''}${dock && !fullMap ? ` has-dock dock-${dock}` : ''}${drawer ? '' : ' no-ops'}`}>
      <header className="hud">
        <div className="brand">
          <span className="brand__logo" aria-hidden="true"><span className="brand__mark" /></span>
          <span className="brand__titles">
            <b className="brand__name">CLOUD-9
              <i className={`brand__dot brand__dot--${conn === 'live' ? 'on' : conn === 'fixture' ? 'file' : 'off'}`} role="status"
                title={conn === 'live' ? 'מחובר לשרת: כל שינוי מגיע מיד' : conn === 'fixture' ? 'תצוגה מקובץ מצב' : 'מתחבר לשרת…'}
                aria-label={conn === 'live' ? 'מחובר' : conn === 'fixture' ? 'קובץ מצב' : 'מתחבר'} />
            </b>
            <span className="brand__sub">UNIFIED EMERGENCY COMMAND CENTER</span>
          </span>
        </div>
        <span className="grow" />
        {demo && (
          <DemoBar state={state} scenarios={scenarios} scenarioId={scenarioId} setScenarioId={setScenarioId} simDriven={simDriven} speed={speed} setSpeed={setSpeed}
            status={status} onStart={start} onReset={reset} onSitrep={() => setSitrep(true)} toast={toast} />
        )}
        {/* where and when, one quiet line: the city, the latest information, now */}
        <div className="hud__status">
          {state.city?.name && <span className="hudtext hudtext--city" title="העיר שעל המפה">{state.city.name}</span>}
          <span className="hudtext" title="שעת המידע האחרון שהתקבל (דיווח, קשר או מיקום של יחידה), בשעון העולם">
            <small>דיווח אחרון</small><WorldClock state={state} />
          </span>
          <span className="hudtext"><LiveClock compact /></span>
        </div>
        {/* what the commander can open or do from anywhere */}
        <div className="hud__actions">
          <button type="button" className={`hudbtn hudbtn--tour${tour ? ' is-on' : ''}`} onClick={() => { if (!tour) document.documentElement.requestFullscreen?.().catch(() => {}); setTour((v) => !v) }} aria-pressed={tour}
            title={tour ? 'עצירת סיור ההדגמה (Esc)' : 'סיור הדגמה: המערכת עוברת על עצמה, מטח על באר שבע, ולוחצת במקומך. רווח: השהיה · →: הלאה · Esc: עצירה'}>
            <Icon name={tour ? 'pause' : 'play'} size={13} /> סיור הדגמה
          </button>
          <button type="button" className="hudbtn" title="מסך מלא, בלי הדפדפן (F11). שוב: יציאה" aria-label="מסך מלא"
            onClick={() => { if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {}) }}>
            <Icon name="expand" size={13} /> מסך מלא
          </button>
          {/* the commander's switch: suggestions to a body (MDA, fire, police...) or a unit go out without waiting */}
          <button type="button" className={`hudbtn hudbtn--auto${state.auto_forward ? ' is-on' : ''}`} aria-pressed={!!state.auto_forward}
            onClick={toggleAutoSend} disabled={conn === 'fixture' || state.auto_forward === undefined}
            title={state.auto_forward
              ? 'שליחה אוטומטית פעילה: כל הצעה לגוף (מד״א, כבאות, משטרה...) או ליחידה יוצאת מיד, בלי לחכות לאישור שלך. לחיצה: חזרה לאישור ידני'
              : 'שליחה אוטומטית כבויה: כל הצעה מחכה לאישור שלך. לחיצה: הצעות ייצאו מיד, בלי לחכות'}>
            <i className="hudbtn__dot" aria-hidden="true" /> שליחה אוטומטית{state.auto_forward ? ' · פעילה' : ''}
          </button>
          <button type="button" className="hudbtn" onClick={() => { setModels((v) => !v); setDebrief(false) }} aria-pressed={models}
            title={`AI מקומי: ${state.models?.llm?.model || state.assistant?.model || 'כבוי'}. אילו מודלים רצים, איך נבדקו, ומה טעו מאז ההפעלה`}>
            <i className={`hudbtn__dot${tour || state.models?.llm?.enabled || state.assistant?.enabled ? ' is-on' : ''}`} aria-hidden="true" /> AI מקומי
          </button>
          <button type="button" className="hudbtn" onClick={() => { setDebrief((v) => !v); setModels(false); setCompare(null) }}
            aria-pressed={debrief} disabled={!state.events.length} title="תחקיר: מה קרה מתי, וכמה מהר הגבנו">תחקיר</button>
          <button type="button" className="hudbtn hudbtn--icon" onClick={() => setSitrep(true)} disabled={!state.events.length}
            title="דוח מצב לראש העיר (הדפסה או PDF)" aria-label="דוח מצב"><Icon name="doc" size={15} /></button>
          <button type="button" className="btn newreport" onClick={startReport} disabled={conn === 'fixture'}
            title="דיווח ידני של המפעיל: נשלח לשרת כמו כל דיווח, כלא מאומת">
            <Icon name="radio" size={14} /><span className="newreport__text">דיווח חדש</span>
          </button>
        </div>
      </header>

      <SideNav state={state} active={navActive} collapsed={navCollapsed} onCollapse={toggleNav} onNavigate={navigate} aiCount={nudges.length} inboxCount={waiting} />


      {/* the side dock: one view next to the map, chosen from the navigation */}
      {dock && !fullMap && (
        <Dock tab={dock} onClose={() => setDock(null)} count={dock === 'inbox' ? waiting : null}
          head={<Continuity state={state} open={dock === 'graph'} onOpen={openGraph} />}>
          {dock === 'inbox' && (
            <div className="dockinbox">
              <Inbox state={state} current={drawer ? inc?.id : null} onPick={openEvent} toast={toast} onOpenIncident={openIncident} docked />
              <UnitLine state={state} onOpen={() => setDock('units')} />
            </div>
          )}
          {dock === 'reports' && <ReportsPanel state={state} current={inc?.id} onOpen={openEvent} top={suggestionsBox} />}
          {dock === 'cyber' && <CyberPanel state={state} onOpen={openEvent} onGraph={() => setDock('graph')} />}
          {dock === 'graph' && <DependencyGraph state={state} focus={inc} onPick={openEvent} onClose={() => setDock(null)} />}
          {dock === 'infra' && <InfraPanel state={state} onClose={() => setDock(null)} onOpenEvent={openEvent}
            onFocus={(s) => { setFullMap(false); setServiceFocus({ id: s.id, key: Date.now() }) }} />}
          {dock === 'units' && <UnitsPanel state={state} onOpen={openEvent} focused={unitFocus?.id} toast={toast}
            onFocus={(id) => { setFullMap(false); setUnitFocus({ id, key: Date.now() }) }} />}
          {dock === 'ai' && <Copilot state={state} briefing={briefing} error={briefingError} docked onOpen={openFromAi} ask={aiAsk} top={suggestionsBox} scripted={tour} />}
          {dock === 'dome' && <DomePanel onWorld={() => { setFullMap(false); setMapTab('world') }} />}
        </Dock>
      )}

      <div className="mapwrap">
        <MapCanvas state={mapState} incident={mapTab === 'cyber' && !mapState.incidents.some((i) => i.id === inc?.id) ? null : inc}
          domain={mapTab} onDomain={setMapTab} autoPick={follow || !selected}
          cyberCount={state.events.filter(isCyberEvent).length}
          unitId={unitId} fresh={fresh} wide={wide} onPick={pick} clockOffset={clockOffset}
          fullMap={fullMap} onToggleFull={() => setFullMap((f) => !f)} levels={levels} onToggleLevel={toggleLevel} flyKey={flyKey}
          drawerOpen={drawer} pickMode={picking} draftLocation={reportDraft && !reportDraft.cityWide ? reportDraft.location : null}
          onMapPick={(loc) => setReportDraft((d) => ({ ...d, location: loc }))}
          graphOpen={dock === 'graph'} onGraph={openGraph} unitFocus={unitFocus} serviceFocus={serviceFocus} />
        {fullMap && !picking && (
          <button type="button" className="btn newreport newreport--float" onClick={startReport} disabled={conn === 'fixture'}
            title="דיווח ידני של המפעיל">
            <Icon name="radio" size={16} />+ דיווח חדש
          </button>
        )}
        {picking && reportDraft && (
          <div className="pickbar glass" role="status">
            <span className="pickbar__icon" aria-hidden="true"><Icon name="target" size={18} /></span>
            <span className="pickbar__text">
              <b>{reportDraft.location ? 'המיקום נבחר. אפשר ללחוץ שוב כדי לשנות' : 'לחצו על המפה במקום האירוע'}</b>
              <span>{reportDraft.location ? <bdi className="num">{reportDraft.location.lat.toFixed(5)}, {reportDraft.location.lng.toFixed(5)}</bdi> : 'סמן זמני יופיע במקום שנבחר · Esc חזרה לטופס'}</span>
            </span>
            <button type="button" className="btn btn--sm" onClick={() => setPicking(false)}>חזרה לטופס</button>
            <button type="button" className="btn btn--go btn--sm" onClick={() => setPicking(false)} disabled={!reportDraft.location}>
              <Icon name="check" size={14} />אישור המיקום
            </button>
          </div>
        )}
        {fullMap && (
          <FullMapPanel state={state} conn={conn} current={inc?.id} levels={levels}
            collapsed={listCollapsed} onCollapse={() => setListCollapsed((c) => !c)}
            onFocus={(i) => focusIncident(i.id)}
            onDetails={(i) => { openIncident(i.id); setFullMap(false) }} />
        )}
        {tour && (
          <DemoTour state={state}
            onEnd={() => {
              setTour(false)
              if (modelWasOn.current) post('/assistant', { on: true }).catch(() => {})
              modelWasOn.current = null
            }}
            onPrepare={() => {
              // the tour is a script: the AI's words in it are scripted (tourScript.js), and the server reads the
              // units' radio messages by its rules, at once. So the model is off while it runs, and back on after.
              rememberModel(state)
              if (modelWasOn.current === null) modelWasOn.current = !!state.assistant?.enabled
              if (state.assistant?.enabled) post('/assistant', { on: false }).catch(() => {})
              // the whole console, as it opens: the 3D world in the map, "מה מחכה לך" beside it, the card on the most urgent
              setFullMap(false); setMapTab('world'); setDock('inbox'); setDrawerOpen(false); setSheet(null); setDebrief(false); setModels(false)
              setCompare(null); setSitrep(false); setSelected(null); setFollow(true); setNewcomer(null)
              if (state.auto_forward) post('/auto-forward', { on: false }).catch(() => {})     // the tour shows the commander's decision
            }}
            // the tour arranges the panels for each step: which view is in the side dock, and whether the card is open
            onLayout={(l) => { setFullMap(false); if (l.dock !== undefined) setDock(l.dock); if (l.drawer !== undefined) setDrawerOpen(l.drawer) }} />
        )}
        {debrief && <Debrief state={state} incidentId={inc?.id} onPick={(id) => { setSelected(id); setFollow(false); setDebrief(false) }} onClose={() => setDebrief(false)} />}
        {models && <ModelsPanel state={state} onPick={(id) => { pick(id); setModels(false) }} onClose={() => setModels(false)} />}
        {compare !== null && inc && (
          <Compare state={state} a={inc}
            b={state.incidents.find((i) => i.id === compare && i.id !== inc.id) || ranked.find((i) => i.id !== inc.id) || null}
            setB={(i) => setCompare(i?.id || '')} onPick={pick} onClose={() => setCompare(null)} />
        )}
      </div>

      <FlowRail state={state} fresh={fresh} open={sheet} current={inc?.id} onPick={openEvent} toast={toast}
        setOpen={(k) => (k === 'reports' ? (setSheet(null), setDock('reports')) : setSheet(k))} />

      {/* the open incident: its details and the decision, in the side column; it stays mounted while closed */}
      <section className={`drawer${drawer ? ' is-open' : ''}`} aria-label="האירוע הפתוח וההחלטה" aria-hidden={!drawer}>
        <header className="drawer__bar">
          <button type="button" className="drawer__back" onClick={() => { setDrawer(false); setDock('inbox') }} title="סגירת האירוע וחזרה לרשימה (Esc)">
            <Icon name="prev" size={15} />
            <span>מה מחכה לך</span>
            {waiting > 0 && <b className="num">{waiting}</b>}
          </button>
          <span className="grow" />
          <button type="button" className="iconbtn iconbtn--sm" onClick={() => setDrawer(false)} aria-label="סגירת האירוע" title="סגירה (Esc)">
            <Icon name="close" size={15} />
          </button>
        </header>
        <DecisionCard state={state} inc={inc} rank={rank} follow={follow || !selected} onFollow={() => { setFollow(true); setSelected(null) }}
          onStep={step} onPick={pick} onUnit={setUnitId} onStart={demo ? start : null} toast={toast} clockOffset={clockOffset}
          newcomer={newcomerInc} scripted={tour}
          onCompare={(id) => { setCompare(id || ''); setModels(false); setDebrief(false) }}
          onSwitch={(i) => { setSelected(i.id); setFollow(false); setNewcomer(null) }} onDismissNew={() => setNewcomer(null)}
          aiNote={aiNote && aiNote.incidentId === inc?.id ? aiNote.text : null} onCloseAiNote={() => setAiNote(null)}
          onAskAi={(q) => { setFullMap(false); setDock('ai'); setAiAsk({ q, key: Date.now() }) }} />
      </section>
      {/* pop-ups at the side of the map: each one can be moved and closed */}
      <SideStack>
        {toasts.map((t) => (
          <Floating key={t.id} title={TOAST_TITLE[t.tone] || 'עדכון'} tone={t.tone} icon={t.tone === 'critical' ? 'alert' : 'info'}
            onClose={() => dismissToast(t.id)}>
            <p className="float__text">{t.text}</p>
          </Floating>
        ))}
        {newcomerInc && (
          <Floating title="חשד חדש" tone="critical" icon="alert" onClose={() => setNewcomer(null)}>
            <p className="float__text"><b>{incidentTitle(state, newcomerInc)}</b> · ציון <span className="num">{Math.round(newcomerInc.score)}</span></p>
            <div className="float__actions">
              <button type="button" className="btn btn--sm" onClick={() => { setSelected(newcomerInc.id); setFollow(false); setNewcomer(null); setDrawer(true) }}>פתיחה</button>
              <button type="button" className="btn btn--sm" onClick={() => { setCompare(newcomerInc.id); setModels(false) }}>השוואה לאירוע הפתוח</button>
            </div>
          </Floating>
        )}
      </SideStack>

      {reportOpen && reportDraft && (
        <ReportModal state={state} draft={reportDraft} setDraft={setReportDraft} picking={picking}
          onPick={() => setPicking(true)} onClose={cancelReport} onSubmitted={reportSubmitted} toast={toast} />
      )}
      {sitrep && <Sitrep state={state} onClose={() => setSitrep(false)} />}
    </div>
  )
}

const TOAST_TITLE = { critical: 'דיווח קריטי', warn: 'שימו לב', ok: 'בוצע', info: 'עדכון' }
const NUDGE_AFTER_MIN = 3        // world minutes a recommended forward may wait before the AI reminds
const PRIO = { critical: 0, high: 1, normal: 2 }
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

// Functional continuity, the goal above everything: how many of the city's services work, which are down or hit,
// who is without power or water, and what the ML forecast expects to fail next (state.continuity). One line above
// the map; a click opens the dependency graph in the side dock.
function Continuity({ state, open, onOpen }) {
  const c = state.continuity
  if (!c?.services) return null
  const s = c.services
  const hit = (s.down || 0) + (s.degraded || 0)
  const stats = [
    s.down > 0 && <span key="d" className="cstat cstat--bad"><b className="num">{s.down}</b> מושבתים</span>,
    s.degraded > 0 && <span key="g" className="cstat cstat--hit"><b className="num">{s.degraded}</b> פגועים</span>,
    s.at_risk > 0 && <span key="r" className="cstat"><b className="num">{s.at_risk}</b> בסיכון</span>,
    c.without_power > 0 && <span key="p" className="cstat"><b className="num">{thousands(c.without_power)}</b> בלי חשמל</span>,
    c.without_water > 0 && <span key="w" className="cstat"><b className="num">{thousands(c.without_water)}</b> בלי מים</span>,
  ].filter(Boolean)
  const next = c.next ? `${c.next.name} · ${c.next.within_minutes > 0 ? `בעוד ${Math.round(c.next.within_minutes)} דק׳` : 'כבר עכשיו'}` : null
  return (
    <button type="button" className={`cstrip${hit ? ' is-hit' : s.at_risk ? ' is-risk' : ''}`} onClick={onOpen} aria-pressed={open}
      title={`רציפות תפקודית: כמה שירותים בעיר עובדים, מי בלי חשמל או מים, ומה ה-ML צופה שייפגע הבא${next ? ` (${next})` : ''}. לחיצה: גרף התלויות`}>
      <span className="cstrip__dot" aria-hidden="true" />
      <span className="cstrip__label">רציפות</span>
      <span className="cstat"><b className="num">{s.ok}/{s.total}</b> שירותים תקינים</span>
      {stats}
      {next && <span className="cstrip__next">הבא לפי ה-ML: <b>{next}</b></span>}
      <span className="cstrip__open">גרף<Icon name="chevron" size={13} /></span>
    </button>
  )
}

// The world's time: the time of the last report, moving on as the world runs (state.clock), not a frozen stamp.
function WorldClock({ state }) {
  return <b className="brand__clock num" title="שעת המידע האחרון שהתקבל (דיווח, קשר או מיקום של יחידה)">{worldClockText(state)}</b>
}
