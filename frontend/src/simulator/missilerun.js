// The missile salvo mode of the simulator: night over Beer Sheva, the siren, the salvo and the Iron
// Dome batteries (missiles.js), the effects (missilefx.js), a cyber attack on the power grid that blacks
// out half of the city during the salvo (blackout.js), and the reports that come out of what happened
// (missilereports.js), posted to the backend one by one (POST /events) on the scenario clock.
import * as THREE from 'three'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { Battle, attackParams, clockRate } from './missiles.js'
import { MissileFX } from './missilefx.js'
import { Ground, Reporter } from './missilereports.js'
import { NightLook } from './night.js'
import { Blackout } from './blackout.js'
import { fmtClock } from './reports.js'
import { toLocal, clamp } from './geo.js'

export const MISSILE_ID = 'scenario-missiles'
const V = (x, y, z) => new THREE.Vector3(x, y, z)

const offsetOf = (ts) => {
  const m = /([+-])(\d\d):(\d\d)$/.exec(ts || '')
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
}

// the source as people say it (MDA crews are field teams; the alert comes from the warning system)
export function missileSourceHe(ev) {
  if (ev.source === 'field_team') return /מד״א|פצוע/.test(ev.title) ? 'מד״א' : 'צוות שטח'
  if (ev.source === 'iot') return 'מערך ההתרעה'
  if (ev.source === 'gsoc') return 'GSOC'
  if (ev.source === 'infrastructure') {
    if (/^(חברת החשמל|הפסקת חשמל)/.test(ev.title)) return 'חברת החשמל'
    if (/^תאגיד המים/.test(ev.title)) return 'תאגיד המים'
    if (/^סורוקה/.test(ev.title)) return 'סורוקה'
    return 'תשתיות'
  }
  return { municipal_hotline: 'מוקד 106', police: 'משטרה', social_media: 'רשתות חברתיות' }[ev.source] || ev.source
}

// A flash next to a shiny surface can go past what a half-float buffer holds (Inf); the bloom then spreads
// it over the whole picture as black. This pass, before the bloom, keeps every pixel finite (missiles only).
const SAFE_HDR = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: /* glsl */ `varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
  fragmentShader: /* glsl */ `uniform sampler2D tDiffuse;
