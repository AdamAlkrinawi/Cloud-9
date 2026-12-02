// The cyber attack on the power grid (missile mode). Disconnect commands that nobody authorised, sent
// through the electric company's control system, open the breakers of the substations that feed half of
// the city: a short flicker, then the windows, the street lamps and the traffic lights of that half go
// dark, with arcs and sparks in the substation yard. Soroka goes dark too, then its generators take the
// load and it is lit again ("גנרטור"). start() returns what went dark (buildings, residents,
// neighbourhoods, junctions): the reports about it (missilereports.js, Reporter.powerCut) come from that.
// Parameters: the scenario's attack.cyber_power (missiles.js).
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { pointInPoly } from './osm.js'
import { RESIDENTIAL, floorsOf } from './missilereports.js'
import { toLocal } from './geo.js'

// which half of the city loses power (x east, z south; the map's origin is the city centre)
export const HALVES = {
  east: { he: 'מזרח העיר', test: (x) => x > 0 },
  west: { he: 'מערב העיר', test: (x) => x < 0 },
  north: { he: 'צפון העיר', test: (x, z) => z < 0 },
  south: { he: 'דרום העיר', test: (x, z) => z > 0 },
}

// the flicker before the dark, in real seconds: [from, power 0..1]
const FLICKER = [[0, 0], [0.12, 1], [0.35, 0], [0.5, 1], [0.62, 0.35], [0.75, 1], [0.95, 0], [1.1, 0.6], [1.2, 0], [1.45, 1], [1.55, 0]]
const DARK_AT = 1.7 // the half is dark; its blocks read darker
const ARCS_UNTIL = 2.8 // arcs in the substation yard
const GENERATORS_AT = 4.6 // Soroka's generators take the load
const SOROKA_POWER = 0.8 // on generators: lit, a little dimmer
// map areas whose buildings are not homes (the residents' count leaves them out)
const NOT_HOMES = new Set(['hospital', 'campus', 'school'])

export class Blackout {
  constructor({ world, sound, night, mfx }) {
    Object.assign(this, { world, sound, night, mfx })
    this.C = null
    this.ground = null
    this.population = 215000
    this.plans = {}
    this.state = null
    this.labels = {
      zone: this._label('zone-label power-zone'),
      soroka: this._label('power-label', '<b>סורוקה</b> · ⚡ גנרטור'),
    }
  }

  _label(cls, html = '') {
    const el = document.createElement('div')
    el.className = cls
    el.innerHTML = html
    const o = new CSS2DObject(el)
    o.visible = false
    this.world.scene.add(o)
    return o
  }

  // C: the attack's cyber_power section (null: no cyber attack in this scenario)
  setup({ C, ground, population, services }) {
    this.C = C || null
    this.ground = ground
    this.population = population || 215000
    this.services = services || []
    this.plans = {}
  }

  get active() { return !!this.state }

  // what goes dark when one half loses power (the map does not change: worked out once per half)
  _plan(half) {
    if (this.plans[half]) return this.plans[half]
    const H = HALVES[half] || HALVES.east
    const { map, lm } = this.world
    const g = this.ground
    const sPoly = lm.soroka?.area?.pts, sc = lm.soroka?.center
    const isSoroka = (b) => (sPoly ? pointInPoly(b.cx, b.cz, sPoly) : !!sc && Math.hypot(b.cx - sc.x, b.cz - sc.z) < 250)
    const notHomes = map.areas.filter((a) => a.pts && NOT_HOMES.has(a.kind))
    const inArea = (b, a) => b.cx >= a.x0 && b.cx <= a.x1 && b.cz >= a.z0 && b.cz <= a.z1 && pointInPoly(b.cx, b.cz, a.pts)
    const dark = new Set(), soroka = new Set()
    const areas = new Map()
    let homes = 0, darkHomes = 0, sx = 0, sz = 0, inCity = 0
    for (const b of map.buildings) {
      const off = H.test(b.cx, b.cz)
      if (off) { dark.add(b); if (isSoroka(b)) soroka.add(b) }
      if (!RESIDENTIAL.has(b.tag) || b.area < 40 || notHomes.some((a) => inArea(b, a))) continue
      // homes in the city (not the industrial zone, not the outskirts): floor area by neighbourhood
      const ar = g.areaAt(b.cx, b.cz)
      if (ar.dist > 1400 || ar.name === 'אזור התעשייה') continue
      const fl = floorsOf(b.h), w = b.area * fl
      homes += w
      let A = areas.get(ar.name)
      if (!A) areas.set(ar.name, (A = { name: ar.name, homes: 0, dark: 0, tall: [], junctions: [] }))
      A.homes += w
      if (!off) continue
      inCity++
      darkHomes += w; A.dark += w
      sx += b.cx * w; sz += b.cz * w
      if (fl >= 5) A.tall.push({ id: b.id, x: b.cx, z: b.cz, floors: fl })
    }
    // the junctions with traffic lights in the dark, by neighbourhood
    for (const n of this.night.junctions((x, z) => H.test(x, z))) {
      const ar = g.areaAt(n.x, n.z)
      const A = areas.get(ar.name)
      if (A && ar.dist <= 1400) A.junctions.push({ x: n.x, z: n.z, names: n.names.slice(0, 2) })
    }
    // the buildings the earthquake acts on have meshes of their own (landmarks.js): they lose power too
    const specials = []
    const v = new THREE.Vector3()
    this.world.scene.getObjectByName('landmarks')?.traverse((o) => {
      const a = o.isMesh && o.geometry?.attributes?.aPower
      if (!a) return
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere()
      o.updateWorldMatrix(true, false)
      v.copy(o.geometry.boundingSphere.center).applyMatrix4(o.matrixWorld)
      if (H.test(v.x, v.z)) specials.push({ attr: a, orig: Float32Array.from(a.array) })
    })
    const sorokaOff = soroka.size > 0
    const top = sorokaOff && (lm.soroka.helipad ? lm.soroka.helipad.clone().add(new THREE.Vector3(0, 42, 0)) : new THREE.Vector3(sc.x, 80, sc.z))
    const center = darkHomes ? { x: sx / darkHomes, z: sz / darkHomes } : { x: 0, z: 0 }
    // the zone's label over the dark homes, far enough from Soroka's label not to cover it
    const label = { ...center }
    if (top) {
      const dx = label.x - top.x, dz = label.z - top.z, d = Math.hypot(dx, dz)
      if (d < 750) { label.x = top.x + (d ? dx / d : 0) * 750; label.z = top.z + (d ? dz / d : 1) * 750 }
    }
    const plan = {
      half, he: H.he, test: H.test, dark, soroka, specials,
      share: homes ? darkHomes / homes : 0,
      homes: inCity,
      areas: [...areas.values()].filter((a) => a.dark > 0).map((a) => ({ ...a, share: a.dark / a.homes })).sort((p, q) => q.dark - p.dark),
      center, label,
      sorokaTop: top || null,
    }
    this.plans[half] = plan
    return plan
  }

