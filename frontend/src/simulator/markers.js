// "Call" markers: a pulsing ring on the ground, a light beam and a CSS2D label per report.
// Colour = the ML level from the backend (pending until POST /events answers).
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { beamTexture, ringTexture } from './textures.js'
import { clamp } from './geo.js'

export const LEVEL = {
  critical: { he: 'קריטי', color: '#ff3b5c' },
  high: { he: 'גבוה', color: '#ff8a3d' },
  medium: { he: 'בינוני', color: '#f5c542' },
  low: { he: 'נמוך', color: '#3ddc97' },
}
export const PENDING = '#8fdcff'
export const FLAG_HE = {
  unverified: 'לא מאומת',
  needs_verification: 'נדרש אימות',
  suspected_disinformation: 'חשד למידע כוזב',
  suspected_prompt_injection: 'חשד לניסיון הטעיה',
}

// display word for the level the backend computed (falls back to the same cut-offs as util.js)
export function levelOf(risk) {
  if (!risk) return null
  if (risk.level && LEVEL[risk.level]) return risk.level
  const s = Number(risk.score) || 0
  return s >= 75 ? 'critical' : s >= 50 ? 'high' : s >= 25 ? 'medium' : 'low'
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
export const short = (s, n = 46) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '')

let beamTex, ringTex
const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 18, 1, true).translate(0, 0.5, 0)
const ringGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)

class Marker {
  constructor(owner, ev, pos, { source, labelY = 150, onClick }) {
    beamTex ||= beamTexture()
    ringTex ||= ringTexture()
    this.ev = ev
    this.id = ev.id
    this.pos = pos.clone()
    this.born = owner.now || 0
    this.color = new THREE.Color(PENDING)
    this.group = new THREE.Group()
    this.group.position.copy(pos)
    const mk = (map, opacity) => new THREE.MeshBasicMaterial({ map, color: this.color.clone().multiplyScalar(2.4), transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false })
    this.beam = new THREE.Mesh(beamGeo, mk(beamTex, 0.85))
    this.beam.scale.set(1.4, labelY - 6, 1.4)
    this.ring = new THREE.Mesh(ringGeo, mk(ringTex, 1))
    this.ring2 = new THREE.Mesh(ringGeo, mk(ringTex, 1))
    this.ring.position.y = this.ring2.position.y = 1.2
    this.ring.renderOrder = this.ring2.renderOrder = this.beam.renderOrder = 4
    this.group.add(this.beam, this.ring, this.ring2)
    // label
    const el = document.createElement('div')
    el.className = 'mk pending fresh'
    el.innerHTML = `<div class="mk-top"><b class="mk-id">${esc(ev.id)}</b><span class="mk-src">${esc(source)}</span><span class="mk-lvl"><i class="spin"></i>נשלח…</span></div>
      <div class="mk-title">${esc(short(ev.title))}</div><div class="mk-ml"></div>`
    el.addEventListener('pointerdown', (e) => { e.stopPropagation(); onClick?.(this) })
    this.el = el
    this.label = new CSS2DObject(el)
    this.label.position.set(0, labelY, 0)
    this.label.center.set(0.5, 1)
    this.group.add(this.label)
    owner.group.add(this.group)
    this.labelY = labelY
  }

  setColor(hex) {
    this.color.set(hex)
    for (const m of [this.beam, this.ring, this.ring2]) m.material.color.copy(this.color).multiplyScalar(2.4)
  }

  // enriched event from POST /events (or from WS /live)
  setResult(e) {
    const lvl = levelOf(e.risk)
    if (lvl) this.setColor(LEVEL[lvl].color)
    this.el.classList.remove('pending', 'error')
    this.el.dataset.level = lvl || ''
    const score = e.risk?.score != null ? Math.round(e.risk.score) : '—'
    this.el.querySelector('.mk-lvl').innerHTML = `<em>${score}</em>${lvl ? LEVEL[lvl].he : ''}`
    const flags = (e.confidence?.flags || []).map((f) => FLAG_HE[f] || f)
    const dup = (e.duplicate_of || []).length ? `כפילות של ${e.duplicate_of.join(', ')}` : ''
    const bits = [e.incident_id ? `תקרית ${e.incident_id}` : '', ...flags, dup].filter(Boolean)
    this.el.querySelector('.mk-ml').textContent = bits.join(' · ')
    this.el.classList.toggle('warn', flags.length > 0)
  }

  setError(msg) {
    this.el.classList.remove('pending')
    this.el.classList.add('error')
    this.el.querySelector('.mk-lvl').textContent = msg || 'לא נשלח'
  }

  setQueued() {
    this.el.querySelector('.mk-lvl').innerHTML = '<i class="spin"></i>ממתין לשרת'
  }

  update(now, camPos) {
    const age = now - this.born
    const d = camPos.distanceTo(this.pos)
    const s = clamp(d / 450, 1, 10)
    const cyc = (age * 0.7) % 1, cyc2 = (age * 0.7 + 0.5) % 1
    const base = 14 * s
    this.ring.scale.setScalar(base * (0.6 + cyc * 2.2))
    this.ring.material.opacity = (1 - cyc) * 0.95
    this.ring2.scale.setScalar(base * (0.6 + cyc2 * 2.2))
    this.ring2.material.opacity = (1 - cyc2) * 0.95
    const pop = age < 0.6 ? age / 0.6 : 1
    // labels sit lower when the camera is close, stacked when reports share a place
    const ly = clamp(d * 0.07, 30, 280) + (this.stack || 0) * clamp(d * 0.03, 9, 60)
    this.label.position.y = ly
    this.beam.scale.set(1.1 * s, Math.max(4, ly - 4) * pop, 1.1 * s)
    this.beam.material.opacity = (0.5 + 0.25 * Math.sin(age * 3)) * clamp(d / 1400, 0.35, 1)
    this.el.classList.toggle('far', d > 1700)
    if (age > 6 && this.el.classList.contains('fresh')) this.el.classList.remove('fresh')
  }

  dispose(owner) {
    owner.group.remove(this.group)
    this.label.element.remove()
    for (const m of [this.beam, this.ring, this.ring2]) m.material.dispose()
  }
}

export class Markers {
  constructor(scene) {
    this.group = new THREE.Group()
    this.group.name = 'markers'
    scene.add(this.group)
    this.map = new Map()
  }

  add(ev, pos, opts) {
    this.remove(ev.id)
    // stack labels of reports that are close together
    let stack = 0
    for (const m of this.map.values()) if (m.pos.distanceTo(pos) < 90) stack++
    const m = new Marker(this, ev, pos, { ...opts, labelY: opts.labelY || 150 })
    m.stack = stack
    this.map.set(ev.id, m)
    return m
  }

  get(id) { return this.map.get(id) }

  remove(id) {
    const m = this.map.get(id)
    if (m) { m.dispose(this); this.map.delete(id) }
  }

  clear() { for (const id of [...this.map.keys()]) this.remove(id) }

  update(now, camera) {
    this.now = now
    for (const m of this.map.values()) m.update(now, camera.position)
  }
}

// static labels for landmarks and districts
export function addPlaceLabels(scene, labels) {
  const g = new THREE.Group()
  g.name = 'place-labels'
  for (const l of labels) {
    const el = document.createElement('div')
    el.className = 'place ' + (l.kind || '')
    el.textContent = l.text
    const o = new CSS2DObject(el)
    o.position.copy(l.pos)
    g.add(o)
  }
  scene.add(g)
  return g
}
