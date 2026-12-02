// The missile salvo and the Iron Dome batteries, simulated in scenario seconds (t = 0: the launch alert).
//
// Deterministic: the same seed gives the same salvo, the same battery decisions and the same outcome,
// whatever the frame rate. Warheads and carrier buses fly analytic ballistic paths; submunitions and
// debris fly paths integrated once, at a fixed step, with air drag; an interceptor flies a guided curve
// that meets its threat at the point and time its battery predicted. Everything is an event (enter,
// detect, decide, launch, intercept, miss, split, impact, debris) handed to the listeners in time order.
// No rendering here: missilefx.js draws it, missilereports.js turns what happened into reports.
import { rng, toLocal } from './geo.js'

export const G = 9.81

// Used when the scenario's "attack" section leaves something out (data/scenarios/scenario-missiles.json).
export const ATTACK_DEFAULTS = {
  start: '2026-12-02T21:30:00+02:00',
  seed: 1,
  calm_s: 3,
  approach_s: 90,
  sky_rate: 1.5, // how fast the clock runs while missiles are in the sky (1 = real time)
  salvo: {
    missiles: 10,
    splitting: 3,
    window_s: 16,
    from_bearing_deg: 85,
    bearing_spread_deg: 16,
    entry_altitude_m: 26000,
    entry_range_m: 22000,
    flight_s: [18, 22],
    aim_sigma_m: 950,
    aim: [{ name: 'מרכז העיר', lat: 31.2457, lng: 34.7999, weight: 1 }],
  },
  splitting: {
    split_altitude_m: [7800, 9200],
    submunitions: [8, 12],
    spread_mps: [25, 70],
    terminal_mps: 240,
    dud_rate: 0.12,
  },
  iron_dome: {
    batteries: [],
    reload_s: 40,
    launch_interval_s: 1.2,
    interceptor_speed_mps: 950,
    boost_s: 2,
    min_intercept_altitude_m: 1200,
    max_intercept_altitude_m: 7500,
    max_range_m: 8500,
    detect_delay_s: 0.8,
    decide_delay_s: 1.2,
    kill_probability: { warhead: 0.62, bus: 0.62, submunition: 0.8 },
    interceptors_per_threat: { warhead: 2, bus: 2, submunition: 1 },
    preferred_intercept_altitude_m: [3200, 7000],
    defended_radius_m: 150,
  },
  debris: { terminal_mps: [170, 260] },
  // the cyber attack on the power grid during the salvo (blackout.js): at at_s (scenario seconds after the
  // alert) when auto, or when the HUD button is pressed; dark_half: east | west | north | south
  cyber_power: { auto: true, at_s: 96, dark_half: 'east', target: 'svc-power-scada', substations: ['svc-power-sub-d', 'svc-power-sub-n'] },
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
function merge(base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    if (k.startsWith('_')) continue
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v
  }
  return out
}
const range = (r, R) => (Array.isArray(r) ? r[0] + (r[1] - r[0]) * R() : r)

// the scenario's "attack" section with defaults, positions in local metres
export function attackParams(scenario) {
  const P = merge(ATTACK_DEFAULTS, scenario?.attack || {})
  P.salvo.aim = (P.salvo.aim || []).map((a) => ({ ...a, ...toLocal(a), weight: a.weight ?? 1 }))
  if (!P.salvo.aim.length) P.salvo.aim = [{ name: 'מרכז העיר', x: 0, z: 0, weight: 1 }]
  P.iron_dome.batteries = (P.iron_dome.batteries || []).map((b, i) => ({
    id: b.id || `B${i + 1}`, name: b.name || `סוללה ${i + 1}`, launchers: 3, rounds_per_launcher: 4, spare_rounds: 4,
    ...b, ...toLocal(b),
  }))
  return P
}

// ---- trajectories -------------------------------------------------------------------------------

