// 3D simulator of Beer Sheva, two scenarios picked in the HUD:
//  - missiles (default): a night salvo of ballistic missiles against Iron Dome (missilerun.js). Its reports
//    are written from what happens in the 3D world and sent to the team backend (POST /events).
//  - quake: plays scenario-quake in a 3D Beer Sheva and sends every report to the team backend (POST /events).
// The dashboard (index.html) shows them live from WS /live.
import './simulator.css'
import * as THREE from 'three'
import { API, get, connectLive } from '../api.js'
import { World } from './world.js'
import { buildLayout, setCenter, toLocal } from './geo.js'
import { FX } from './particles.js'
import { Markers } from './markers.js'
import { People } from './people.js'
import { Traffic } from './vehicles.js'
import { Quake } from './quake.js'
import { Scenes, VIRAL_POS } from './scenes.js'
import { Sound } from './audio.js'
import { Run, Sender, SCENARIO_ID, sourceHe, fmtClock, CALM_SECONDS } from './reports.js'
import { Dispatch } from './dispatch.js'
import { Hud } from './hud.js'
import { loadMap } from './osm.js'
import { MissileMode, MISSILE_ID } from './missilerun.js'
import { Declutter } from './declutter.js'
import { StateMarks } from './statemarks.js'

const V = (x, y, z) => new THREE.Vector3(x, y, z)
const root = document.getElementById('app')
const stage = document.getElementById('stage')
const params = new URLSearchParams(location.search)
const apiParam = params.get('api')
// inside the dashboard's map ("תלת-ממד"): the dashboard asks the camera to look somewhere, a click on a report's
// marker opens it in the dashboard, and the simulator's own side panels stay out of the way
const EMBED = params.has('embed') && window.parent !== window
if (EMBED) document.documentElement.classList.add('is-embed')
const toDashboard = (msg) => { if (EMBED) window.parent.postMessage({ source: 'cloud9-sim', ...msg }, location.origin) }

// one world at a time: a running simulation says so every 2 s; another window will not start a second world
const SELF = Math.random().toString(36).slice(2)
const LOCK = 'cloud9.sim.running'
const otherWorld = () => {
  try {
    const v = JSON.parse(localStorage.getItem(LOCK) || 'null')
    return v && v.id !== SELF && Date.now() - v.ts < 5000 ? v : null
  } catch { return null }
}
const holdWorld = () => { try { localStorage.setItem(LOCK, JSON.stringify({ id: SELF, ts: Date.now(), embed: EMBED })) } catch { /* private mode */ } }
const dropWorld = () => { try { if (JSON.parse(localStorage.getItem(LOCK) || 'null')?.id === SELF) localStorage.removeItem(LOCK) } catch { /* private mode */ } }
window.addEventListener('pagehide', dropWorld)
const host = API.replace(/^https?:\/\//, '')
// the scenario the simulator plays: missiles unless the address says ?mode=quake
let mode = params.get('mode') === 'quake' ? 'quake' : 'missiles'
const SPEED = { missiles: 30, quake: 20 } // the default pace: how many times faster than real time
const scenarioIdOf = (m) => (m === 'missiles' ? MISSILE_ID : SCENARIO_ID)
const hud = new Hud(root, { api: API, dashboardHref: '/' + (apiParam ? `?api=${encodeURIComponent(apiParam)}` : ''), mode })

// inside the dashboard, the salvo's panel ("כיפת ברזל · המטח") is in the dashboard's side bar: its numbers go there.
// They are the simulated world's own (what the salvo did), shown as such there.
let sendDome = () => {}
if (EMBED) {
  const dome = { stats: null, cyber: null, salvo: null, run: 'idle', alert: null }
  let timer = 0
  sendDome = () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = 0
      try { toDashboard({ type: 'dome', mode, ...dome }) } catch (e) { console.warn('dome →', e) }
    }, 250)
  }
  const wrap = (name, take) => {
    const own = hud[name].bind(hud)
    hud[name] = (...a) => { const r = own(...a); take(...a); sendDome(); return r }
  }
  // the numbers only (the stats object also carries a formatter, which a message cannot hold)
  wrap('setMissileStats', (s) => {
    dome.stats = s ? {
      seed: s.seed, detected: { ...s.detected }, intercepted: s.intercepted, fired: s.fired, notIntercepted: { ...s.notIntercepted }, impacts: { ...s.impacts },
      batteries: (s.batteries || []).map(({ name, ready, spare, cap, reloading }) => ({ name, ready, spare, cap, reloading: !!reloading })),
    } : null
  })
  wrap('setCyber', (state, text = '') => { dome.cyber = state ? { state, text } : null })
  wrap('setSalvo', (P, seed, city) => { dome.salvo = P ? { seed, city, missiles: P.salvo.missiles, splitting: P.salvo.splitting, batteries: P.iron_dome.batteries.length } : null })
  wrap('setRunState', (s) => { dome.run = s })
  wrap('setAlert', (s) => { dome.alert = s })
}