varying vec2 vUv;
float safe( float v ) { return v < 300.0 ? max( v, 0.0 ) : ( v >= 300.0 ? 300.0 : 0.0 ); }
void main() {
  vec4 c = texture2D( tDiffuse, vUv );
  gl_FragColor = vec4( safe( c.r ), safe( c.g ), safe( c.b ), c.a );
}`,
}

export class MissileMode {
  constructor({ world, fx, sound, markers, hud, sender, scenes, traffic, cam }) {
    Object.assign(this, { world, fx, sound, markers, hud, sender, scenes, traffic, cam })
    this.night = new NightLook(world)
    this.mfx = new MissileFX({ world, fx, sound })
    this.blackout = new Blackout({ world, sound, night: this.night, mfx: this.mfx })
    this.safePass = new ShaderPass(SAFE_HDR)
    this.safePass.enabled = false
    world.composer.insertPass(this.safePass, 1)
    this.scenario = null
    this.P = null
    this.ground = null
    this.run = null
    this.active = false
    this.seed = null
    this.sentEvents = new Map()
    this.presets = this._presets()
  }

  setScenario(sc) {
    if (!sc) return
    this.scenario = sc
    this.P = attackParams(sc)
    if (this.seed == null) this.seed = Number(new URLSearchParams(location.search).get('seed')) || this.P.seed || 1
    this.ground = new Ground(this.world.map, sc, { defendedRadius: this.P.iron_dome.defended_radius_m })
    this.mfx.buildBatteries(this.P)
    this.mfx.setVisible(this.active)
    if (!this.run) this.blackout.setup({ C: this.P.cyber_power, ground: this.ground, population: sc.city?.population, services: this.ground.services })
    this._vantage()
    this.presets = this._presets()
    if (!this.run) this._cyberHud()
  }

  // the HUD's cyber attack button: 'armed' while a salvo runs, 'hit' once the grid is down
  _cyberHud(state = this.run ? (this.run.cyber ? 'hit' : 'armed') : 'idle') {
    const C = this.P?.cyber_power
    if (!C) { this.hud.setCyber(null); return }
    const a = Math.round(C.at_s || 0)
    const when = C.auto ? `אוטומטית ב-T+${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}` : ''
    if (state === 'hit') {
      const f = this.run.cyber.facts
      this.hud.setCyber('hit', `${f.he} בחושך · כ-${Math.round(f.residents / 1000)} אלף תושבים בלי חשמל`)
    } else this.hud.setCyber(state, state === 'armed' ? (when && !this.run.cyber ? `${when} · או עכשיו` : 'אפשר להפעיל עכשיו') : when ? `${when} במהלך המטח` : 'זמין במהלך המטח')
  }

  // ---- the cyber attack on the power grid (now, or at cyber_power.at_s): half of the city goes dark,
  // and the reports about it are on their way (missilereports.js, powerCut)
  cyberAttack(how = 'button') {
    const run = this.run
    if (!run || run.cyber || !this.P?.cyber_power) return false
    const facts = this.blackout.start()
    if (!facts) return false
    const T = run.t
    run.cyber = { t: T, how, facts }
    run.reporter.powerCut(T, facts)
    if (run.finished) { run.finished = false; this.hud.setAlert('over') }
    this.hud.note(`${fmtClock(run.t0ms + T * 1000, run.off)} — מתקפת סייבר על רשת החשמל: ${facts.he} בחושך, כ-${Math.round(facts.residents / 1000)} אלף תושבים בלי חשמל`, 'cyber')
    this.hud.setCount(run.sent, run.sent + run.reporter.items.length)
    this._cyberHud('hit')
    // the camera: to the dark half, unless the salvo is being filmed
    const action = run.t >= run.firstEnter - 0.5 && (run.quietAt == null || run.t < run.quietAt + 3)
    if (!action) this._shot('city', 2)
    return true
  }

  get ready() { return !!this.P }

  // camera positions for this mode
  _presets() {
    const bat = this.P?.iron_dome.batteries || []
    const b0 = bat[0] || { x: 3700, z: -300 }
    const around = (c, dist, h, deg) => {
      const a = (deg * Math.PI) / 180
      return { target: c.clone(), pos: V(c.x + Math.sin(a) * dist, c.y + h, c.z + Math.cos(a) * dist) }
    }
    return {
      overview: { target: V(700, 0, -300), pos: V(-2600, 2300, 3400) },
      city: { target: V(900, 250, -700), pos: V(-2700, 650, 2700) },
      wide: around(V(900, 150, -600), 1900, 1150, -70),  // the tour's opening: the same framing as the salvo's first shot
      sky: this._skyView(),
      dome: around(V(b0.x, 10, b0.z), 330, 120, -120),
      impact: null,
      around,
    }
  }

  // from the vantage point: the city below, the sky to the east where a salvo comes in
  _skyView() {
    if (!this.vantage) return { target: V(3600, 3800, -900), pos: V(-2900, 160, 2300), fov: 45 }
    return this._composed(0)
  }

  activate() {
    this.active = true
    this.safePass.enabled = true
    for (const L of this.world.lightPool) L.visible = true
    this.night.set(true)
    this.world.skyLook = true
    this.world.controls.maxDistance = 16000
    this.mfx.setVisible(true)
  }

  deactivate() {
    this.reset()
    this.active = false
    this.night.set(false)
    this.world.skyLook = false
    this.world.controls.maxPolarAngle = Math.PI * 0.46
    this.world.controls.maxDistance = 9500
    this.mfx.setVisible(false)
    for (const L of this.world.lightPool) { L.visible = false; L.intensity = 0 }
    this.safePass.enabled = false
  }

  // ---- a run
  start({ seed, speed }) {
    if (!this.P) return false
    if (seed != null) this.seed = seed
    this.reset()
    const P = this.P
    const battle = new Battle(P, this.seed, this.ground)
    const reporter = new Reporter({ ground: this.ground, P, seed: this.seed, population: this.scenario.city?.population || 215000 })
    const run = (this.run = {
      battle, reporter, speed, t: -Math.min(P.calm_s ?? 0.6, 0.6), vt: -Math.min(P.calm_s ?? 0.6, 0.6), quietAt: null, sent: 0, firstEnter: battle.missiles[0].tEnter,
      t0ms: Date.parse(P.start), off: offsetOf(P.start), alerted: false, siren: null, finished: false, doneNoted: false, shotUntil: 0, sites: [],
      seed: this.seed, focus: null, lastImpact: null, impacts: [],
    })
    this.mfx.attach(battle)
    battle.on({
      impact: (th, f) => {
        reporter.impact(th, f)
        if (f.exploded) {
          run.lastImpact = { x: f.x, z: f.z, t: th.tImpact, big: th.kind === 'warhead', built: f.built, damage: f.damage }
          run.impacts.push(run.lastImpact)
        }
        this._noteImpact(th, f)
      },
      split: (bus, subs) => { reporter.split(bus, subs); this.hud.note(`${fmtClock(run.t0ms + bus.tSplit * 1000, run.off)} — ${bus.id} התפצל ל-${subs.length} תת-חימושים`, 'missile') },
      intercept: (ic, th) => reporter.gone(th),
      debris: (d, f) => reporter.debrisLanded(d, f),
      quiet: () => {
        reporter.quiet()
        run.quietAt = battle.t
        this.hud.note(`${fmtClock(run.t0ms + battle.t * 1000, run.off)} — כל האיומים נחתו או יורטו. הדיווחים מהשטח בדרך`, 'info')
      },
    })
    battle.arm()
    reporter.alert(battle.missiles.length)
    this.hud.setMissileStats(this._stats())
    this._cyberHud('armed')
    this.traffic?.reset()
    return true
  }

  _noteImpact(th, f) {
    const run = this.run
    if (!f.exploded) return
    if (th.kind === 'warhead' && f.built) {
      const what = f.collapse ? 'בניין קרס' : f.damage >= 2 ? 'נזק כבד' : 'נזק'
      this.hud.note(`${fmtClock(run.t0ms + th.tImpact * 1000, run.off)} — פגיעת טיל ${th.id} ב${f.area.startsWith('ה') ? f.area.slice(1) : f.area}: ${what}${f.fire ? ', שריפה' : ''}`, 'quake')
    }
  }

  reset() {
    const r = this.run
    r?.siren?.stop(0.4)
    this.run = null
    this.followAim = null
    this.fovGoal = 45
    if (this.world.camera.fov !== 45) { this.world.camera.fov = 45; this.world.camera.updateProjectionMatrix() }
    this.mfx.reset() // before the grid: a building hit after the blackout keeps the dark it had
    this.blackout.reset()
    this.sentEvents.clear()
    this.hud.setAlert(null)
    this.hud.setMissileStats(null)
    this._cyberHud('idle')
  }

  get running() { return !!this.run && !this.run.finished }
  // from the siren until shortly after the last threat is down (the labels are thinned out meanwhile)
  get inSalvo() { const r = this.run; return !!r && r.t >= 0 && (r.quietAt == null || r.t < r.quietAt + 20) }
  get finished() { return !!this.run?.finished }

  // ---- per frame
  update(dt) {
    const run = this.run
    this.night.update(dt)
    if (!run) { this._fovStep(dt); this.mfx.update(dt, 0, this.world.camera); return }
    const P = this.P
    // every report sent: real time, as the HUD says (a cyber attack launched then brings the fast clock back)
    const rate = run.t < 0 || run.finished ? 1 : clockRate(run.t, { approach: Math.min(P.approach_s, run.firstEnter + 1), speed: run.speed, quietAt: run.quietAt, sky: P.sky_rate, fast: 60 })
    run.rate = rate
    run.t += dt * rate
    // what is drawn follows the battle; once all is down it ages in real time (the clock runs fast for the reports)
    if (run.quietAt == null) run.vt = run.t
    else run.vt += dt
    // the alert: sirens across the city, the first report
    if (!run.alerted && run.t >= 0) {
      run.alerted = true
      run.siren = this.sound.airRaid()
      this.hud.setAlert('red')
      this.hud.note(`${fmtClock(run.t0ms, run.off)} — צבע אדום בבאר שבע: שיגור טילים ממזרח`, 'quake')
      this.traffic?.stopAll()
      if (this.cam.auto()) this._cityShot(2.4)
    }
    if (run.siren && run.t > run.firstEnter + 9) { run.siren.stop(4); run.siren = null }
    run.battle.advance(run.t)
    // the cyber attack on the power grid, when its time comes (the HUD button can bring it earlier)
    const C = P.cyber_power
    if (C?.auto && !run.cyber && run.t >= C.at_s) this.cyberAttack('auto')
    this.blackout.update(dt)
    if (run.quietAt != null && run.t > run.quietAt + 2 && this.hud.alertState === 'red') this.hud.setAlert('over')
    // reports due on the scenario clock
    for (const it of run.reporter.takeDue(run.t)) this._send(it)
    if (!run.finished && run.quietAt != null && !run.reporter.items.length && this.sender.pending === 0) {
      run.finished = true
      this.hud.setAlert('done')
    }
    this.mfx.update(dt, run.vt, this.world.camera)
    this._director(dt)
    if ((this._statsTick = (this._statsTick || 0) + 1) % 6 === 0) this.hud.setMissileStats(this._stats())
  }

  _send(item) {
    const run = this.run
    const id = `M${++run.sent}`
    const ev = { id, ...item.ev }
    this.sentEvents.set(id, ev)
    const source = missileSourceHe(ev)
    const pos = this.markerPos(ev)
    const m = this.markers.add(ev, pos, { source, onClick: () => this.focusEvent(id) })
    const row = this.hud.addReport(ev, source, ev.timestamp.slice(11, 19))
    this.sound.ping(ev.severity_reported >= 5)
    this.hud.setCount(run.sent, run.sent + run.reporter.items.length)
    if (ev.location && item.site) this._siteShot(pos, item.site)
    else if (ev.location && !run.topShot) this._topShot(pos)
    this.sender.event(ev, {
      done: (res) => { m.setResult(res); row.result(res) },
      fail: (err) => { m.setError('שגיאה'); row.error(err.message) },
      waiting: () => { m.setQueued(); row.queued() },
    })
  }

  markerPos(ev) {
    if (ev.location) { const p = toLocal(ev.location); return V(p.x, 0, p.z) }
    const c = this.world.lm?.municipality?.center
    return c ? V(c.x, 0, c.z) : V(0, 0, 0)
  }

  focusEvent(id) {
    const ev = this.sentEvents.get(id)
    if (!ev) return
    const p = this.markerPos(ev)
    this.view(this.presets.around(p, ev.location ? 520 : 2600, ev.location ? 330 : 1900, -28), 1.6)
    this.cam.pause(12000)
  }

  // the commander's task is done at a site (dispatch.js): the fire there goes out, the bomblet is removed
  resolve({ eventIds = [], resourceType }) {
    for (const id of eventIds) {
      const ev = this.sentEvents.get(id)
      if (!ev?.location) continue
      const p = toLocal(ev.location)
      if (resourceType === 'fire_team') this.mfx.extinguishNear(p.x, p.z)
      if (resourceType === 'security_patrol' && ev.category === 'security') this.mfx.clearUxoNear(p.x, p.z)
    }
  }

  // the worst place hit so far (the HUD's "impact site" camera button)
  impactView() {
    const imp = this.run?.impacts || []
    if (!imp.length) return null
    const score = (i) => (i.built ? 10 : 0) + (i.big ? 5 : 0) + i.damage
    const w = imp.reduce((a, b) => (score(b) > score(a) ? b : a))
    return this.presets.around(V(w.x, 6, w.z), w.big ? 420 : 520, w.big ? 240 : 320, -24)
  }

  // ---- camera: the city, the sky to the east when the siren starts, then the action, then the sites.
  // The salvo is filmed from one place behind the city (seen from the launchers), ~1.2 km up and ~4.6 km
  // from its centre: the city in the lower part of the frame, the sky above it where the salvo comes down.
  // During the salvo the camera only turns a little towards the action; the framing stays.
  _vantage() {
    const P = this.P
    const aim = P.salvo.aim
    const W = aim.reduce((s, a) => s + a.weight, 0) || 1
    const cx = aim.reduce((s, a) => s + a.x * a.weight, 0) / W, cz = aim.reduce((s, a) => s + a.z * a.weight, 0) / W
    const b = (P.salvo.from_bearing_deg * Math.PI) / 180
    const fx = Math.sin(b), fz = -Math.cos(b) // from the city towards the launchers
    this.city = V(cx, 0, cz)
    this.vantage = V(cx - fx * 4600 - fz * 1600, 1150, cz - fz * 4600 + fx * 1600)
    this.baseYaw = Math.atan2(cz - this.vantage.z, cx - this.vantage.x)
    this.yawNow = 0
  }

  // the horizon a little below the middle of the frame: the city under it, the sky over it
  _composed(yaw = 0) {
    const pitch = (4 * Math.PI) / 180
    const a = this.baseYaw + yaw
    const dir = V(Math.cos(pitch) * Math.cos(a), Math.sin(pitch), Math.cos(pitch) * Math.sin(a))
    return { pos: this.vantage.clone(), target: this.vantage.clone().addScaledVector(dir, 4000), fov: 63 }
  }

  // a camera position for the HUD buttons and the report sites (field of view back to normal)
  view(p, dur = 1.6) {
    if (!p) return
    this.world.flyTo(p, dur)
    this.fovGoal = p.fov || 45
    this.followOn = false
  }

  _shot(name, dur = 1.8) {
    if (!this.cam.auto()) return
    let p = this.presets[name]
    if (name === 'sky' && this.vantage) { this.yawNow = 0; p = this._composed(0) } // the alert: the city below, the sky to the east
    if (!p) return
    this.view(p, dur)
    this.run && (this.run.shotUntil = performance.now() + dur * 1000 + 600)
  }

  // a report from a place: the camera looks at it from above (the first one at once, the next ones in turn)
  _siteShot(pos, site) {
    const run = this.run
    if (!this.cam.auto() || !run) return
    if (!run.topShot) { this._topShot(pos, site?.kind === 'warhead'); return }
    if (run.quietAt == null || performance.now() < run.shotUntil) return
    const tg = this.world.controls.target
    if (Math.hypot(tg.x - pos.x, tg.z - pos.z) < 160 && tg.y < 200) return
    this._topShot(pos, site.kind === 'warhead')
  }

  // from the top: high over the place, looking down at it, a little tilted so the buildings keep their shape
  _topShot(pos, big = true) {
    const run = this.run
    if (!this.cam.auto() || !run) return
    const h = big ? 820 : 720
    this.view({ target: V(pos.x, 0, pos.z), pos: V(pos.x + h * 0.08, h, pos.z + h * 0.27) }, 2.6)
    run.topShot = true
    run.shotUntil = performance.now() + 2600 + 5000
  }

  // where the salvo falls: what has hit, and where the rest are headed, seen high and at a slant
  _areaShot() {
    const run = this.run
    const pts = run.impacts.map((i) => ({ x: i.x, z: i.z }))
    for (const th of run.battle.threats) if (th.kind !== 'submunition' && th.pred && th.fate !== 'intercepted') pts.push(th.pred)
    if (!pts.length) return false
    // not the average of the points (that can be an empty block between them): the hit with the most other hits and
    // incoming missiles around it, and the ones near it
    const real = run.impacts.length ? run.impacts.map((i) => ({ x: i.x, z: i.z })) : pts
    const near = (p) => pts.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 700)
    const best = real.reduce((a, p) => (near(p).length > near(a).length ? p : a), real[0])
    const group = near(best)
    const c = group.reduce((a, q) => ({ x: a.x + q.x / group.length, z: a.z + q.z / group.length }), { x: 0, z: 0 })
    const spread = Math.max(...group.map((q) => Math.hypot(q.x - c.x, q.z - c.z)))
    const d = Math.min(1000, Math.max(650, spread * 1.2))
    this.view(this.presets.around(V(c.x, 0, c.z), d * 0.72, d * 0.78, -55), 3.2)
    run.shotUntil = performance.now() + 3200 + 4000
    return true
  }

  _fovStep(dt) {
    const c = this.world.camera
    const goal = this.fovGoal ?? 45
    if (Math.abs(c.fov - goal) < 0.02) return
    c.fov += (goal - c.fov) * (1 - Math.exp(-dt / 0.7))
    c.updateProjectionMatrix()
  }

  _director(dt) {
    this._fovStep(dt)
    const run = this.run
    if (!run || !this.cam.auto()) { this.followOn = false; return }
    const now = performance.now()
    const B = run.battle
    // the show, in real seconds from the first missile in sight: ten seconds of missiles, then the impact area
    if (run.seenAt == null && run.vt >= run.firstEnter) run.seenAt = now
    const shown = run.seenAt == null ? -1 : (now - run.seenAt) / 1000
    const drift = () => { const c = this.world.controls; c.autoRotate = !this.world.flying; c.autoRotateSpeed = 0.5 }
    if (run.topShot) { this.followOn = false; drift(); return }  // a report came in: its shot from above holds, drifting
    if (shown >= 7 && !run.areaShot) { run.areaShot = this._areaShot() || shown >= 11; this.followOn = false; return }
    if (run.areaShot) {
      // the sky is quiet and no report took the camera yet: the most damaged site, from above
      if (run.quietAt != null && !run.afterShot && now > run.shotUntil) {
        run.afterShot = true
        const site = run.reporter.sites.filter((x) => x.kind === 'warhead').sort((a, b) => b.facts[0].damage - a.facts[0].damage)[0]
        if (site) this._topShot(V(site.x, 0, site.z))
      }
      this.followOn = false
      drift()
      return
    }
    if (shown >= 0) { if (!this.world.flying) this._followCity(dt, shown); return }
    const action = run.t >= run.firstEnter - 0.5 && (run.quietAt == null || run.t < run.quietAt + 3)
    if (!action) {
      // the action is over: look at what was hit
      if (run.quietAt != null && !run.afterShot && now > run.shotUntil) {
        run.afterShot = true
        const site = run.reporter.sites.filter((s) => s.kind === 'warhead').sort((a, b) => b.facts[0].damage - a.facts[0].damage)[0] || run.reporter.sites.find((s) => s.kind === 'submunition')
        if (site) {
          this.view(this.presets.around(V(site.x, 6, site.z), 460, 260, -24), 2.4)
          run.shotUntil = now + 2400 + 6000
        } else this.fovGoal = 45
        this.followOn = false
      }
      return
    }
    if (this.world.flying && now < run.shotUntil) return
    // follow: turn (at most ~9°) towards what is in the air and what just hit the ground
    const V0 = this.vantage
    let sum = 0, wsum = 0
    const add = (x, z, k) => {
      let a = Math.atan2(z - V0.z, x - V0.x) - this.baseYaw
      a = Math.atan2(Math.sin(a), Math.cos(a))
      sum += a * k; wsum += k
    }
    const p = { x: 0, y: 0, z: 0 }
    for (const th of B.threats) {
      if (th.state !== 'flying' || run.vt < th.tEnter) continue
      th.path.pos(run.vt, p)
      add(p.x, p.z, th.kind === 'submunition' ? 0.3 : 1)
    }
    for (const ic of B.interceptors) if (ic.state === 'flying') { ic.path.pos(run.vt, p); add(p.x, p.z, 0.5) }
    for (const i of run.impacts) if (run.t - i.t < 4) add(i.x, i.z, i.big ? 2 : 0.6)
    const yaw = wsum ? clamp(sum / wsum, -0.16, 0.16) : 0
    const k = 1 - Math.exp(-dt / (this.followOn ? 2.2 : 0.9))
    this.followOn = true
    this.yawNow += (yaw - this.yawNow) * Math.min(1, dt / 2.5)
    const f = this._composed(this.yawNow)
    this.world.controls.target.lerp(f.target, k)
    this.world.camera.position.lerp(f.pos, k)
    this.fovGoal = f.fov
  }

  // where the salvo is coming down: the predicted impact points of the missiles in the air (the closer to impact,
  // the more it weighs) and what hit in the last seconds; before any is in the air, where all of them are headed
  _aimAtCity() {
    const run = this.run, B = run.battle
    let sx = 0, sz = 0, w = 0
    for (const th of B.threats) {
      if (th.kind === 'submunition' || !th.pred || th.state !== 'flying' || run.vt < th.tEnter) continue
      const k = 1 / Math.max(0.6, th.tImpact - run.vt)
      sx += th.pred.x * k; sz += th.pred.z * k; w += k
    }
    for (const i of run.impacts) if (run.t - i.t < 6) { sx += i.x * 0.8; sz += i.z * 0.8; w += 0.8 }
    if (!w) for (const th of B.threats) if (th.kind !== 'submunition' && th.pred) { sx += th.pred.x; sz += th.pred.z; w += 1 }
    return w ? V(sx / w, 0, sz / w) : V(0, 0, 0)
  }

  // at the siren: the city wide and high from the south-west, the horizon and the interceptor trails in the sky above it
  _cityShot(dur = 2.4) {
    const run = this.run
    const c = this._aimAtCity()
    this.followAim = c.clone()
    this.view(this.presets.around(V(c.x, 150, c.z), 1900, 1150, -70), dur)
    this.fovGoal = 55
    run.shotUntil = performance.now() + dur * 1000 + 300
  }

  // the missiles coming down on the city: the camera looks at where they are about to hit, closes in and turns a little,
  // smoothly, over the ten seconds
  _followCity(dt, shown) {
    const aim = this._aimAtCity()
    this.followAim = this.followAim ? this.followAim.lerp(aim, 1 - Math.exp(-dt / 1.4)) : aim
    const e = Math.min(1, shown / 7), ease = e * e * (3 - 2 * e)
    const p = this.presets.around(V(this.followAim.x, 150, this.followAim.z), 1900 - 900 * ease, 1150 - 550 * ease, -70 + 25 * ease)  // a clear push in on where they come down
    const k = 1 - Math.exp(-dt / 0.7)
    this.world.controls.target.lerp(p.target, k)
    this.world.camera.position.lerp(p.pos, k)
    this.fovGoal = 55
    this.followOn = true
  }

  // ---- what the HUD shows
  _stats() {
    const run = this.run
    if (!run) return null
    const B = run.battle
    const th = B.threats.filter((x) => x.detected)
    const ended = B.threats.filter((x) => x.fate === 'impact' || x.fate === 'dud')
    const fmt = (n) => String(n)
    return {
      seed: run.seed,
      alert: this.hud.alertState,
      detected: { missiles: th.filter((x) => x.kind !== 'submunition').length, subs: th.filter((x) => x.kind === 'submunition').length },
      intercepted: B.counts.intercepted + B.counts.interceptedSubs,
      notIntercepted: { open: ended.filter((x) => x.decision !== 'engage').length, missed: ended.filter((x) => x.decision === 'engage').length },
      impacts: { built: ended.filter((x) => x.fate === 'impact' && x.fact?.built).length, open: ended.filter((x) => x.fate === 'impact' && !x.fact?.built).length, duds: ended.filter((x) => x.fate === 'dud').length },
      fired: B.counts.fired,
      batteries: B.batteries.map((b) => ({ id: b.id, name: b.name, ready: b.launchers.reduce((s, l) => s + l.ready, 0), spare: b.spare, cap: b.launchers.reduce((s, l) => s + l.cap, 0) + this.P.iron_dome.batteries.find((x) => x.id === b.id).spare_rounds, reloading: b.launchers.some((l) => l.reloadUntil > -Infinity) })),
      reports: { sent: run.sent, waiting: run.reporter.items.length },
      fmt,
    }
  }

  // the HUD clock: scenario time, time since the alert, what is going on, how fast the clock runs
  clockInfo() {
    const run = this.run
    const P = this.P
    if (!run) {
      if (!P) return ['--:--:--', 'T−00:00', 'ממתין לשרת', '']
      return [fmtClock(Date.parse(P.start), offsetOf(P.start)), 'T−00:00', 'מוכן · לחצו ▶', '']
    }
    const s = Math.round(run.t)
    const a = Math.abs(s)
    const tplus = `T${s < 0 ? '−' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
    let phase
    if (run.t < 0) phase = 'לילה שקט בעיר'
    else if (run.t < run.firstEnter - 1) phase = 'צבע אדום! הטילים בדרך'
    else if (run.quietAt == null) phase = 'מטח טילים — כיפת ברזל מיירטת'
    else if (!run.finished) phase = 'דיווחים נכנסים מהשטח'
    else phase = 'כל הדיווחים נשלחו · זמן אמת'
    const rate = run.rate || 1
    return [fmtClock(run.t0ms + run.t * 1000, run.off), tplus, phase, rate < 1.05 ? '×1' : rate < 2.5 ? `×${Math.round(rate * 10) / 10}` : `×${Math.round(rate)}`]
  }
}