// gravity only (warheads, carrier buses): analytic, exact at any time
class Ballistic {
  // from p0 at t0 to land on (x1, 0, z1) at t1
  constructor(p0, t0, x1, z1, t1) {
    const T = t1 - t0
    this.p0 = { ...p0 }
    this.t0 = t0
    this.v0 = { x: (x1 - p0.x) / T, y: (0 - p0.y) / T + 0.5 * G * T, z: (z1 - p0.z) / T }
    this.tEnd = t1
  }
  pos(t, o) {
    const d = t - this.t0
    o.x = this.p0.x + this.v0.x * d
    o.y = this.p0.y + this.v0.y * d - 0.5 * G * d * d
    o.z = this.p0.z + this.v0.z * d
    return o
  }
  vel(t, o) {
    const d = t - this.t0
    o.x = this.v0.x; o.y = this.v0.y - G * d; o.z = this.v0.z
    return o
  }
  // time when the path comes down through altitude h
  timeAt(h) {
    const { p0, v0 } = this
    const disc = v0.y * v0.y + 2 * G * (p0.y - h)
    return this.t0 + (v0.y + Math.sqrt(Math.max(0, disc))) / G
  }
}

// with quadratic air drag (submunitions, debris): integrated once at a fixed step, then sampled
const STEP = 0.02
class Dragged {
  constructor(p0, v0, t0, terminal, maxT = 120) {
    const k = G / (terminal * terminal)
    const s = [p0.x, p0.y, p0.z]
    let x = p0.x, y = p0.y, z = p0.z, vx = v0.x, vy = v0.y, vz = v0.z, t = 0
    while (y > 0 && t < maxT) {
      const sp = Math.hypot(vx, vy, vz)
      vx -= k * sp * vx * STEP
      vy -= (G + k * sp * vy) * STEP
      vz -= k * sp * vz * STEP
      x += vx * STEP; y += vy * STEP; z += vz * STEP; t += STEP
      s.push(x, y, z)
    }
    const n = s.length / 3
    // land exactly on the ground between the last two samples
    const y0 = s[(n - 2) * 3 + 1], y1 = s[(n - 1) * 3 + 1]
    const f = y0 - y1 > 1e-6 ? y0 / (y0 - y1) : 1
    const lx = s[(n - 2) * 3] + (s[(n - 1) * 3] - s[(n - 2) * 3]) * f
    const lz = s[(n - 2) * 3 + 2] + (s[(n - 1) * 3 + 2] - s[(n - 2) * 3 + 2]) * f
    s[(n - 1) * 3] = lx; s[(n - 1) * 3 + 1] = 0; s[(n - 1) * 3 + 2] = lz
    this.s = new Float32Array(s)
    this.n = n
    this.t0 = t0
    this.tEnd = t0 + (n - 2 + f) * STEP
    this.land = { x: lx, z: lz }
  }
  pos(t, o) {
    const u = Math.max(0, (t - this.t0) / STEP)
    let i = Math.floor(u)
    if (i >= this.n - 1) { i = this.n - 2 }
    const f = Math.min(1, u - i), s = this.s, a = i * 3, b = a + 3
    o.x = s[a] + (s[b] - s[a]) * f
    o.y = s[a + 1] + (s[b + 1] - s[a + 1]) * f
    o.z = s[a + 2] + (s[b + 2] - s[a + 2]) * f
    return o
  }
  vel(t, o) {
    const u = Math.max(0, (t - this.t0) / STEP)
    const i = Math.min(this.n - 2, Math.floor(u)), s = this.s, a = i * 3, b = a + 3
    o.x = (s[b] - s[a]) / STEP; o.y = (s[b + 1] - s[a + 1]) / STEP; o.z = (s[b + 2] - s[a + 2]) / STEP
    return o
  }
  timeAt(h) {
    const s = this.s
    for (let i = 1; i < this.n; i++) {
      if (s[i * 3 + 1] <= h) {
        const y0 = s[(i - 1) * 3 + 1], y1 = s[i * 3 + 1]
        return this.t0 + (i - 1 + (y0 - h) / Math.max(1e-6, y0 - y1)) * STEP
      }
    }
    return this.tEnd
  }
}

