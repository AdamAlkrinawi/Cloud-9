// Scenario clock + a sender that posts the reports to the backend in order.
// Reports are sent exactly as they are in the scenario file (POST /events, one per call).
import { post, get } from '../api.js'

export const SCENARIO_ID = 'scenario-quake'
export const CALM_SECONDS = 3.5 // real seconds of calm city before the quake

const SOURCE_HE = {
  municipal_hotline: 'מוקד 106', police: 'משטרה', field_team: 'צוות שטח', infrastructure: 'חברת החשמל',
  communications: 'מפעיל סלולר', iot: 'חיישנים', social_media: 'רשתות חברתיות', soc: 'SOC', gsoc: 'GSOC',
}

// field teams in this scenario are fire fighters or MDA crews: read it from the report itself
export function sourceHe(ev) {
  if (ev.source === 'field_team') {
    const t = `${ev.title} ${ev.description || ''}`
    if (/כבאות|כבאי|שריפה/.test(t)) return 'כבאות'
    if (/מד״א|מד"א|פצועים|אמבולנס/.test(t)) return 'מד״א'
  }
  return SOURCE_HE[ev.source] || ev.source
}

const offsetOf = (ts) => {
  const m = /([+-])(\d\d):(\d\d)$/.exec(ts || '')
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
}

export const fmtClock = (ms, offMin) => new Date(ms + offMin * 60000).toISOString().slice(11, 19)

export class Run {
  constructor(scenario, speed) {
    this.events = [...scenario.events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    const first = Date.parse(this.events[0].timestamp)
    this.quakeAt = Math.floor(first / 60000) * 60000 // the quake: the minute the first report belongs to (11:40:00)
    this.off = offsetOf(this.events[0].timestamp)
    this.speed = speed
    this.sim = this.quakeAt - CALM_SECONDS * speed * 1000
    this.next = 0
    this.quaked = false
    this.finished = false
  }

  get clock() { return fmtClock(this.sim, this.off) }
  get tplus() {
    const s = Math.round((this.sim - this.quakeAt) / 1000)
    const a = Math.abs(s)
    return `T${s < 0 ? '−' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`
  }
  get total() { return this.events.length }

  // advance; returns {quake, due:[events]}
  tick(dt) {
    const speed = this.finished ? 1 : this.speed
    this.sim += dt * 1000 * speed
    const out = { quake: false, due: [] }
    if (!this.quaked && this.sim >= this.quakeAt) { this.quaked = true; out.quake = true }
    while (this.next < this.events.length && Date.parse(this.events[this.next].timestamp) <= this.sim) {
      out.due.push(this.events[this.next++])
    }
    if (this.next >= this.events.length) this.finished = true
    return out
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const resetPath = (sid, speed) => `/scenario/reset?scenario_id=${encodeURIComponent(sid)}${speed ? `&speed=${speed}` : ''}`

const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new TypeError('timeout') })])

// Sequential job queue. Network errors: keep the job and retry. HTTP errors: report and move on.
export class Sender {
  constructor({ onOnline } = {}) {
    this.q = []
    this.busy = false
    this.gen = 0
    this.onOnline = onOnline
    this.delivered = [] // events the backend has accepted in this run
  }

  clear() { this.q = []; this.gen++; this.delivered = []; this.busy = false }

  // the server switches to the scenario's city; with `speed` its simulated world (units driving, radio, the bodies'
  // answers) runs at the simulator's pace
  reset(scenarioId = SCENARIO_ID, { speed, ...cb } = {}) {
    this.scenarioId = scenarioId
    if (speed) this.pace = speed
    this.push({ kind: 'reset', run: () => post(resetPath(scenarioId, this.pace)), ...cb })
  }

  // the pace changed in the HUD: the server's simulated world follows
  speed(s) {
    this.pace = s
    this.push({ kind: 'speed', run: () => post(`/scenario/speed?speed=${s}`) })
  }

  event(ev, cb = {}) {
    this.push({ kind: 'event', ev, run: () => post('/events', ev), ...cb })
  }

  push(job) { this.q.push(job); this.pump() }

  get pending() { return this.q.length }

  async pump() {
    if (this.busy) return
    this.busy = true
    const gen = this.gen
    while (this.q.length && gen === this.gen) {
      const job = this.q[0]
      try {
        const res = await withTimeout(job.run(), 8000)
        if (gen !== this.gen) break
        this.q.shift()
        if (job.kind === 'event') this.delivered.push(job.ev)
        this.onOnline?.(true)
        job.done?.(res)
      } catch (err) {
        if (gen !== this.gen) break
        if (err instanceof TypeError) {
          this.onOnline?.(false)
          for (const j of this.q) j.waiting?.()
          await sleep(1500)
          continue
        }
        this.q.shift()
        job.fail?.(err)
      }
    }
    if (gen === this.gen) this.busy = false
  }

  // after the backend came back from a restart, put the city and the reports back
  async resync() {
    const sid = this.scenarioId || SCENARIO_ID
    try {
      const st = await withTimeout(get('/scenario/status'), 4000)
      const health = await withTimeout(get('/health'), 4000)
      if (st.scenario_id === sid && health.events >= this.delivered.length) return false
    } catch { return false }
    const again = this.delivered.slice()
    this.delivered = []
    const jobs = [{ kind: 'reset', run: () => post(resetPath(sid, this.pace)) }, ...again.map((ev) => ({ kind: 'event', ev, run: () => post('/events', ev) }))]
    this.q.unshift(...jobs)
    this.pump()
    return true
  }
}