let scenario = null // scenario-quake: the earthquake's reports (and the layout of its sites)
let mScenario = null // scenario-missiles: the city, its services and the salvo ("attack")
let missile = null // the missile mode, once the world is built
async function fetchScenario() {
  try {
    scenario = await get(`/scenarios/${SCENARIO_ID}`)
    if (mode === 'quake') hud.setScenario(scenario)
    return scenario
  } catch {
    return null
  }
}
async function fetchMissiles() {
  try {
    mScenario = await get(`/scenarios/${MISSILE_ID}`)
    if (missile && !missile.run) {
      missile.setScenario(mScenario)
      if (mode === 'missiles') showSalvo()
    }
    return mScenario
  } catch {
    return null
  }
}
function showSalvo() {
  if (missile?.ready) hud.setSalvo(missile.P, missile.seed, mScenario?.city?.name)
  else hud.setScenario(null)
}
let ensuring = false
async function ensureScenario() {
  if (ensuring) return
  ensuring = true
  while (!scenario || !mScenario) {
    if (!scenario) await fetchScenario()
    if (!mScenario) await fetchMissiles()
    if (scenario && mScenario) break
    if (mode === 'quake' ? !scenario : !mScenario) hud.setScenario(null)
    await new Promise((r) => setTimeout(r, 3000))
  }
  ensuring = false
}

boot()

// the real map (OpenStreetMap) is a static file next to the page: frontend/public/maps/beersheva.json
async function fetchMap() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await loadMap('maps/beersheva.json')
    } catch (err) {
      const b = document.getElementById('boot')
      if (b) b.textContent = 'לא הצלחתי לטעון את מפת באר שבע (' + err.message + ') — מנסה שוב…'
      await new Promise((r) => setTimeout(r, 2500))
    }
  }
}