// interceptor: a quadratic Bezier from the launcher, rising steeply and curving onto the predicted
// meeting point; boosts to speed, then coasts, arriving exactly at tHit
class Guided {
  constructor(from, to, t0, t1, boost) {
    this.t0 = t0
    this.t1 = t1
    const dx = to.x - from.x, dz = to.z - from.z, dh = Math.hypot(dx, dz) || 1
    this.b0 = { ...from }
    this.b1 = { x: from.x + (dx / dh) * dh * 0.16, y: from.y + Math.max(400, to.y * 0.72), z: from.z + (dz / dh) * dh * 0.16 }
    this.b2 = { ...to }
    // arc-length table
    const N = 32
    this.lut = new Float32Array(N + 1)
    let L = 0, p = this._bez(0, {}), q = {}
    for (let i = 1; i <= N; i++) {
      this._bez(i / N, q)
      L += Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z)
      this.lut[i] = L
      p = { ...q }
    }
    this.L = L
    const T = t1 - t0
    this.boost = Math.min(boost, T * 0.6)
    this.v = L / (T - this.boost / 2) // boost linearly to v, then hold
  }
  _bez(u, o) {
    const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u
    o.x = a * this.b0.x + b * this.b1.x + c * this.b2.x
    o.y = a * this.b0.y + b * this.b1.y + c * this.b2.y
    o.z = a * this.b0.z + b * this.b1.z + c * this.b2.z
    return o
  }
  dist(t) {
    const d = Math.max(0, Math.min(t, this.t1) - this.t0)
    return d < this.boost ? (0.5 * this.v * d * d) / this.boost : 0.5 * this.v * this.boost + this.v * (d - this.boost)
  }
  pos(t, o) {
    const s = Math.min(this.L, this.dist(t))
    const lut = this.lut, N = lut.length - 1
    let lo = 0, hi = N
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (lut[m] <= s) lo = m; else hi = m }
    const f = (s - lut[lo]) / Math.max(1e-6, lut[hi] - lut[lo])
    return this._bez((lo + f) / N, o)
  }
  // 0..1: how hard the motor burns (bright during the boost)
  burn(t) {
    const d = t - this.t0
    return d < this.boost ? 1 : Math.max(0.35, 1 - (d - this.boost) / 6)
  }
}

// ---- the salvo -----------------------------------------------------------------------------------

const unit = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l } }
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })

