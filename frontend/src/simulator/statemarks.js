// What the system knows, drawn in the 3D world: everything the dashboard's 2D map draws from the state, over the
// simulated Beer Sheva and on the same coordinates (geo.js toLocal: the projection of the map file).
//  - incidents: one badge per incident and place (map/spots.js, the same grouping as the 2D map), floating above the
//    place on a thin stalk: its danger colour, its category icon, a ring that fills to the ML risk score, ×N when it
//    stands for several reports, and a ring on the ground that marks the area. The most critical incidents and the
//    open one carry their name. A new report drops in, and the ML's reading of it floats beside it for a few seconds:
//    its score, the incident it joined, which run of the ML's loop took it in, and a surge of reports while it lasts.
//  - units: every unit with a place, where its tracker last reported it (resources[].position) or at its base. Between
//    two fixes it moves along its route (map/smooth.js, the same smoothing as the 2D map, never past the newest fix),
//    with the route ahead drawn on the street.
//  - critical sites (power, water, health, communications): their sensitive zone when hit or near the open incident,
//    and what the ML forecast expects to fall next.
//  - the open incident: the links the ML drew between its reports, a report near a critical site, the unit the
//    decision would send.
// Nothing is computed here: it is the state, drawn. A click on an incident opens it in the dashboard and flies there;
// a click on a unit makes the camera follow it; a click on a site flies there.
// Inside the dashboard ("תלת-ממד") these replace the simulator's own markers, so the 3D view shows exactly what the
// system knows; the world itself (buildings, fire, missiles, traffic) goes on underneath.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { RESOURCE_ICON, categoryIcon, serviceIcon, svgIcon } from '../components/icons.jsx'
import { FORECAST_TOP, forecastItems, shortName, whenText } from '../map/forecast.js'
import { Glider, ahead } from '../map/smooth.js'
import { spotsOf } from '../map/spots.js'
import {
  KIND, LEVEL_HE, PHASE, RESOURCE_STATUS, RESOURCE_TYPE, SCOPE, SOURCE, eventLevel, incidentTitle, isFree, shortUnit, taskOfUnit, thousands,
} from '../util.js'
import { toLocal } from './geo.js'

const HEX = { critical: '#ef4444', high: '#f97316', medium: '#94a3b8', low: '#cbd5e1' }
const SITE = '#9fb4d9'
const CLOSED = new Set(['resolved', 'false_alarm'])
const NAMED = 3                                   // the most critical incidents carry their name (and the open one)
const LIFT = [0, 175, 150, 72]                    // how high an incident's badge floats, by tier (metres; towers reach 130)
const RING = { critical: 95, high: 72, medium: 44, low: 36 }   // the ring that marks the area on the ground, metres
const UNIT_H = 36                                 // a unit's chip, just over the street
const SITE_H = 64                                 // a critical site's chip
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const short = (s, n = 30) => (s && s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s || '')
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const local = (p) => toLocal(Array.isArray(p) ? { lat: p[0], lng: p[1] } : p)
const LEVELS = ['critical', 'high', 'medium', 'low']
const PHASES = ['idle', 'dispatched', 'en_route', 'arrived', 'on_scene']

const RING_GEO = new THREE.RingGeometry(0.9, 1, 96).rotateX(-Math.PI / 2)
const DISC_GEO = new THREE.CircleGeometry(0.9, 64).rotateX(-Math.PI / 2)
// a dashed circle of radius 1, scaled to a site's zone (the dashes scale with it)
const ZONE_GEO = (() => {
  const pts = []
  for (let i = 0; i <= 128; i++) { const a = (i / 128) * Math.PI * 2; pts.push(V(Math.cos(a), 0, Math.sin(a))) }
  const g = new THREE.BufferGeometry().setFromPoints(pts)
  new THREE.Line(g).computeLineDistances()
  return g
})()

const flat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false, side: THREE.DoubleSide })
const thin = (color, opacity) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false })
const dashed = (color, opacity, dash, gap) => new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: dash, gapSize: gap, depthWrite: false, toneMapped: false })

// a line whose points change (a unit's route ahead, a stalk): fixed buffers, updated in place
function liveLine(max, material) {
  const g = new THREE.BufferGeometry()
  const pos = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage)
  const dist = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
  g.setAttribute('position', pos)
  g.setAttribute('lineDistance', dist)
  g.setDrawRange(0, 0)
  const line = new THREE.Line(g, material)
  line.frustumCulled = false
  line.renderOrder = 6
  line.setPoints = (pts) => {
    const n = Math.min(max, pts.length)
    let d = 0
    for (let i = 0; i < n; i++) {
      const p = pts[i]
      if (i) d += p.distanceTo(pts[i - 1])
      pos.setXYZ(i, p.x, p.y, p.z)
      dist.setX(i, d)
    }
    pos.needsUpdate = true
    dist.needsUpdate = true
    g.setDrawRange(0, n)
    line.visible = n > 1
  }
  return line
}