async function boot() {
  hud.setConn('connecting', 'מתחבר לשרת…')
  const mapP = fetchMap()
  const timeout = new Promise((r) => setTimeout(() => r(null), 1500))
  const [sc] = await Promise.all([Promise.race([fetchScenario(), timeout]), Promise.race([fetchMissiles(), timeout])])
  if (!scenario || !mScenario) { hud.setScenario(null); ensureScenario() }
  // the projection is centred where the map file's buildings are (beersheva.json "center"), so the same lat/lng is the
  // same spot in the 3D world, on the dashboard's map and in every report; the scenario's centre only if the file has none
  const map = await mapP
  setCenter(map.center || sc?.city?.center || mScenario?.city?.center)
  const layout = buildLayout(sc || scenario)
  hud.setAttribution(map.attribution)

  const world = new World(stage).populate(layout, map)
  document.getElementById('boot')?.remove()
  const { lm, net } = world
  const sound = new Sound()
  const fx = new FX(world.scene, world.fog)
  const markers = new Markers(world.scene)
  const people = new People(world.scene)
  const traffic = new Traffic(net, world.scene, 90)
  const quake = new Quake({ world, fx, sound, traffic, epicenter: lm.epicenter.far })
  const scenes = new Scenes({ world, fx, sound, people, net, lm, city: world.city })

  // ---- camera presets (the earthquake's; the salvo has its own in missilerun.js)
  const around = (c, dist, h, deg) => {
    const a = (deg * Math.PI) / 180
    return { target: c.clone(), pos: V(c.x + Math.sin(a) * dist, c.y + h, c.z + Math.cos(a) * dist) }
  }
  const A = layout.anchors
  const at = (o, fb) => (o ? o.clone() : V(fb.x, 0, fb.z))
  const sceT = lm.sce?.wing && lm.sce?.sag ? lm.sce.wing.center.clone().lerp(lm.sce.sag.center, 0.5).setY(6) : V(A.sce.x, 6, A.sce.z)
  const presets = {
    overview: { target: V(700, 0, -260), pos: V(-1900, 1550, 2500) },
    sce: around(lm.sce ? V(A.sce.x, 6, A.sce.z).lerp(sceT, 0.45) : sceT, 240, 132, -32),
    bet: around((lm.collapse ? lm.collapse.fall.center.clone() : V(A.collapse.x, 0, A.collapse.z)).setY(5), 150, 95, 36),
    oldcity: around(at(lm.fire?.center, A.fire).setY(8), 230, 150, -20),
    soroka: around(at(lm.soroka?.center, A.soroka).setY(10), 460, 280, -34),
    ramot: around(V(lm.substation.center.x - 60, 0, lm.substation.center.z - 260), 1050, 720, -24),
    rager: around(at(lm.rager?.center, A.rager).setY(4), 230, 115, -14),
    school: around(at(lm.school?.center, A.school).setY(4), 220, 140, -26),
  }
  const CAM_FOR = { Q2: 'bet', Q3: 'bet', Q4: 'bet', Q5: 'oldcity', Q6: 'oldcity', Q7: 'ramot', Q9: 'soroka', Q10: 'rager', Q12: 'school', Q13: 'sce', Q8: 'overview', Q11: 'overview' }
  world.camera.position.copy(presets.overview.pos)
  world.controls.target.copy(presets.overview.target)
  world.controls.update()
  const layout2 = () => world.setViewShift(Math.round(hud.logCover() / 2))
  layout2()
  window.addEventListener('resize', layout2)
  hud.on('layout', layout2)

  const cam = { auto: true, pausedUntil: 0, queue: null, current: 'overview', busyUntil: 0 }
  const now = () => performance.now()
  const requestCam = (name) => {
    if (!name || !cam.auto || now() < cam.pausedUntil) return
    cam.queue = name
  }
  // the user takes the camera (drag, wheel, keys, a place picked): the automatic camera steps aside until 🎥 is on again
  const userCam = () => {
    world.fly = null; cam.queue = null; world.controls.autoRotate = false
    if (cam.auto) { cam.auto = false; hud.setAuto(false) }
  }
  // idle "attract mode": the camera slowly circles the city until the run starts
  world.controls.autoRotate = true
  world.controls.autoRotateSpeed = 0.22
  world.renderer.domElement.addEventListener('pointerdown', userCam)
  world.renderer.domElement.addEventListener('wheel', userCam, { passive: true })

  const focusPath = (path) => {
    if (!cam.auto || now() < cam.pausedUntil) return
    const b = new THREE.Box2()
    for (const p of path.pts) b.expandByPoint(p)
    const c = b.getCenter(new THREE.Vector2())
    const ext = b.getSize(new THREE.Vector2()).length()
    const d = Math.max(380, ext * 0.95)
    const t = V(c.x, 0, c.y)
    world.flyTo({ target: t, pos: V(t.x - d * 0.42, d * 0.78, t.z + d * 0.62) }, 1.8)
    cam.current = null
    cam.busyUntil = now() + 1800 + 4000
    if (missile?.run) missile.run.shotUntil = now() + 1800 + 4000
  }

  // ---- backend: reports out, live state in
  let online = null
  const sender = new Sender({ onOnline: (ok) => { if (ok !== online) setOnline(ok) } })
  const dispatch = new Dispatch({
    world, scenes, sound, focus: focusPath, stations: layout.stations, follow: EMBED,
    note: (text, kind) => hud.note(text, kind),
  })
  // the missile salvo: same world, same markers, log and sender
  missile = new MissileMode({
    world, fx, sound, markers, hud, sender, scenes, traffic,
    cam: { auto: () => cam.auto && now() >= cam.pausedUntil, pause: (ms) => { cam.pausedUntil = now() + ms } },
  })
  if (mScenario) missile.setScenario(mScenario)
  const declutter = new Declutter(world, root) // missile mode: labels never pile up
  // inside the dashboard: the 3D view shows what the system knows (the state), the way the dashboard's map does;
  // the simulator's own markers (the reports it sent) step aside, and a unit's vehicle goes where its tracker reports
  const stateMarks = EMBED ? new StateMarks(world.scene, {
    onPick: (id) => toDashboard({ type: 'pick', eventId: id }),
    onUnitMove: (id, x, z, heading, phase) => dispatch.follow(id, x, z, heading, phase),
    onFly: (p, kind) => flyOver(p, kind),
    onFollow: (id) => startFollow(id),
  }) : null
  if (EMBED) markers.group.visible = false
  function setOnline(ok) {
    const was = online
    online = ok
    hud.setConn(ok ? 'live' : 'offline', ok ? `מחובר לשרת · ${host}` : 'השרת לא זמין — מנסה שוב…')
    if (ok && was === false && (run || missile.run)) sender.resync().then((did) => did && hud.note('השרת חזר אחרי הפסקה: התרחיש והדיווחים נשלחו אליו מחדש', 'warn'))
    if (ok && (!scenario || !mScenario)) ensureScenario()
  }
  connectLive((msg) => {
    const st = msg.state
    dispatch.onState(st)
    stateMarks?.update(st, msg.reason || '')
    if (st?.scenario_id === scenarioIdOf(mode) && (run || missile.run)) for (const e of st.events || []) markers.get(e.id)?.setResult(e)
  }, (status) => setOnline(status === 'live'))

  // ---- run control
  let run = null
  let speed = SPEED[mode]
  let sent = 0
  let doneNoted = false

  const markerPos = (ev) => {
    if (ev.location) { const p = toLocal(ev.location); return V(p.x, 0, p.z) }
    if (ev.source === 'iot') return lm.epicenter.pos.clone()
    if (ev.category === 'communications') {
      const t = [...lm.towers].sort((a, b) => a.pos.length() - b.pos.length())[0]
      return V(t.pos.x, 0, t.pos.z)
    }
    if (ev.category === 'disinformation' || ev.source === 'social_media') return V(VIRAL_POS.x, 0, VIRAL_POS.z)
    return V(0, 0, 0)
  }

  function restoreWorld() {
    missile.reset()
    scenes.reset()
    quake.reset()
    markers.clear()
    traffic.reset()
    fx.clear()
    people.clear()
    sound.stopAll()
    dispatch.reset()
  }

  // ---- the earthquake
  function busyElsewhere() {
    const w = otherWorld()
    if (!w) return false
    hud.toast(w.embed ? 'העולם כבר רץ בלוח הבקרה (לשונית תלת-ממד). עצרו אותו שם, או המשיכו משם' : 'העולם כבר רץ בחלון אחר של הסימולטור. עצרו אותו שם, או המשיכו משם', 5200)
    return true
  }

  function start() {
    if (busyElsewhere()) return
    if (!scenario) { hud.toast('התרחיש עוד לא נטען מהשרת'); return }
    sound.init()
    world.controls.autoRotate = false
    restoreWorld()
    hud.clearLog()
    sent = 0
    doneNoted = false
    run = new Run(scenario, speed)
    sender.clear()
    sender.reset(SCENARIO_ID, {
      speed,
      done: () => hud.note('השרת עבר לתרחיש רעידת האדמה (באר שבע) ונוקה', 'info'),
      fail: (e) => hud.note('איפוס השרת נכשל: ' + e.message, 'warn'),
    })
    hud.setRunState('running')
    hud.setCount(0)
    cam.pausedUntil = 0
    cam.current = null
    requestCam('overview')
  }

  function reset() {
    run = null
    sender.clear()
    restoreWorld()
    hud.clearLog()
    hud.setRunState('idle')
    sender.reset(SCENARIO_ID, {
      speed,
      done: () => hud.note('השרת אופס: תרחיש רעידת האדמה, בלי דיווחים', 'info'),
      fail: (e) => hud.note('איפוס השרת נכשל: ' + e.message, 'warn'),
    })
    cam.queue = null
    world.flyTo(presets.overview, 1.4)
    cam.current = 'overview'
  }

  function fireEvent(ev) {
    const source = sourceHe(ev)
    const m = markers.add(ev, markerPos(ev), { source, onClick: () => flyToMarker(ev.id) })
    const row = hud.addReport(ev, source, ev.timestamp.slice(11, 19))
    scenes.react(ev)
    sound.ping(ev.severity_reported >= 5)
    requestCam(CAM_FOR[ev.id])
    sent++
    hud.setCount(sent)
    if (ev.raw?.magnitude) hud.setMagnitude(ev.raw.magnitude)
    // the scenario's own event object, unchanged: same id, same timestamp, no extra fields
    sender.event(ev, {
      done: (res) => { m.setResult(res); row.result(res); scenes.result(ev.id, res) },
      fail: (err) => { m.setError('שגיאה'); row.error(err.message) },
      waiting: () => { m.setQueued(); row.queued() },
    })
  }

  function flyToMarker(id) {
    toDashboard({ type: 'pick', eventId: id })
    if (mode === 'missiles') { missile.focusEvent(id); return }
    const m = markers.get(id)
    if (!m) return
    const name = CAM_FOR[id]
    if (name && name !== 'overview') { world.flyTo(presets[name], 1.6); cam.current = name }
    else world.flyTo(around(m.pos.clone(), 900, 700, -30), 1.6)
    cam.pausedUntil = now() + 12000
  }

  // ---- the missile salvo
  const fail = (e) => hud.note('איפוס השרת נכשל: ' + e.message, 'warn')
  function keepSeedInUrl() {
    try {
      const u = new URL(location.href)
      if (mode === 'quake') { u.searchParams.set('mode', 'quake'); u.searchParams.delete('seed') }
      else { u.searchParams.delete('mode'); if (missile.seed != null) u.searchParams.set('seed', String(missile.seed)) }
      history.replaceState(null, '', u)
    } catch { /* the address is a convenience only */ }
  }

  function startMissiles(seed) {
    if (busyElsewhere()) return
    if (!missile.ready) { hud.toast('התרחיש עוד לא נטען מהשרת'); return }
    sound.init()
    world.controls.autoRotate = false
    run = null
    restoreWorld()
    hud.clearLog()
    doneNoted = false
    sender.clear()
    sender.reset(MISSILE_ID, {
      speed,
      done: () => hud.note('השרת עבר לתרחיש מטח הטילים (באר שבע) ונוקה', 'info'),
      fail,
    })
    missile.start({ seed, speed })
    showSalvo()
    hud.setRunState('running')
    hud.setCount(0, 0)
    cam.pausedUntil = 0
    cam.queue = null
    keepSeedInUrl()
  }

  function resetMissiles() {
    sender.clear()
    restoreWorld()
    hud.clearLog()
    hud.setRunState('idle')
    showSalvo()
    sender.reset(MISSILE_ID, { speed, done: () => hud.note('השרת אופס: תרחיש מטח הטילים, בלי דיווחים', 'info'), fail })
    cam.queue = null
    missile.view(missile.presets.overview, 1.4)
    cam.current = 'overview'
  }

  // ---- the scenario picker: stop what runs, switch the look, reset the backend to that scenario
  function applyMode() {
    const ms = mode === 'missiles'
    hud.setMode(mode)
    dispatch.scenarioId = scenarioIdOf(mode)
    dispatch.resolver = ms ? missile : null
    if (ms) missile.activate()
    else { missile.deactivate(); declutter.clear() }
    speed = SPEED[mode]
    hud.setSpeed(speed)
    if (ms) showSalvo()
    else hud.setScenario(scenario)
  }

  function setMode(m) {
    if (m === mode) return
    run = null
    sender.clear()
    restoreWorld()
    hud.clearLog()
    mode = m
    applyMode()
    keepSeedInUrl()
    sender.reset(scenarioIdOf(m), {
      speed,
      done: () => hud.note(m === 'missiles' ? 'השרת עבר לתרחיש מטח הטילים (באר שבע), בלי דיווחים' : 'השרת עבר לתרחיש רעידת האדמה (באר שבע), בלי דיווחים', 'info'),
      fail,
    })
    // the scenario file, fresh from the server
    if (m === 'missiles') fetchMissiles()
    else fetchScenario()
    cam.queue = null
    if (m === 'missiles') missile.view(missile.presets.overview, 1.6)
    else world.flyTo(presets.overview, 1.6)
    cam.current = 'overview'
  }

  hud.on('start', () => (mode === 'missiles' ? startMissiles() : start()))
  hud.on('reset', () => (mode === 'missiles' ? resetMissiles() : reset()))
  hud.on('newSalvo', () => { if (mode === 'missiles') startMissiles((missile.seed || 0) + 1) })
  hud.on('cyber', () => { if (mode === 'missiles' && !missile.cyberAttack('button')) hud.toast('מתקפת הסייבר זמינה במהלך מטח') })
  hud.on('mode', setMode)
  hud.on('speed', (s) => { speed = s; if (run) run.speed = s; if (missile.run) missile.run.speed = s; sender.speed(s) })
  // places in the real city, by their names in the map file (OpenStreetMap): the camera bar flies there
  const areaNamed = (re) => world.map.areas.find((a) => re.test(a.name || ''))
  const placeNamed = (re) => world.map.places.find((p) => re.test(p.name || ''))
  const over = (o, dist, h, deg) => (o ? around(V(o.cx ?? o.x, 8, o.cz ?? o.z), dist, h, deg) : null)
  const places = {
    sce: over(areaNamed(/סמי שמעון/), 430, 270, -30),
    soroka: over(areaNamed(/סורוקה/), 540, 330, -34),
    bgu: over(areaNamed(/^אוניברסיטת בן גוריון בנגב$/), 980, 600, -28),
    center: over(placeNamed(/^מרכז העיר$/), 780, 500, -26),
    oldcity: over(placeNamed(/^העיר העתיקה$/), 760, 480, -22),
    power: over(placeNamed(/תה.ר באר שבע/), 520, 330, -40),
    industry: over(placeNamed(/^אזור התעשייה/), 950, 600, -28),
  }
  hud.on('camera', (name) => {
    const p = mode === 'missiles' ? (name === 'impact' ? missile.impactView() : missile.presets[name] || places[name]) : presets[name] || places[name]
    if (!p) { hud.toast(name === 'impact' ? 'עוד אין פגיעות בקרקע' : 'המקום לא נמצא במפה'); return }
    stopFollow()
    userCam()
    if (mode === 'missiles') missile.view(p, 1.6)
    else world.flyTo(p, 1.6)
    cam.current = name; cam.queue = null
  })
  hud.on('auto', (on) => { cam.auto = on; if (on) { cam.pausedUntil = 0; stopFollow() } })
  hud.on('unfollow', () => stopFollow())

  // ---- a click on something in the city takes the camera there: an incident's marker, a site, a warning in the world
  let lastFly = 0                     // when a click here flew the camera (the dashboard's echo of it is not flown again)
  function flyOver(p, kind = 'incident') {
    stopFollow()
    userCam()
    const c = V(p.x, 8, p.z)
    const v = kind === 'site' ? around(c, 430, 270, -32) : kind === 'warn' ? around(c, 620, 400, -28) : around(c, 540, 340, -30)
    if (mode === 'missiles') missile.view(v, 1.4)
    else world.flyTo(v, 1.4)
    cam.current = null
    lastFly = now()
  }
  // the world's own warnings (a threat's predicted impact, a blackout, a battery, a zone): a click flies there
  world.labels.domElement.addEventListener('pointerdown', (e) => {
    const el = e.button === 0 && e.target.closest?.('.mlabel, .power-label, .zone-label')
    if (!el) return
    let at = null
    world.scene.traverse((o) => { if (!at && o.isCSS2DObject && o.element === el) at = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld) })
    if (!at) return
    e.stopPropagation()
    flyOver(at, 'warn')
  })

  // ---- following a unit: a click on its chip (or on its row in the dashboard's field teams). Third person, up close:
  // behind the vehicle and a little above it, swinging round behind it as it turns. Turning around it and zooming
  // (drag, wheel, Q/E, R/F) are kept relative to the vehicle; W/A/S/D, the arrows, Esc, a place picked or ✕ end it.
  const CHASE = { dist: 300, el: 1.1, ahead: 12, lift: 2 }     // from above: ~75 m behind, ~130 m up, the street around it in view
  const MIN_DIST = world.controls.minDistance
  let follow = null
  // which way the unit faces: its vehicle in the world when it has one (parked, it faces the way it parked), else the
  // way it last moved
  const facing = (id, u) => dispatch.units.get(id)?.v.group.rotation.y ?? u.heading
  const chaseTarget = (u, h) => V(u.x + Math.sin(h) * CHASE.ahead, CHASE.lift, u.z + Math.cos(h) * CHASE.ahead)
  const chasePos = (tg, f) => {
    const az = f.h + f.yaw
    return V(tg.x + Math.cos(f.el) * Math.sin(az) * f.dist, tg.y + Math.sin(f.el) * f.dist, tg.z + Math.cos(f.el) * Math.cos(az) * f.dist)
  }
  const there = (u) => u.phase === 'arrived' || u.phase === 'on_scene'
  // the unit arrived: the camera rises a little and looks at the building it came to, the vehicle in front of it
  function arriveShot(u) {
    const at = u.to ? toLocal(u.to) : { x: u.x, z: u.z }
    const b = (u.building != null && (world.map.byId.get(u.building) || world.map.byId.get(Number(u.building)))) || world.map.buildingAt(at.x, at.z, 60)
    const c = b ? V(b.cx, Math.min(30, b.h * 0.5), b.cz) : V(at.x, 6, at.z)
    const size = b ? Math.max(b.x1 - b.x0, b.z1 - b.z0) : 30
    const dist = Math.max(300, size * 2.6 + (b ? b.h * 2 : 20))  // from above: the building, the street and the unit
    const dir = Math.atan2(u.x - c.x, u.z - c.z)
    const el = 1.1
    const pos = V(c.x + Math.sin(dir) * Math.cos(el) * dist, c.y + Math.sin(el) * dist, c.z + Math.cos(dir) * Math.cos(el) * dist)
    if (mode === 'missiles') missile.view({ target: c, pos }, 2.2)
    else world.flyTo({ target: c, pos }, 2.2)
  }
  function startFollow(id) {
    const u = stateMarks?.unitAt(id)
    if (!u) { hud.toast('ליחידה הזאת אין מיקום על המפה'); return }
    userCam()
    const h = facing(id, u)
    follow = { id, tick: 0, h, yaw: Math.PI, el: CHASE.el, dist: CHASE.dist, parked: false }
    stateMarks.setFollowed(id)
    world.controls.minDistance = 10
    hud.setFollow(u)
    cam.current = null
    if (there(u)) { follow.parked = true; arriveShot(u); return }
    const target = chaseTarget(u, h)
    const v = { target, pos: chasePos(target, follow) }
    if (mode === 'missiles') missile.view(v, 1.3)
    else world.flyTo(v, 1.3)
    cam.current = null
    hud.setFollow(u)
  }
  function stopFollow() {
    if (!follow) return
    follow = null
    world.controls.minDistance = MIN_DIST
    stateMarks?.setFollowed(null)
    hud.setFollow(null)
  }
  function followStep(dt) {
    const u = stateMarks?.unitAt(follow.id)
    if (!u) { stopFollow(); return }
    if ((follow.tick = (follow.tick + 1) % 15) === 0) hud.setFollow(u)
    // it arrived: one shot of the building, and the camera stays there; when it drives off again, the chase goes on
    if (there(u) && !follow.parked) { follow.parked = true; arriveShot(u); return }
    if (follow.parked) {
      if (there(u) || u.phase === 'idle') return
      Object.assign(follow, { parked: false, h: facing(follow.id, u), yaw: Math.PI, el: CHASE.el, dist: CHASE.dist })
      const target = chaseTarget(u, follow.h)
      world.flyTo({ target, pos: chasePos(target, follow) }, 1.2)
      return
    }
    if (world.flying) return
    const c = world.camera.position, tg = world.controls.target
    // what the user did to the camera since the last frame (turned around the unit, zoomed): kept, relative to the unit
    const off = c.clone().sub(tg)
    const d = off.length()
    if (d > 0.001) {
      follow.dist = Math.min(600, Math.max(10, d))
      follow.el = Math.asin(Math.max(-1, Math.min(1, off.y / d)))
      follow.yaw = Math.atan2(off.x, off.z) - follow.h
    }
    // standing still (waiting at a light, for its radio): the camera circles it slowly; moving, it settles back behind
    const movedSq = follow.px == null ? 0 : (u.x - follow.px) ** 2 + (u.z - follow.pz) ** 2
    follow.px = u.x; follow.pz = u.z
    follow.still = movedSq < 0.01 ? (follow.still || 0) + dt : 0
    if (follow.still > 1.2) follow.yaw += dt * 0.35
    else follow.yaw += Math.atan2(Math.sin(Math.PI - follow.yaw), Math.cos(Math.PI - follow.yaw)) * (1 - Math.exp(-dt * 1.2))
    // the unit's heading, smoothed: a turn swings the camera round behind it
    const want = facing(follow.id, u)
    const dh = Math.atan2(Math.sin(want - follow.h), Math.cos(want - follow.h))
    follow.h += dh * (1 - Math.exp(-dt * 3))
    tg.lerp(chaseTarget(u, follow.h), 1 - Math.exp(-dt * 16))       // close behind even at the demo's speed
    c.copy(chasePos(tg, follow))
  }

  // ---- moving freely: drag to turn, right-drag or Shift+drag to slide, wheel to zoom (OrbitControls); and the keys:
  // W/A/S/D or the arrows slide over the city, Q/E turn around, R/F (or +/-) zoom. Shift: faster.
  const keys = new Set()
  let shift = false
  const MOVE = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'])
  window.addEventListener('keydown', (e) => {
    shift = e.shiftKey
    if (e.code === 'Escape') stopFollow()
    // sliding over the city ends a follow; turning and zooming go on around the unit
    if (follow && /^(Key[WASD]|Arrow)/.test(e.code)) stopFollow()
    if (!MOVE.has(e.code) || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return
    e.preventDefault()
    if (!keys.size) userCam()
    keys.add(e.code)
  })
  window.addEventListener('keyup', (e) => { shift = e.shiftKey; keys.delete(e.code) })
  window.addEventListener('blur', () => keys.clear())
  const ext = world.map.extent
  const moveCam = (dt, fast) => {
    const c = world.camera.position, tg = world.controls.target
    const off = c.clone().sub(tg)
    const dist = off.length()
    const k = (fast ? 1.8 : 0.75) * dt
    const fwd = V(-off.x, 0, -off.z)
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1)
    fwd.normalize()
    const right = V(-fwd.z, 0, fwd.x)
    const step = V()
    const on = (...codes) => codes.some((x) => keys.has(x))
    if (on('KeyW', 'ArrowUp')) step.add(fwd)
    if (on('KeyS', 'ArrowDown')) step.sub(fwd)
    if (on('KeyD', 'ArrowRight')) step.add(right)
    if (on('KeyA', 'ArrowLeft')) step.sub(right)
    if (step.lengthSq()) {
      step.normalize().multiplyScalar(Math.max(60, dist) * k)
      // the target stays over the city (the map file's extent)
      const nx = Math.min(ext.x1, Math.max(ext.x0, tg.x + step.x)), nz = Math.min(ext.z1, Math.max(ext.z0, tg.z + step.z))
      c.x += nx - tg.x; c.z += nz - tg.z; tg.x = nx; tg.z = nz
    }
    const turn = (on('KeyE') ? 1 : 0) - (on('KeyQ') ? 1 : 0)
    if (turn) { off.applyAxisAngle(V(0, 1, 0), turn * (fast ? 1.6 : 0.9) * dt); c.copy(tg).add(off) }
    const zoom = (on('KeyF', 'Minus', 'NumpadSubtract') ? 1 : 0) - (on('KeyR', 'Equal', 'NumpadAdd') ? 1 : 0)
    if (zoom) {
      const d = Math.min(world.controls.maxDistance, Math.max(world.controls.minDistance, dist * (1 + zoom * (fast ? 1.6 : 0.9) * dt)))
      c.copy(tg).add(off.setLength(d))
    }
  }
  hud.on('mute', (m) => sound.setMuted(m))
  hud.on('focus', flyToMarker)
  applyMode()
  if (mode === 'missiles') { world.camera.position.copy(missile.presets.overview.pos); world.controls.target.copy(missile.presets.overview.target); world.controls.update() }

  // idle clock
  const idleClock = () => {
    if (!scenario) return ['--:--:--', 'T−00:00']
    const r = new Run(scenario, speed)
    return [r.clock, r.tplus]
  }

  const paceSaved = {}
  let cinema = false
  let paceAfter = 0
  function setWorldSpeed(next) {
    if (next === speed) return
    speed = next
    hud.setSpeed(speed)
    if (run) run.speed = speed
    if (missile.run) missile.run.speed = speed
    sender.speed(speed)
  }
  // ---- the dashboard: look at a place (the incident it opened); the world that runs says so every 2 s
  window.addEventListener('message', (e) => {
    if (!EMBED || e.origin !== location.origin || e.data?.source !== 'cloud9-console') return
    // the incident opened in the dashboard: look at it (not again when a click here opened it: the camera is there)
    // (force: the judges' tour, which always wants the camera there)
    // (the card moving to a new most-urgent incident by itself does not take a camera the user drives, or a follow)
    if (e.data.type === 'focus' && typeof e.data.lat === 'number' && (e.data.force || now() - lastFly > 2500) && !(e.data.auto && (follow || !cam.auto))) {
      const p = toLocal({ lat: e.data.lat, lng: e.data.lng })
      stopFollow()
      const v = around(V(p.x, 0, p.z), 760, 620, -30)
      if (mode === 'missiles') missile.view(v, 1.6)
      else world.flyTo(v, 1.6)
      cam.pausedUntil = now() + 15000; cam.queue = null
    }
    // a unit picked in the dashboard's list of field teams: follow it here
    if (e.data.type === 'follow' && e.data.unitId) startFollow(e.data.unitId)
    if (e.data.type === 'follow' && e.data.unitId === null) stopFollow()
    // the judges' tour (DemoTour): the world's pace, so the whole story fits in about a minute; reset: back to normal
    // (after: the pace once the battle in the sky is over, so the reports come quickly)
    if (e.data.type === 'pace') {
      const P = missile.P
      if (P && !('tourSky' in paceSaved)) paceSaved.tourSky = P.sky_rate
      if (P) P.sky_rate = e.data.reset ? paceSaved.tourSky : (e.data.sky ?? P.sky_rate)
      setWorldSpeed(e.data.reset ? SPEED[mode] : Number(e.data.speed) || speed)
      paceAfter = e.data.reset ? 0 : Number(e.data.after) || 0
      if (e.data.reset) delete paceSaved.tourSky
    }
    // the tour's camera: a slow orbit whenever the camera is not flying or following (cinema), the automatic director on
    // or off (auto), a named view or place (view), and a shot of every incident in the city at once (frame)
    if (e.data.type === 'cinema') cinema = !!e.data.on
    // the judges' tour: the world without its own buttons and title ('go': all but the salvo button; 'all'; false: back)
    if (e.data.type === 'clean') {
      const h = document.documentElement
      h.classList.toggle('is-clean', !!e.data.on)
      h.classList.toggle('is-clean-go', e.data.on === 'go')
    }
    if (e.data.type === 'auto') { cam.auto = !!e.data.on; hud.setAuto(cam.auto); if (cam.auto) cam.pausedUntil = 0 }
    if (e.data.type === 'view') {
      const name = e.data.name
      const p = mode === 'missiles' ? (name === 'impact' ? missile.impactView() : missile.presets[name] || places[name]) : presets[name] || places[name]
      if (p) {
        stopFollow()
        if (mode === 'missiles') missile.view(p, 2)
        else world.flyTo(p, 2)
        cam.current = name
      }
    }
    if (e.data.type === 'frame' && stateMarks?.spots.size) {
      const pts = [...stateMarks.spots.values()].map((m) => m.g.position)
      const c = pts.reduce((a, q) => a.add(q), V(0, 0, 0)).multiplyScalar(1 / pts.length)
      const r = Math.max(...pts.map((q) => Math.hypot(q.x - c.x, q.z - c.z)))
      const d = Math.max(650, r * 1.8)
      stopFollow()
      const v = around(V(c.x, 0, c.z), d, d * 0.6, -24)
      if (mode === 'missiles') missile.view(v, 2.2)
      else world.flyTo(v, 2.2)
    }
    // the incident on the dashboard's card and the unit its decision would send: bright in 3D too
    if (e.data.type === 'select') stateMarks?.select({ incidentId: e.data.incidentId || null, unitId: e.data.unitId || null })
    // the cyber attack button, now in the dashboard's "כיפת ברזל" panel
    if (e.data.type === 'cyber' && !(mode === 'missiles' && missile.cyberAttack('button'))) hud.toast('מתקפת הסייבר זמינה במהלך מטח')
  })
  setInterval(() => {
    if ((run && !run.finished) || (missile.run && !missile.finished)) holdWorld()
    else dropWorld()
  }, 2000)
  toDashboard({ type: 'ready' })
  sendDome()

  // ---- frame loop
  // Visible: every animation frame advances the world and draws it. A frame counts at most FRAME_MAX_S, so a slow
  // machine (10 frames a second) still runs at the chosen speed, and a long pause is not one giant jump.
  // In a background tab (the commander watching the console) the browser stops animation frames; the world must
  // not stop with them, so a timer advances it by the real time that passed, without drawing.
  const FRAME_MAX_S = 0.1, BACKGROUND_STEP_S = 0.25, BACKGROUND_MAX_S = 30
  let last = now(), frameNo = 0, simT = 0
  const loop = () => {
    const tNow = now()
    const dt = Math.min(FRAME_MAX_S, (tNow - last) / 1000)
    last = tNow
    step(dt)
    requestAnimationFrame(loop)
  }
  setInterval(() => {
    if (!document.hidden) return
    const tNow = now()
    let left = Math.min(BACKGROUND_MAX_S, (tNow - last) / 1000)
    last = tNow
    while (left > 0.001) { const d = Math.min(BACKGROUND_STEP_S, left); step(d, false); left -= d }
  }, 500)
  function step(dt, draw = true) {
    simT += dt
    const t = simT
    const tNow = now()
    frameNo++
    if (mode === 'missiles') {
      missile.update(dt)
      if (missile.finished && !doneNoted) {
        doneNoted = true
        hud.setRunState('done')
        hud.note('כל הדיווחים נשלחו. ממתין להחלטות המפקד בלוח הבקרה: משימה שתאושר שם תצא לדרך כאן', 'info')
      }
    } else if (run) {
      const r = run.tick(dt)
      if (r.quake) { quake.start(); hud.note(`${fmtClock(run.quakeAt, run.off)} — רעידת אדמה. הגלים מגיעים מהמזרח`, 'quake') }
      for (const ev of r.due) fireEvent(ev)
      if (run.finished && !doneNoted) {
        doneNoted = true
        hud.setRunState('done')
        hud.note('כל הדיווחים נשלחו. ממתין להחלטות המפקד בלוח הבקרה: משימה שתאושר שם תצא לדרך כאן', 'info')
        setTimeout(() => requestCam('overview'), 4500)
      }
    }
    // auto camera (the earthquake's sites; the salvo directs its own camera)
    if (cam.queue && tNow > cam.busyUntil) {
      if (cam.queue !== cam.current && mode === 'quake') {
        world.flyTo(presets[cam.queue], 1.7)
        cam.current = cam.queue
        cam.busyUntil = tNow + 1700 + 2600
      }
      cam.queue = null
    }
    if (keys.size) moveCam(dt, shift)
    if (follow) followStep(dt)
    // the tour's slow orbit: around what the camera looks at, never while it flies, follows a unit or the keys move it
    if (cinema) {
      const turn = (!follow || follow.parked) && !keys.size && !world.flying && !(mode === 'missiles' && missile.followOn)
      if (turn !== world.controls.autoRotate) world.controls.autoRotate = turn
      if (turn) world.controls.autoRotateSpeed = mode === 'missiles' && missile.inSalvo ? 0.45 : 1.1
    }
    if (paceAfter && missile.run?.quietAt != null && missile.run.t > missile.run.quietAt) { setWorldSpeed(paceAfter); paceAfter = 0 }
    world.update(dt)
    quake.update(dt)
    traffic.update(dt, t)
    scenes.update(dt, t)
    people.update(dt, t)
    fx.syncFog(world.fog)
    fx.update(dt, t)
    markers.update(t, world.camera)
    stateMarks?.animate(dt)
    dispatch.update(dt, t, world.camera)
    if (frameNo % 3 === 0) {
      if (mode === 'missiles') {
        const [c, tp, ph, sp] = missile.clockInfo()
        hud.setClock(c, tp, ph, missile.run ? sp : `×${speed}`)
      } else if (run) {
        const phase = !run.quaked ? 'העיר שקטה' : quake.active && quake.t < 10 ? 'רעידת אדמה!' : run.finished ? 'כל הדיווחים נשלחו · זמן אמת' : 'דיווחים נכנסים'
        hud.setClock(run.clock, run.tplus, phase, run.finished ? '×1' : `×${run.speed}`)
      } else {
        const [c, tp] = idleClock()
        hud.setClock(c, tp, scenario ? 'מוכן · לחצו ▶' : 'ממתין לשרת', `×${speed}`)
      }
    }
    if (mode === 'quake' && frameNo % 2 === 0) hud.drawSeismo(quake.trace(), quake.active)
    if (mode === 'missiles' && frameNo % 3 === 0) declutter.update({ salvo: missile.inSalvo })
    if (frameNo % 12 === 0) {
      for (const o of world.placeLabels.children) {
        const far = o.position.distanceTo(world.camera.position) > 3400
        const cl = o.element.classList
        cl.toggle('hidden', far && cl.contains('landmark') && !cl.contains('major'))
      }
    }
    if (draw) world.render(dt)
  }
  requestAnimationFrame(loop)

  // debugging handle (read-only use in the console)
  // step(dt) advances the whole simulation by hand (used to test the page while it is in a background tab)
  window.__sim = {
    world, scenes, quake, markers, dispatch, sender, fx, presets, step, start, reset, missile, setMode, startMissiles,
    get run() { return run }, get mode() { return mode }, CALM_SECONDS, fmtClock,
  }
}