function gauss(R) {
  const u = Math.max(1e-9, R()), v = R()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

// Everything that does not depend on the defence: where each missile comes from and is aimed, when it
// arrives, which ones split and how their submunitions spread.
export function planSalvo(P, seed) {
  const R = rng((seed >>> 0) * 7919 + 101)
  const S = P.salvo, SP = P.splitting
  const n = Math.max(1, Math.round(S.missiles))
  // which missiles carry a splitting warhead
  const order = [...Array(n).keys()]
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
  const splitting = new Set(order.slice(0, Math.min(n, Math.max(0, Math.round(S.splitting)))))
  // arrival times over the window, at least 0.7 s apart
  const enters = [...Array(n)].map(() => R() * S.window_s).sort((a, b) => a - b)
  for (let i = 1; i < n; i++) enters[i] = Math.max(enters[i], enters[i - 1] + 0.7)
  const totalW = S.aim.reduce((s, a) => s + a.weight, 0)
  const missiles = []
  for (let i = 0; i < n; i++) {
    // aim point: one of the targets, with the missile's error
    let w = R() * totalW, a = S.aim[0]
    for (const c of S.aim) { if ((w -= c.weight) <= 0) { a = c; break } }
    const ax = a.x + gauss(R) * S.aim_sigma_m, az = a.z + gauss(R) * S.aim_sigma_m
    const brg = ((S.from_bearing_deg + (R() - 0.5) * S.bearing_spread_deg) * Math.PI) / 180
    // bearing: 0 = from the north, 90 = from the east (x east, z south)
    const dir = { x: Math.sin(brg), z: -Math.cos(brg) }
    const flight = range(S.flight_s, R)
    const tEnter = P.approach_s + enters[i]
    const entry = { x: ax + dir.x * S.entry_range_m, y: S.entry_altitude_m, z: az + dir.z * S.entry_range_m }
    const m = { idx: i, kind: splitting.has(i) ? 'bus' : 'warhead', tEnter, entry, aim: { x: ax, z: az }, target: a.name, tImpact: tEnter + flight }
    if (m.kind === 'warhead') {
      m.path = new Ballistic(entry, tEnter, ax, az, m.tImpact)
    } else {
      m.splitAlt = range(SP.split_altitude_m, R)
      const nSub = Math.round(range(SP.submunitions, R))
      const subs = []
      for (let k = 0; k < nSub; k++) {
        subs.push({ phi: ((k + R() * 0.7) / nSub) * Math.PI * 2, s: range(SP.spread_mps, R), fwd: 1 + (R() - 0.5) * 0.05, dud: R() < SP.dud_rate })
      }
      // aim the bus so that its submunitions come down around the aim point (they are slowed by the air
      // and fall short of where the bus itself would land)
      let bx = ax, bz = az
      for (let it = 0; it < 4; it++) {
        const bus = new Ballistic(entry, tEnter, bx, bz, m.tImpact)
        const ts = bus.timeAt(m.splitAlt)
        const c = new Dragged(bus.pos(ts, {}), bus.vel(ts, {}), ts, SP.terminal_mps)
        bx += ax - c.land.x
        bz += az - c.land.z
      }
      m.path = new Ballistic(entry, tEnter, bx, bz, m.tImpact)
      m.tSplit = m.path.timeAt(m.splitAlt)
      const p = m.path.pos(m.tSplit, {}), v = m.path.vel(m.tSplit, {})
      const fwd = unit(v.x, v.y, v.z)
      const e1 = unit(...Object.values(cross(fwd, { x: 0, y: 1, z: 0 })))
      const e2 = cross(e1, fwd)
      m.subs = subs.map((sb, k) => {
        const lat = { x: (Math.cos(sb.phi) * e1.x + Math.sin(sb.phi) * e2.x) * sb.s, y: (Math.cos(sb.phi) * e1.y + Math.sin(sb.phi) * e2.y) * sb.s, z: (Math.cos(sb.phi) * e1.z + Math.sin(sb.phi) * e2.z) * sb.s }
        const v0 = { x: v.x * sb.fwd + lat.x, y: v.y * sb.fwd + lat.y, z: v.z * sb.fwd + lat.z }
        const path = new Dragged(p, v0, m.tSplit, SP.terminal_mps * (0.92 + 0.16 * ((k * 0.618) % 1)))
        return { k, path, dud: sb.dud, land: path.land, tImpact: path.tEnd }
      })
    }
    missiles.push(m)
  }
  missiles.sort((p, q) => p.tEnter - q.tEnter)
  missiles.forEach((m, i) => { m.id = `T${i + 1}` })
  return missiles
}

// ---- the battle -----------------------------------------------------------------------------------

class Queue {
  constructor() { this.a = []; this.seq = 0 }
  push(t, fn) {
    const a = this.a, e = { t, s: this.seq++, fn }
    a.push(e)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p].t < e.t || (a[p].t === e.t && a[p].s < e.s)) break
      a[i] = a[p]; i = p
    }
    a[i] = e
  }
  peek() { return this.a[0] }
  pop() {
    const a = this.a, top = a[0], last = a.pop()
    if (a.length) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i
        const lt = (x, y) => x.t < y.t || (x.t === y.t && x.s < y.s)
        if (l < a.length && lt(a[l], m === i ? last : a[m])) m = l
        if (r < a.length && lt(a[r], m === i ? last : a[m])) m = r
        if (m === i) break
        a[i] = a[m]; i = m
      }
      a[i] = last
    }
    return top
  }
  get size() { return this.a.length }
}