// an arc between two points in the air (a link between two badges), as a static line
function arc(a, ha, b, hb, material) {
  const d = Math.hypot(b.x - a.x, b.z - a.z)
  const curve = new THREE.QuadraticBezierCurve3(V(a.x, ha, a.z), V((a.x + b.x) / 2, Math.max(ha, hb) + 30 + d * 0.12, (a.z + b.z) / 2), V(b.x, hb, b.z))
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(40)), material)
  line.renderOrder = 6
  line.mid = curve.getPoint(0.5)
  return line
}

const label = (html, cls) => {
  const el = document.createElement('div')
  el.className = cls
  el.setAttribute('dir', 'rtl')
  el.innerHTML = html
  return new CSS2DObject(el)
}

// A unit in words: what it is doing now, where to, and for which task (as on the 2D map)
function unitTip(r, task) {
  const f = task?.field?.unit_id === r.id ? task.field : null
  const to = f?.to?.name ? ` אל ${esc(f.to.name)}` : ''
  const base = typeof r.base === 'string' ? r.base : r.base?.name
  const doing = !f ? (task ? 'שויכה למשימה, עוד לא יצאה' : isFree(r) ? `פנויה${base ? `, בבסיס ${esc(base)}` : ''}` : esc(RESOURCE_STATUS[r.status]?.he || r.status))
    : f.phase === 'dispatched' ? `נשלחה${to}, עוד לא אישרה בקשר`
      : f.phase === 'en_route' ? `בדרך${to}${f.eta_left_minutes != null ? ` · עוד כ-${f.eta_left_minutes} דק׳` : ''}`
        : f.phase === 'arrived' ? `דיווחה שהגיעה${to} · מחכה לאישור שלך`
          : f.phase === 'on_scene' ? `במקום${to}, עובדת` : esc(PHASE[f.phase]?.he || f.phase)
  return `<b>${esc(shortUnit(r.name))}</b><div>${doing}</div>`
    + `<span>${esc(RESOURCE_TYPE[r.type] || r.type)}${task ? ` · ${esc(task.title)}` : ''}${r.position ? ' · לפי המיקום האחרון שדיווחה' : ''}</span>`
    + '<small>לחיצה: המצלמה עוקבת אחרי היחידה</small>'
}

// A critical site in words: its state, the ML forecast for it, and what fails if it is hit (as on the 2D map)
function siteTip(s, fc) {
  const w = s.if_down
  const status = s.status === 'ok' ? 'תקין' : s.status === 'down' ? 'מושבת' : s.status === 'degraded' ? 'פגוע' : 'צפוי להיפגע'
  let h = `<b>${esc(s.name)}</b><div>${KIND[s.kind] ? `${esc(KIND[s.kind])} · ` : ''}${status}</div>`
  if (fc) h += `<div class="s3tip__ml"><i>ML</i> ${esc(whenText(fc))}${fc.confidence != null ? ` · ודאות ${Math.round(fc.confidence * 100)}%` : ''}</div>`
  if (w) {
    const where = w.areas.includes('כל העיר') ? 'כל העיר' : w.areas.slice(0, 6).join(', ')
    h += `<div>אם האתר נפגע: <b>${esc(SCOPE[w.scope] || w.scope)}</b>${w.residents ? ` · ${thousands(w.residents)} תושבים` : ''}</div>`
      + (where ? `<span>${esc(where)}</span>` : '')
  }
  return h
}

// A marker for an incident at a place, in words (as on the 2D map)
function spotTip(state, spot, lvl, inc, flags) {
  const e = spot.lead
  const score = Math.round(e.risk?.score ?? 0)
  let h = `<b>${esc(inc ? incidentTitle(state, inc) : e.title)}</b><div>${LEVEL_HE[lvl]} · ציון סיכון <b>${score}</b>/100</div>`
  if (spot.events.length > 1) {
    h += `<div class="s3tip__many">${spot.events.length} דיווחים על אותו אירוע באותו מקום: ה-ML חיבר אותם לאירוע אחד</div>`
      + `<ul>${spot.events.slice(0, 4).map((x) => `<li>${esc(x.title)}</li>`).join('')}</ul>`
  } else h += `<span>${esc(SOURCE[e.source] || e.source)} · ${esc(e.timestamp?.slice(11, 16) || '')}${e.location?.area ? ` · ${esc(e.location.area)}` : ''} · ${esc(e.id)}</span>`
  if (flags.unverified) h += '<div class="s3tip__doubt">? הבדיקות סימנו ספק בדיווח</div>'
  if (flags.handled) h += '<div>יש יחידה במקום שעובדת על האירוע</div>'
  return `${h}<small>לחיצה: פתיחת האירוע ומעבר אליו</small>`
}