  // where the arcs are: the yard of the eastern substation (landmarks.js), and the other substations of
  // cyber_power.substations where the map has a substation near the service's location
  _arcSpots() {
    const sub = this.world.lm.substation
    const spots = [...(sub?.sparkPoints || [])]
    for (const id of this.C?.substations || []) {
      const s = this.services.find((q) => q.id === id && q.location)
      if (!s) continue
      const p = toLocal(s.location)
      if (sub && Math.hypot(p.x - sub.center.x, p.z - sub.center.z) < 300) continue
      const yard = this.world.map.places.filter((q) => q.kind === 'substation').map((q) => ({ q, d: Math.hypot(q.x - p.x, q.z - p.z) })).sort((a, b) => a.d - b.d)[0]
      if (yard && yard.d < 300) spots.push(new THREE.Vector3(yard.q.x, 7, yard.q.z))
    }
    return spots
  }

  // the power goes: returns what went dark, or null (no cyber attack in this scenario, or already on)
  start() {
    if (!this.C || this.state) return null
    const p = this._plan(this.C.dark_half || 'east')
    const cut = this.night.cutPower((x, z) => p.test(x, z))
    this.state = { age: 0, level: 1, dark: false, generators: false, nextArc: 0, spots: this._arcSpots(), plan: p }
    const zl = this.labels.zone
    zl.element.textContent = `⚡ הפסקת חשמל · ${p.he}`
    zl.position.set(p.label.x, 190, p.label.z)
    if (p.sorokaTop) this.labels.soroka.position.copy(p.sorokaTop)
    this.sound.zap()
    this.sound.powerDown()
    return {
      half: p.half, he: p.he, share: p.share,
      residents: Math.round(this.population * p.share),
      homes: p.homes, lamps: cut.lamps, junctions: cut.signals, center: p.center,
      areas: p.areas.map((a) => ({ name: a.name, share: a.share, dark: a.dark, tall: a.tall, junctions: a.junctions })),
      soroka: p.soroka.size > 0,
      target: this.C.target, substations: this.C.substations || [],
    }
  }

  // windows: 1 lit ... 0 off (the flicker), -1 power lost (dark, the blocks read darker)
  _power(level) {
    const p = this.state.plan
    const city = this.world.city
    city.setPower((b) => p.dark.has(b), level < 0 ? -1 : (b) => (b.damaged ? 0 : b.basePower * level))
    // a building hit in the salvo uploads only its own range (missilefx.js); this frame needs all of it
    for (const l of Object.values(city.layers)) l.power.clearUpdateRanges?.()
    for (const s of p.specials) { s.attr.array.fill(level < 0 ? -1 : level); s.attr.needsUpdate = true }
    this.night.setCutLevel(Math.max(0, level))
  }

  // per frame, real seconds (the flicker and the arcs read the same at any clock speed)
  update(dt) {
    const s = this.state
    if (!s) return
    s.age += dt
    if (!s.dark) {
      let lv = 1
      for (const [t, v] of FLICKER) if (s.age >= t) lv = v
      if (lv !== s.level) { s.level = lv; this._power(lv) }
      if (s.age >= DARK_AT) {
        s.dark = true
        this._power(-1)
        this.labels.zone.visible = true
      }
    }
    if (s.dark && !s.generators && s.age >= GENERATORS_AT && s.plan.soroka.size) {
      s.generators = true
      this.world.city.setPower((b) => s.plan.soroka.has(b), (b) => (b.damaged ? 0 : SOROKA_POWER))
      for (const l of Object.values(this.world.city.layers)) l.power.clearUpdateRanges?.()
      this.labels.soroka.visible = true
    }
    if (s.age < ARCS_UNTIL && s.age >= s.nextArc && s.spots.length) {
      const p = s.spots[Math.floor(Math.random() * s.spots.length)]
      this.mfx.arc(p.x, p.y, p.z, s.age < 0.8 ? 1.3 : 0.8)
      s.nextArc = s.age + 0.1 + Math.random() * 0.32
    }
  }

  // the grid is back as it was (a new salvo, a reset, the other scenario)
  reset() {
    if (!this.state) return
    const p = this.state.plan
    this.state = null
    this.world.city.restorePower()
    for (const l of Object.values(this.world.city.layers)) l.power.clearUpdateRanges?.()
    for (const s of p.specials) { s.attr.array.set(s.orig); s.attr.needsUpdate = true }
    this.night.restoreGrid()
    this.labels.zone.visible = false
    this.labels.soroka.visible = false
  }
}