const TICK = 0.25 // radar / fire-control update, seconds

export class Battle {
  // ground: { builtUp(x, z) -> bool, assess(fact, rng) -> extra facts about an impact } (missilerun.js)
  constructor(P, seed, ground) {
    this.P = P
    this.seed = seed
    this.ground = ground
    this.B = rng((seed >>> 0) * 104729 + 7) // the battle's own dice: kills, debris
    this.E = rng((seed >>> 0) * 15485863 + 3) // what an impact does on the ground
    this.F = rng((seed >>> 0) * 32452843 + 11) // fire control: where it prefers to meet each threat
    this.q = new Queue()
    this.t = -Infinity
    this.listeners = []
    this.threats = [] // every object that can be intercepted or hit the ground
    this.interceptors = []
    this.debris = []
    this.counts = {
      missiles: 0, subs: 0, detected: 0, detectedSubs: 0, intercepted: 0, interceptedSubs: 0,
      leakedOpen: 0, leakedMissed: 0, impactsBuilt: 0, impactsOpen: 0, duds: 0, debrisBuilt: 0, debrisOpen: 0, fired: 0, selfDestruct: 0,
    }
    this.log = []
    const D = P.iron_dome
    this.batteries = D.batteries.map((b) => ({
      id: b.id, name: b.name, x: b.x, z: b.z, spare: b.spare_rounds, fired: 0,
      launchers: [...Array(b.launchers)].map((_, i) => ({ i, ready: b.rounds_per_launcher, cap: b.rounds_per_launcher, nextAt: -Infinity, reloadUntil: -Infinity })),
    }))
    this.missiles = planSalvo(P, seed)
    this.counts.missiles = this.missiles.length
    for (const m of this.missiles) {
      const th = this._threat(m.id, m.kind, m.path, m.tEnter, m.kind === 'bus' ? m.path.tEnd : m.tImpact, m.aim, null)
      th.missile = m
      if (m.kind === 'bus') th.tSplit = m.tSplit
      this.q.push(m.tEnter, () => this._enter(th))
    }
    this.q.push(0, () => this._emit('alert', { t: 0, missiles: this.missiles.length }))
    this.lastEvent = Math.max(...this.missiles.map((m) => (m.kind === 'bus' ? Math.max(...m.subs.map((s) => s.tImpact)) : m.tImpact)))
    this.quiet = false
    this.ticking = false
  }

  on(l) { this.listeners.push(l); return this }
  _emit(name, ...a) { for (const l of this.listeners) l[name]?.(...a) }
  _note(t, text, kind = 'info') { this.log.push({ t, text, kind }); this._emit('note', { t, text, kind }) }

  _threat(id, kind, path, tEnter, tImpact, pred, parent) {
    const th = {
      id, kind, path, tEnter, tImpact, pred, parent, state: 'pending', fate: null, detected: false, decision: null,
      inFlight: 0, fired: 0, lastLaunch: -Infinity, built: null, leak: null,
    }
    this.threats.push(th)
    return th
  }

  // advance the simulation to scenario second t
  advance(t) {
    while (this.q.size && this.q.peek().t <= t) {
      const e = this.q.pop()
      this.t = e.t
      e.fn()
    }
    this.t = t
    if (!this.quiet && this.t > 0 && !this.q.size && !this._busy()) {
      this.quiet = true
      this._emit('quiet', { t: this.t })
    }
  }

  _busy() {
    return this.threats.some((th) => th.state === 'flying') || this.interceptors.some((i) => i.state === 'flying') || this.debris.some((d) => d.state === 'falling')
  }