export class StateMarks {
  constructor(scene, { onPick, onUnitMove, onFly, onFollow } = {}) {
    this.group = new THREE.Group()
    this.group.name = 'state-marks'
    scene.add(this.group)
    this.extras = new THREE.Group()        // the open incident's links and lines, the chosen unit's line
    this.group.add(this.extras)
    this.onPick = onPick
    this.onUnitMove = onUnitMove
    this.onFly = onFly                     // fly the camera to a place: (Vector3, 'incident' | 'site')
    this.onFollow = onFollow               // follow a unit with the camera: (unit id)
    this.followed = null
    this.spots = new Map()                 // spot key -> mark
    this.units = new Map()                 // unit id -> mark
    this.sites = new Map()                 // service id -> mark
    this.extraKey = ''
    this.calls = []                        // the ML's callouts now: two at most
    this.state = null
    this.focus = null                      // the incident open in the dashboard
    this.unitId = null                     // the unit its decision would send
    this.t = 0
    this.first = true                      // the first state: everything is already there, nothing drops in
  }

  // the dashboard's selection: the incident on its card, the unit its decision would send
  select({ incidentId = null, unitId = null } = {}) {
    if (incidentId === this.focus && unitId === this.unitId) return
    this.focus = incidentId
    this.unitId = unitId
    if (this.state) this.update(this.state)
  }