  // ---- radar and fire control
  _startTicks() {
    if (this.ticking) return
    this.ticking = true
    const tick = (n) => {
      const t = n * TICK
      this._tick(t)
      if (this.threats.some((th) => th.state === 'flying' || th.state === 'pending') ) this.q.push((n + 1) * TICK, () => tick(n + 1))
      else this.ticking = false
    }
    const n0 = Math.ceil(this.t / TICK + 1e-9)
    this.q.push(n0 * TICK, () => tick(n0))
  }

  _enter(th) {
    th.state = 'flying'
    this._emit('enter', th)
    this._startTicks()
  }

  _tick(t) {
    const D = this.P.iron_dome
    // reloads
    for (const b of this.batteries) {
      for (const l of b.launchers) {
        if (l.reloadUntil > -Infinity && t >= l.reloadUntil) {
          const n = Math.min(l.cap, b.spare)
          l.ready = n; b.spare -= n; l.reloadUntil = -Infinity
          this._emit('reloaded', { battery: b, launcher: l, t })
        }
      }
    }
    // detection, then the decision
    for (const th of this.threats) {
      if (th.state !== 'flying') continue
      if (!th.detected && t >= th.tEnter + D.detect_delay_s) {
        th.detected = true
        th.tDetect = t
        if (th.kind === 'submunition') this.counts.detectedSubs++
        else this.counts.detected++
        th.built = this.ground.defended ? this.ground.defended(th.pred.x, th.pred.z) : this.ground.builtUp(th.pred.x, th.pred.z)
        th.prefAlt = range(D.preferred_intercept_altitude_m, this.F)
        this._emit('detect', th)
      }
      if (th.detected && !th.decision && t >= th.tDetect + D.decide_delay_s) {
        th.decision = th.built ? 'engage' : 'ignore'
        this._emit('decide', th)
      }
    }
    // fire control: the most urgent threats first
    const want = this.threats
      .filter((th) => th.state === 'flying' && th.decision === 'engage' && !th.leak && th.inFlight < (D.interceptors_per_threat[th.kind] ?? 1) && t - th.lastLaunch >= 0.6)
      .sort((a, b) => a.tImpact - b.tImpact)
    for (const th of want) {
      const shot = this._bestShot(th, t)
      if (shot) this._launch(th, shot, t)
      else if (th.kind !== 'bus' && th.inFlight === 0 && !this._canStillEngage(th, t)) {
        th.leak = this._anyRounds() ? (th.fired ? 'missed' : 'unreachable') : 'saturated'
        this._emit('leak', th)
      }
    }
  }

  _anyRounds() { return this.batteries.some((b) => b.spare > 0 || b.launchers.some((l) => l.ready > 0)) }

  // could some battery still reach this threat before it is too low, if a launcher were free?
  _canStillEngage(th, t) {
    for (const b of this.batteries) if (this._interceptFrom(b, th, t)) return this._anyRounds()
    return false
  }

  _bestShot(th, t) {
    let best = null
    for (const b of this.batteries) {
      const l = b.launchers.find((x) => x.ready > 0 && t >= x.nextAt && !(x.reloadUntil > t))
      if (!l) continue
      const s = this._interceptFrom(b, th, t)
      if (s && (!best || s.tHit < best.tHit - 0.05 || (Math.abs(s.tHit - best.tHit) <= 0.05 && this._rounds(b) > this._rounds(best.b)))) best = { ...s, b, l }
    }
    return best
  }

  _rounds(b) { return b.spare + b.launchers.reduce((s, l) => s + l.ready, 0) }

  // earliest point where an interceptor launched now from battery b meets threat th
  // (a carrier is engaged only before it opens; a second interceptor aims a little lower than the first)
  _interceptFrom(b, th, t) {
    const D = this.P.iron_dome
    const v = D.interceptor_speed_mps, bs = D.boost_s
    const tEnd = th.kind === 'bus' ? th.tSplit - 0.3 : th.tImpact
    const pref = (th.prefAlt ?? D.max_intercept_altitude_m) - th.fired * 450
    const p = {}
    let first = null
    for (let tau = t + 1.5; tau < tEnd; tau += 0.1) {
      th.path.pos(tau, p)
      if (p.y > D.max_intercept_altitude_m) continue
      if (p.y < D.min_intercept_altitude_m) break
      const gx = p.x - b.x, gz = p.z - b.z
      if (Math.hypot(gx, gz) > D.max_range_m) continue
      const L = Math.hypot(gx, p.y, gz) * 1.12
      const Tf = L <= 0.5 * v * bs ? Math.sqrt((2 * L * bs) / v) : bs + (L - 0.5 * v * bs) / v
      if (t + Tf > tau) continue
      const shot = { tHit: tau, at: { ...p } }
      if (p.y <= pref) return shot
      first ||= shot
    }
    return first
  }

  _launch(th, shot, t) {
    const D = this.P.iron_dome
    const { b, l } = shot
    l.ready--
    l.nextAt = t + D.launch_interval_s
    if (l.ready === 0 && b.spare > 0) l.reloadUntil = t + D.reload_s
    b.fired++
    this.counts.fired++
    th.inFlight++
    th.fired++
    th.lastLaunch = t
    const off = (l.i - (b.launchers.length - 1) / 2) * 28
    const from = { x: b.x + off, y: 4, z: b.z + off * 0.4 }
    const ic = { id: `I${this.interceptors.length + 1}`, battery: b, launcher: l, target: th, tLaunch: t, tHit: shot.tHit, state: 'flying', path: new Guided(from, shot.at, t, shot.tHit, D.boost_s), from }
    this.interceptors.push(ic)
    this._emit('launch', ic)
    this.q.push(shot.tHit, () => this._meet(ic))
  }

  _meet(ic) {
    const th = ic.target
    ic.state = 'done'
    th.inFlight = Math.max(0, th.inFlight - 1)
    const at = ic.path.pos(ic.tHit, {})
    if (th.state !== 'flying') {
      // the target is already gone (killed by the first interceptor, or it split): self-destruct
      ic.result = 'self'
      this.counts.selfDestruct++
      this._emit('selfdestruct', ic, at)
      return
    }
    const pk = this.P.iron_dome.kill_probability[th.kind] ?? 0.8
    if (this.B() < pk) {
      ic.result = 'kill'
      th.state = 'dead'
      th.fate = 'intercepted'
      th.tEnd = ic.tHit
      if (th.kind === 'submunition') this.counts.interceptedSubs++
      else this.counts.intercepted++
      const vel = th.path.vel(ic.tHit, {})
      this._emit('intercept', ic, th, at)
      this._fragments(th, at, vel, ic.tHit)
    } else {
      ic.result = 'miss'
      this._emit('miss', ic, th, at)
    }
  }

  // what is left of an intercepted threat falls: one or two heavy pieces land somewhere
  _fragments(th, at, vel, t) {
    const B = this.B, P = this.P
    const n = th.kind === 'submunition' ? 1 : 2
    for (let k = 0; k < n; k++) {
      const f = 0.3 + 0.25 * B()
      const a = B() * Math.PI * 2, sp = 25 + 60 * B()
      const v0 = { x: vel.x * f + Math.cos(a) * sp, y: vel.y * f + 20 * (B() - 0.3), z: vel.z * f + Math.sin(a) * sp }
      const path = new Dragged(at, v0, t, range(P.debris.terminal_mps, B) * (th.kind === 'submunition' ? 0.8 : 1))
      const d = { id: `${th.id}/d${k + 1}`, of: th, path, tStart: t, tLand: path.tEnd, land: path.land, state: 'falling', heavy: k === 0 && th.kind !== 'submunition' }
      this.debris.push(d)
      this._emit('debrisStart', d)
      this.q.push(d.tLand, () => this._debrisLand(d))
    }
  }