  update(state, reason = '') {
    if (!state) return
    this.state = state
    const events = state.events || []
    const incidents = state.incidents || []
    const byId = Object.fromEntries(events.map((e) => [e.id, e]))
    const focusInc = this.focus ? incidents.find((i) => i.id === this.focus) || null : null
    const focus = focusInc ? new Set(focusInc.event_ids) : null
    const { spots, spotOf } = spotsOf(events.filter((e) => e.location && !CLOSED.has(e.status)))

    // ---- incidents: names for the most critical and the open one, on their most dangerous report with a place
    const named = new Map()
    incidents.filter((i) => (i.score || 0) >= 75 && i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
      .sort((a, b) => b.score - a.score).slice(0, NAMED).concat(focusInc ? [focusInc] : [])
      .forEach((i) => {
        const at = i.event_ids.map((id) => byId[id]).filter((e) => e?.location && !CLOSED.has(e.status))
          .sort((a, b) => (b.risk?.score || 0) - (a.risk?.score || 0))[0]
        const spot = at && spotOf.get(at.id)
        if (spot && ![...named.values()].includes(i)) named.set(spot.key, i)
      })
    // reports whose incident has a unit at the scene, working
    const handled = new Set((state.tasks || []).filter((t) => t.status === 'in_progress' && t.field?.phase === 'on_scene')
      .flatMap((t) => incidents.find((i) => i.event_ids.some((x) => t.event_ids.includes(x)))?.event_ids || t.event_ids))
    const seen = new Set()
    for (const spot of spots) {
      seen.add(spot.key)
      let m = this.spots.get(spot.key)
      if (!m) { m = this._spot(spot, !this.first); this.spots.set(spot.key, m) }
      this._dressSpot(m, spot, state, named.get(spot.key), focus, handled)
    }
    for (const [k, m] of this.spots) if (!seen.has(k)) { this._dropSpot(m); this.spots.delete(k) }
    if (!this.first && reason.startsWith('event:')) this._arrived(state, byId[reason.slice(6)], spotOf)

    // ---- units: every unit with a place (the spokesperson or a phone line has none)
    const seenU = new Set()
    for (const r of state.resources || []) {
      const task = state.tasks ? taskOfUnit(state, r.id) : null
      const field = task?.field?.unit_id === r.id ? task.field : null
      if (!r.location && !r.position && !field?.to) continue
      seenU.add(r.id)
      let u = this.units.get(r.id)
      if (!u) { u = this._unit(r); this.units.set(r.id, u) }
      this._dressUnit(u, r, task, field, focus)
    }
    for (const [id, u] of this.units) if (!seenU.has(id)) { this._dropUnit(u); this.units.delete(id) }

    // ---- critical sites, and any service the open incident hits or is expected to hit
    const nearFocus = new Set(focus ? events.filter((e) => focus.has(e.id)).flatMap((e) => (e.near_sites || []).map((n) => n.service_id)) : [])
    // one ML forecast in words at a time (the open incident's soonest, else the city's top one): more is too much to read
    const fcFocus = new Map(focus ? (state.forecast || []).filter((f) => (f.event_ids || []).some((x) => focus.has(x)))
      .sort((a, b) => a.within_minutes - b.within_minutes).slice(0, 1).map((f) => [f.service_id, f]) : [])
    const fcTop = new Map(fcFocus.size ? [] : forecastItems(state).slice(0, Math.min(1, FORECAST_TOP)).map((f) => [f.service_id, f]))
    const seenS = new Set()
    for (const s of state.services || []) {
      if (!s.location) continue
      const hit = !!focus && (s.event_ids || []).some((x) => focus.has(x))
      const fc = fcFocus.get(s.id) || fcTop.get(s.id) || null
      if (!s.if_down && !hit && !fc) continue
      seenS.add(s.id)
      let m = this.sites.get(s.id)
      if (!m) { m = this._site(s); this.sites.set(s.id, m) }
      this._dressSite(m, s, { hit, fc, near: nearFocus.has(s.id), focus })
    }
    for (const [id, m] of this.sites) if (!seenS.has(id)) { this._dropSite(m); this.sites.delete(id) }

    this._extras(state, focusInc, focus, spotOf, byId)
    this.first = false
  }

  // ------------------------------------------------------------------ incidents
  _spot(spot, isNew) {
    const g = new THREE.Group()
    const ring = new THREE.Mesh(RING_GEO, flat(SITE, 0.85))
    const disc = new THREE.Mesh(DISC_GEO, flat(SITE, 0.12))
    const pulse = new THREE.Mesh(RING_GEO, flat(SITE, 0))
    for (const o of [ring, disc, pulse]) { o.position.y = 2.5; o.renderOrder = 5 }
    pulse.visible = false
    const stalk = liveLine(2, thin(SITE, 0.7))
    const el = document.createElement('div')
    el.className = 's3'
    el.innerHTML = '<svg class="s3__gauge" viewBox="0 0 40 40" aria-hidden="true"><circle class="s3__track" cx="20" cy="20" r="17"/>'
      + '<circle class="s3__arc" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="0 100"/></svg>'
      + '<b class="s3__dot"></b><span class="s3__count" dir="ltr"></span><span class="s3__tag" dir="rtl"></span><div class="s3tip" dir="rtl"></div>'
    const badge = new CSS2DObject(el)
    g.add(ring, disc, pulse, stalk, badge)
    this.group.add(g)
    const m = { g, ring, disc, pulse, stalk, badge, el, lead: spot.lead.id, incident: spot.incident, sig: '', icon: '', lift: LIFT[3], r: 40, born: isNew ? this.t : -99, bob: Math.random() * 6.28 }
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.stopPropagation()
      this.onPick?.(m.lead)
      this.onFly?.(m.g.position.clone(), 'incident')
    })
    if (isNew && !reducedMotion()) { el.classList.add('is-new'); setTimeout(() => el.classList.remove('is-new'), 2600) }
    return m
  }

  _dressSpot(m, spot, state, inc, focus, handled) {
    const e = spot.lead
    const lvl = eventLevel(e)
    const score = Math.round(e.risk?.score ?? 0)
    const inFocus = !!focus && spot.events.some((x) => focus.has(x.id))
    const tier = inc ? 1 : lvl === 'critical' || lvl === 'high' || inFocus ? 2 : 3
    const dim = !!focus && !inFocus
    const unverified = spot.events.every((x) => (x.confidence?.flags || []).length > 0)
    const isHandled = spot.events.some((x) => handled.has(x.id))
    m.lead = e.id
    m.incident = spot.incident
    const name = inc ? incidentTitle(state, inc) : ''
    const sig = [lvl, score, e.category, spot.events.length, tier, dim, inFocus, unverified, isHandled, name, e.id, spot.at.lat, spot.at.lng].join('|')
    if (sig === m.sig) return
    m.sig = sig
    const c = HEX[lvl]
    const p = local(spot.at)
    m.g.position.set(p.x, 0, p.z)
    m.lift = LIFT[tier]
    m.r = RING[lvl] || 40
    m.ring.scale.set(m.r, 1, m.r)
    m.disc.scale.set(m.r, 1, m.r)
    for (const o of [m.ring, m.disc, m.pulse, m.stalk]) o.material.color.set(c)
    m.ring.material.opacity = dim ? 0.3 : 0.85
    m.disc.material.opacity = dim ? 0.04 : tier === 3 ? 0.08 : 0.14
    m.stalk.material.opacity = dim ? 0.25 : 0.7
    m.stalk.setPoints([V(0, 3, 0), V(0, m.lift - (tier === 3 ? 8 : 20), 0)])
    m.badge.position.set(0, m.lift, 0)
    const el = m.el, cl = el.classList
    for (const k of LEVELS) cl.toggle(`s3--${k}`, k === lvl)
    for (const t of [1, 2, 3]) cl.toggle(`s3--t${t}`, t === tier)
    cl.toggle('is-focus', inFocus)
    cl.toggle('is-dim', dim)
    cl.toggle('is-unverified', unverified)
    cl.toggle('is-handled', isHandled)
    el.style.setProperty('--c', c)
    const icon = `${e.category}|${tier === 3 ? 11 : 16}`
    if (m.icon !== icon) { el.querySelector('.s3__dot').innerHTML = svgIcon(categoryIcon(e.category), tier === 3 ? 11 : 16); m.icon = icon }
    el.querySelector('.s3__arc').setAttribute('stroke-dasharray', `${score} 100`)
    el.querySelector('.s3__count').textContent = spot.events.length > 1 ? `×${spot.events.length}` : ''
    el.querySelector('.s3__tag').textContent = name ? `${short(name, 30)}${inFocus ? ` · סיכון ${score}/100` : ''}` : ''
    el.querySelector('.s3tip').innerHTML = spotTip(state, spot, lvl, state.incidents?.find((i) => i.id === e.incident_id), { unverified, handled: isHandled })
  }

  _dropSpot(m) {
    m.el.remove()
    this.group.remove(m.g)
    for (const o of [m.ring, m.disc, m.pulse, m.stalk]) o.material.dispose()
    m.stalk.geometry.dispose()
    for (const c of this.calls) if (c.parent === m.g) c.until = -1
  }

  // a report just arrived: what the ML did with it floats beside its marker, and the link it drew draws itself
  _arrived(state, e, spotOf) {
    if (!e) return
    const spot = spotOf.get(e.id)
    const m = spot && this.spots.get(spot.key)
    if (!m) return
    const inc = (state.incidents || []).find((i) => i.id === e.incident_id)
    const links = (inc?.links || []).filter((l) => l.a === e.id || l.b === e.id).sort((a, b) => b.score - a.score)
    const joined = !!inc && inc.event_ids.length > 1 && links.length > 0
    const lvl = eventLevel(e)
    if (!joined && lvl !== 'critical' && lvl !== 'high') return          // a minor new report: its drop says it
    const score = Math.round(e.risk?.score ?? 0)
    const pct = joined ? Math.round(links[0].score * 100) : null
    const title = inc ? short(incidentTitle(state, inc), 34) : ''
    // the inference loop: which run of the ML took this report in, and a surge of reports while it lasts
    const run = state.inference?.last
    const loop = [run && (run.reports || []).includes(e.id) ? `ריצה #${run.n} של ה-ML` : '',
      state.pace?.surge ? `עומס דיווחים ×${state.pace.times_normal}` : ''].filter(Boolean).join(' · ')
    while (this.calls.length >= 2) this._dropCall(this.calls.shift())
    // (the callout's grid has two rows beside the ML tag: a third line takes the text column, and the tag spans three)
    const o = label(`<div class="s3c s3c--${lvl}"><i${loop ? ' style="grid-row: span 3"' : ''}>ML</i><span><b>סיכון ${score}/100</b> · ${esc(LEVEL_HE[lvl])}</span>`
      + `<span>${joined ? `חובר ל"${esc(title)}" · ${pct}%` : 'אירוע חדש'}${spot.events.length > 1 ? ` · ×${spot.events.length}` : ''}</span>`
      + `${loop ? `<span style="grid-column: 2">${esc(loop)}</span>` : ''}</div>`, 's3c-at')
    o.center.set(0.5, 1)
    o.position.set(0, m.lift, 0)
    m.g.add(o)
    const call = { o, parent: m.g, line: null, until: this.t + 5 }
    const other = joined ? spotOf.get(links[0].a === e.id ? links[0].b : links[0].a) : null
    const om = other && other !== spot ? this.spots.get(other.key) : null
    if (om && !reducedMotion()) {
      call.line = arc(local(spot.at), m.lift, local(other.at), om.lift, dashed('#f8fafc', 0.95, 14, 10))
      call.line.computeLineDistances()
      this.group.add(call.line)
    }
    this.calls.push(call)
  }

  _dropCall(c) {
    c.o.element.remove()
    c.parent?.remove(c.o)
    if (c.line) { this.group.remove(c.line); c.line.geometry.dispose(); c.line.material.dispose() }
  }

  // ------------------------------------------------------------------ units
  _unit(r) {
    const g = new THREE.Group()
    const stalk = liveLine(2, thin('#3b82f6', 0.6))
    stalk.setPoints([V(0, 1, 0), V(0, UNIT_H - 9, 0)])
    const el = document.createElement('div')
    el.className = 's3u'
    el.innerHTML = `<span class="s3u__box">${svgIcon(RESOURCE_ICON[r.type] || 'dot', 14)}</span>`
      + '<span class="s3u__tag" dir="rtl"><b></b><small></small></span><div class="s3tip" dir="rtl"></div>'
    const chip = new CSS2DObject(el)
    chip.position.set(0, UNIT_H, 0)
    g.add(stalk, chip)
    const route = liveLine(512, dashed('#60a5fa', 0.95, 16, 11))
    route.visible = false
    this.group.add(g, route)
    const u = { id: r.id, type: r.type, g, el, chip, stalk, route, ll: null, q: null, heading: 0, fixMs: null, at: null, path: null, phase: 'idle', task: null, sig: '' }
    // the smoothing of the 2D map, with this 3D chip in place of a Leaflet marker
    const marker = { getLatLng: () => (u.ll ? { lat: u.ll[0], lng: u.ll[1] } : null), setLatLng: (p) => this._moveUnit(u, p) }
    u.glider = new Glider(marker, (p) => this._routeAhead(u, p))
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.stopPropagation()
      this.onFollow?.(u.id)
    })
    if (this.followed === r.id) { el.classList.add('is-follow'); chip.position.y = 14; stalk.visible = false }
    return u
  }

  // where a unit is drawn now (for the camera that follows it), and what its chip says
  unitAt(id) {
    const u = this.units.get(id)
    if (!u?.q) return null
    // where it is going, and the building its incident's report names (raw.osm_building), for the shot on arrival
    const ev = u.task && this.state ? (this.state.events || []).find((e) => u.task.event_ids.includes(e.id) && e.raw?.osm_building) : null
    return {
      x: u.q.x, z: u.q.z, heading: u.heading, phase: u.phase, type: u.type, to: u.to || null, building: ev?.raw?.osm_building ?? null,
      name: u.el.querySelector('.s3u__tag b').textContent, sub: u.el.querySelector('.s3u__tag small').textContent,
    }
  }

  // the unit the camera follows: its chip is marked, and comes down to just over the vehicle, where the camera looks
  setFollowed(id) {
    this.followed = id || null
    for (const u of this.units.values()) {
      const on = u.id === this.followed
      u.el.classList.toggle('is-follow', on)
      u.chip.position.y = on ? 14 : UNIT_H
      u.stalk.visible = !on
    }
  }

  _moveUnit(u, p) {
    const q = local(p)
    if (u.q) { const dx = q.x - u.q.x, dz = q.z - u.q.z; if (dx * dx + dz * dz > 0.09) u.heading = Math.atan2(dx, dz) }
    u.ll = [p[0], p[1]]
    u.q = q
    u.g.position.set(q.x, 0, q.z)
    // a unit its tracker reports: the world's vehicle is where the system says it is
    if (u.fixMs != null) this.onUnitMove?.(u.id, q.x, q.z, u.heading, u.phase)
  }

  _routeAhead(u, p) {
    if (!u.path || !p) { u.route.visible = false; return }
    u.route.setPoints(ahead(u.path, p).map((x) => { const q = local(x); return V(q.x, 2.4, q.z) }))
  }

  _dressUnit(u, r, task, field, focus) {
    u.task = task
    u.to = field?.to || null
    const phase = field?.phase || 'idle'
    u.phase = phase
    u.path = (phase === 'dispatched' || phase === 'en_route') && field?.route?.length > 1 ? field.route : null
    if (r.position) {
      // a new fix from the tracker: move to it (only a new fix moves the unit)
      if (u.fixMs !== r.position.ms) {
        u.fixMs = r.position.ms
        u.at = null
        u.glider.to({ lat: r.position.lat, lng: r.position.lng, ms: r.position.ms }, u.path, reducedMotion())
      }
    } else {
      // never reported a position: at its base (or, with no base, at its destination)
      const at = r.location ? [r.location.lat, r.location.lng] : field?.to ? [field.to.lat, field.to.lng] : null
      const key = at?.join(',')
      if (at && (u.at !== key || u.fixMs != null)) { u.fixMs = null; u.glider.place(at); u.at = key }
    }
    if (!u.glider.raf) this._routeAhead(u, u.glider.shown())
    const picked = this.unitId === r.id
    const mine = !!focus && !!task && task.event_ids.some((x) => focus.has(x))
    const dim = !!focus && !!task && !mine && !picked
    const busy = phase !== 'idle' || !!task
    const sig = [phase, picked, mine, dim, busy, r.name, r.status, task?.id, task?.title, field?.eta_left_minutes, field?.to?.name, !!r.position].join('|')
    if (sig === u.sig) return
    u.sig = sig
    const cl = u.el.classList
    for (const k of PHASES) cl.toggle(`s3u--${k}`, k === phase)
    cl.toggle('is-focus', picked)
    cl.toggle('is-mine', mine)
    cl.toggle('is-dim', dim)
    cl.toggle('is-busy', busy)
    u.route.material.opacity = phase === 'dispatched' ? 0.4 : 0.95
    u.el.querySelector('.s3u__tag b').textContent = shortUnit(r.name)
    u.el.querySelector('.s3u__tag small').textContent = phase === 'en_route'
      ? (field?.eta_left_minutes != null ? `בדרך · ~${field.eta_left_minutes} דק׳` : 'בדרך') : PHASE[phase]?.short || ''
    u.el.querySelector('.s3tip').innerHTML = unitTip(r, task)
  }

  _dropUnit(u) {
    u.glider.stop()
    u.el.remove()
    this.group.remove(u.g, u.route)
    u.stalk.geometry.dispose(); u.stalk.material.dispose()
    u.route.geometry.dispose(); u.route.material.dispose()
  }

  // ------------------------------------------------------------------ critical sites
  _site(s) {
    const g = new THREE.Group()
    const zone = new THREE.Line(ZONE_GEO, dashed(SITE, 0.7, 0.05, 0.035))
    zone.position.y = 3
    zone.renderOrder = 5
    const fill = new THREE.Mesh(DISC_GEO, flat(SITE, 0.04))
    fill.position.y = 2
    fill.renderOrder = 4
    const stalk = liveLine(2, thin(SITE, 0.55))
    stalk.setPoints([V(0, 1, 0), V(0, SITE_H - 10, 0)])
    const el = document.createElement('div')
    el.className = 's3s'
    el.innerHTML = `<span class="s3s__box">${svgIcon(serviceIcon(s.id), 13)}</span><span class="s3s__fc" dir="rtl"></span><div class="s3tip" dir="rtl"></div>`
    const chip = new CSS2DObject(el)
    chip.position.set(0, SITE_H, 0)
    g.add(zone, fill, stalk, chip)
    this.group.add(g)
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.stopPropagation()
      this.onFly?.(g.position.clone(), 'site')
    })
    return { g, zone, fill, stalk, chip, el, sig: '' }
  }

  _dressSite(m, s, { hit, fc, near, focus }) {
    const w = s.if_down
    const tone = s.status === 'down' ? HEX.critical : s.status === 'degraded' || s.status === 'at_risk' ? HEX.high : SITE
    const big = !!w && (w.scope === 'city' || w.scope === 'half')
    const quiet = s.status === 'ok' && !near && !hit && !fc
    const sig = [s.status, hit, fc?.within_minutes, fc?.confidence, fc?.already_likely, near, !!focus, s.location.lat, s.location.lng, s.name].join('|')
    if (sig === m.sig) return
    m.sig = sig
    const p = local(s.location)
    m.g.position.set(p.x, 0, p.z)
    const r = s.zone_m || 400
    m.zone.scale.set(r, 1, r)
    m.fill.scale.set(r, 1, r)
    // the sensitive zone only where it matters: the site is hit, or a report of the open incident is near it
    m.zone.visible = m.fill.visible = !!w && (s.status !== 'ok' || near)
    for (const o of [m.zone, m.fill, m.stalk]) o.material.color.set(tone)
    m.zone.material.opacity = big ? 0.75 : 0.5
    m.fill.material.opacity = big ? 0.05 : 0.03
    const cl = m.el.classList
    cl.toggle('is-quiet', quiet)
    cl.toggle('is-big', big)
    cl.toggle('is-hit', hit)
    cl.toggle('is-next', !!fc && !hit)
    for (const k of ['down', 'degraded', 'at_risk']) cl.toggle(`s3s--${k}`, s.status === k)
    cl.toggle('is-dim', !!focus && !hit && !fc && !near)
    m.el.querySelector('.s3s__fc').innerHTML = fc && !hit
      ? `<i>ML</i><b>${esc(shortName(fc.service_name || s.name))}</b> ${esc(whenText(fc))}${fc.confidence != null ? ` · ${Math.round(fc.confidence * 100)}%` : ''}`
      : hit ? `<b>${esc(shortName(s.name))}</b> נפגע` : ''
    m.el.querySelector('.s3tip').innerHTML = siteTip(s, fc)
  }

  _dropSite(m) {
    m.el.remove()
    this.group.remove(m.g)
    for (const o of [m.zone, m.fill, m.stalk]) o.material.dispose()
    m.stalk.geometry.dispose()
  }

  // ------------------------------------------------------------------ the open incident: links, near sites, the unit to send
  _extras(state, focusInc, focus, spotOf, byId) {
    const items = []
    if (focusInc) {
      const drawn = new Set()
      ;[...(focusInc.links || [])].sort((x, y) => y.score - x.score).forEach((l) => {
        const a = spotOf.get(l.a), b = spotOf.get(l.b)
        if (!a || !b || a === b) return                    // merged into one marker: no line
        const pair = [a.key, b.key].sort().join('~')
        if (drawn.has(pair)) return                        // one line per pair of markers: the strongest link
        drawn.add(pair)
        items.push({ kind: 'link', a, b, l })
      })
      ;(state.events || []).filter((e) => focus.has(e.id) && e.location && e.near_sites?.length).forEach((e) => {
        const site = (state.services || []).find((s) => s.id === e.near_sites[0].service_id)
        if (site?.location) items.push({ kind: 'near', e, site, metres: e.near_sites[0].metres })
      })
    }
    const unit = this.unitId ? (state.resources || []).find((r) => r.id === this.unitId) : null
    const lead = focusInc ? byId[focusInc.lead_event_id] : null
    if (unit?.location && lead?.location && !taskOfUnit(state, unit.id)) items.push({ kind: 'send', from: unit.location, to: lead.location })
    const lift = (s) => this.spots.get(s.key)?.lift || LIFT[2]
    const key = items.map((x) => (x.kind === 'link' ? `L${x.a.key}~${x.b.key}~${x.l.score}~${lift(x.a)}~${lift(x.b)}`
      : x.kind === 'near' ? `N${x.e.id}~${x.site.id}~${x.metres}` : `S${x.from.lat},${x.from.lng}>${x.to.lat},${x.to.lng}`)).join('|')
    if (key === this.extraKey) return
    this.extraKey = key
    for (const o of [...this.extras.children]) {
      this.extras.remove(o)
      if (o.isCSS2DObject) o.element.remove()
      else { o.geometry.dispose(); o.material.dispose() }
    }
    for (const x of items) {
      if (x.kind === 'link') {
        // what the ML connected in this incident: an arc between the two markers, with the model's probability
        const line = arc(local(x.a.at), lift(x.a), local(x.b.at), lift(x.b), thin('#e2e8f0', 0.3 + 0.55 * x.l.score))
        const ev = x.l.evidence || {}
        const facts = [ev.metres != null ? (ev.metres < 1000 ? `${ev.metres} מ׳` : `${(ev.metres / 1000).toFixed(1)} ק״מ`) : null,
          ev.minutes != null ? `הפרש ${Math.round(ev.minutes)} דק׳` : null].filter(Boolean).join(' · ')
        const tag = label(`<i>ML</i>אותו אירוע · ${Math.round(x.l.score * 100)}%`, 's3l')
        tag.element.title = `מודל הקישור (ML) חיבר את שני הדיווחים${facts ? `\n${facts}` : ''}\n${x.l.a} ↔ ${x.l.b}`
        tag.position.copy(line.mid)
        this.extras.add(line, tag)
      } else if (x.kind === 'near') {
        // a report of the open incident close to a critical site: a dashed line on the ground, and how far
        const a = local(x.e.location), b = local(x.site.location)
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(a.x, 4, a.z), V(b.x, 4, b.z)]), dashed(HEX.high, 0.95, 14, 10))
        line.computeLineDistances()
        line.renderOrder = 6
        const tag = label(`${x.metres} מ׳`, 's3l s3l--near')
        tag.position.set((a.x + b.x) / 2, 18, (a.z + b.z) / 2)
        this.extras.add(line, tag)
      } else {
        // the unit the decision would send, still at its base: a faint straight line to the incident
        const a = local(x.from), b = local(x.to)
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(a.x, 4, a.z), V(b.x, 4, b.z)]), dashed('#60a5fa', 0.6, 6, 18))
        line.computeLineDistances()
        line.renderOrder = 6
        this.extras.add(line)
      }
    }
  }

  // per frame: a new report's rings run out from the place; the badges hover a little; callouts leave after 5 s
  animate(dt) {
    this.t += dt
    for (const m of this.spots.values()) {
      const age = this.t - m.born
      if (age < 3.6) {
        const k = (age % 1.2) / 1.2
        const s = m.r * (1 + 1.6 * k)
        m.pulse.visible = true
        m.pulse.scale.set(s, 1, s)
        m.pulse.material.opacity = 0.9 * (1 - k)
      } else if (m.pulse.visible) m.pulse.visible = false
      m.badge.position.y = m.lift + Math.sin(this.t * 1.3 + m.bob) * (m.lift > 100 ? 3 : 1.5)
    }
    for (let i = this.calls.length - 1; i >= 0; i--) {
      if (this.t > this.calls[i].until) { this._dropCall(this.calls[i]); this.calls.splice(i, 1) }
    }
  }
}