  _debrisLand(d) {
    d.state = 'landed'
    d.built = this.ground.builtUp(d.land.x, d.land.z)
    if (d.built) this.counts.debrisBuilt++
    else this.counts.debrisOpen++
    const fact = this.ground.assess({ type: 'debris', t: d.tLand, x: d.land.x, z: d.land.z, missile: (d.of.parent || d.of).id, of: d.of.id, built: d.built }, this.E)
    d.fact = fact
    this._emit('debris', d, fact)
  }

  // the carrier opens: its submunitions spread
  _split(bus) {
    if (bus.state !== 'flying') return
    bus.state = 'dead'
    bus.fate = 'split'
    bus.tEnd = bus.tSplit
    const m = bus.missile
    const subs = m.subs.map((s) => {
      const th = this._threat(`${m.id}.${s.k + 1}`, 'submunition', s.path, m.tSplit, s.tImpact, s.land, bus)
      th.dud = s.dud
      th.state = 'flying'
      th.tEnter = m.tSplit
      this.counts.subs++
      this.q.push(s.tImpact, () => this._impact(th))
      return th
    })
    bus.children = subs
    this._emit('split', bus, subs, bus.path.pos(m.tSplit, {}))
  }

  _impact(th) {
    if (th.state !== 'flying') return
    th.state = 'dead'
    const land = th.kind === 'submunition' ? th.path.land : { x: th.missile.aim.x, z: th.missile.aim.z }
    const built = this.ground.builtUp(land.x, land.z)
    th.fate = th.dud ? 'dud' : 'impact'
    th.tEnd = th.tImpact
    if (th.dud) this.counts.duds++
    else if (built) this.counts.impactsBuilt++
    else this.counts.impactsOpen++
    if (th.decision === 'ignore' || (!th.decision && !built)) this.counts.leakedOpen++
    else this.counts.leakedMissed++
    const fact = this.ground.assess({
      type: 'impact', t: th.tImpact, x: land.x, z: land.z, kind: th.kind === 'submunition' ? 'submunition' : 'warhead',
      missile: (th.parent || th).id, threat: th.id, exploded: !th.dud, built, engaged: th.decision === 'engage', fired: th.fired, leak: th.leak,
    }, this.E)
    th.fact = fact
    this._emit('impact', th, fact)
  }

  // ---- scheduling that depends on entering: splits and impacts of the missiles themselves
  arm() {
    for (const th of this.threats) {
      if (th.kind === 'bus') this.q.push(th.tSplit, () => this._split(th))
      else if (th.kind === 'warhead') this.q.push(th.tImpact, () => this._impact(th))
    }
    return this
  }
}

// the scenario clock for a salvo: t (scenario seconds since the alert) -> how fast the clock runs.
// Quiet approach at the chosen speed, close to real time while missiles are in the sky (sky: 1.5 by default, so
// every interception can still be followed), fast again for the calls.
export function clockRate(t, { approach, speed, quietAt, sky = 1.5, fast = speed }) {
  if (t < 0) return 1
  const slow = Math.max(1, Math.min(sky, speed))
  const slowFrom = approach - 9, slowTo = approach - 2
  let r
  // before the missiles come into sight nothing is to be seen: that part goes by fast (fast), so they appear soon
  if (t < slowFrom) r = Math.max(speed, fast)
  else if (t < slowTo) r = Math.exp(Math.log(Math.max(speed, fast)) + (Math.log(slow) - Math.log(Math.max(speed, fast))) * ((t - slowFrom) / (slowTo - slowFrom)))
  else r = slow
  if (quietAt != null && t > quietAt) r = Math.max(r, Math.min(speed, Math.exp(Math.log(slow) + (Math.log(speed) - Math.log(slow)) * Math.min(1, (t - quietAt) / 6))))
  return Math.max(1, r)
}
