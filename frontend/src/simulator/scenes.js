// What happens in the 3D world when each report is sent (Q1..Q13), what happens when the
// commander's task for it is done, and how everything is restored on reset.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { Vehicle } from './vehicles.js'
import { clamp } from './geo.js'
import { M } from './materials.js'
import { ringTexture } from './textures.js'

const V3 = THREE.Vector3
// where the viral post floats (above the city centre); its report marker stands under it
export const VIRAL_POS = new THREE.Vector3(150, 300, -150)

// physical debris chunks (also used by the missile salvo, missilefx.js)
export class Debris {
  constructor(scene, max = 700) {
    const g = new THREE.DodecahedronGeometry(1, 0)
    this.mesh = new THREE.InstancedMesh(g, M.rubbleDark, max)
    this.mesh.count = 0
    this.mesh.castShadow = true
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    const c = new THREE.Color()
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, c.setHSL(0.09, 0.08 + Math.random() * 0.1, 0.42 + Math.random() * 0.25))
    scene.add(this.mesh)
    this.max = max
    this.items = []
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler()
  }

  burst(cx, cy, cz, n, { spread = 8, speed = 9, size = [0.4, 1.6], dir = null, tag = 'site' } = {}) {
    for (let k = 0; k < n && this.items.length < this.max; k++) {
      const a = Math.random() * Math.PI * 2
      const sp = speed * (0.3 + Math.random())
      const v = dir ? new V3(dir.x * sp + (Math.random() - 0.5) * 4, 2 + Math.random() * 5, dir.z * sp + (Math.random() - 0.5) * 4)
        : new V3(Math.cos(a) * sp, 2 + Math.random() * 6, Math.sin(a) * sp)
      const s = size[0] + Math.random() * (size[1] - size[0])
      this.items.push({
        p: new V3(cx + (Math.random() - 0.5) * spread, cy + Math.random() * 4, cz + (Math.random() - 0.5) * spread),
        v, r: new V3(Math.random() * 6, Math.random() * 6, Math.random() * 6), w: new V3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8),
        s: new V3(s * (0.7 + Math.random() * 0.6), s * (0.4 + Math.random() * 0.4), s * (0.7 + Math.random() * 0.6)), rest: false, tag,
      })
    }
  }

  clear(tag) {
    this.items = tag ? this.items.filter((i) => i.tag !== tag) : []
    this.mesh.count = this.items.length
  }

  update(dt) {
    let moving = false
    this.items.forEach((d, i) => {
      if (!d.rest) {
        moving = true
        d.v.y -= 9.8 * dt
        d.p.addScaledVector(d.v, dt)
        d.r.addScaledVector(d.w, dt)
        const floor = d.s.y * 0.6
        if (d.p.y < floor) {
          d.p.y = floor
          d.v.y *= -0.25
          d.v.x *= 0.5; d.v.z *= 0.5
          d.w.multiplyScalar(0.5)
          if (Math.abs(d.v.y) < 0.6 && d.v.lengthSq() < 0.8) d.rest = true
        }
        this.m.compose(d.p, this.q.setFromEuler(this.e.set(d.r.x, d.r.y, d.r.z)), d.s)
        this.mesh.setMatrixAt(i, this.m)
      }
    })
    if (this.mesh.count !== this.items.length) {
      this.items.forEach((d, i) => { this.m.compose(d.p, this.q.setFromEuler(this.e.set(d.r.x, d.r.y, d.r.z)), d.s); this.mesh.setMatrixAt(i, this.m) })
      this.mesh.count = this.items.length
      moving = true
    }
    if (moving) this.mesh.instanceMatrix.needsUpdate = true
  }
}

// angle sign that makes the end of a part in direction `outward` go down when rotating about `axis`
const dipSign = (axis, outward) => -Math.sign(new V3().crossVectors(axis, outward).y) || 1

export class Scenes {
  constructor(ctx) {
    Object.assign(this, ctx) // world, fx, sound, people, net, lm, city
    this.scene = this.world.scene
    this.debris = new Debris(this.scene)
    this.anims = new Set()
    this.vehicles = []
    this.extras = []
    this.state = {}
    this._initRings()
    this._initBlackout()
  }

  anim(fn) { this.anims.add(fn) }

  update(dt, t) {
    for (const fn of [...this.anims]) if (fn(dt, t) === false) this.anims.delete(fn)
    this.debris.update(dt)
    for (const v of this.vehicles) v.update(dt, t)
    this._updateRings(dt, t)
  }

  // ----------------------------------------------------------------------------------------
  react(ev) {
    const fn = {
      Q1: () => this.seismic(ev),
      Q2: () => this.collapse(),
      Q3: () => this.collapseAfter(),
      Q4: () => this.policeAtCollapse(),
      Q5: () => this.gasLeak(),
      Q6: () => this.fire(),
      Q7: () => this.substation(),
      Q8: () => this.cellOverload(),
      Q9: () => this.sorokaQueue(),
      Q10: () => this.ragerWall(),
      Q11: () => this.viral(ev),
      Q12: () => this.school(),
      Q13: () => this.sce(),
    }[ev.id]
    fn?.()
  }

  // ML result for an event arrived (used by the viral bubble)
  result(id, e) {
    if (id === 'Q11' && this.viralEl && e?.confidence?.flags?.includes('suspected_disinformation')) this.viralEl.classList.add('flagged')
  }

  // ---- Q1: sensors. Epicentre arrow at the eastern edge
  seismic(ev) {
    const ep = this.lm.epicenter
    ep.group.visible = true
    const mag = ev?.raw?.magnitude
    ep.labelEl.textContent = 'מוקד הרעידה · כ-15 ק״מ מזרחה' + (mag ? ` · M${mag}` : '')
    let u = 0
    this.anim((dt) => {
      u += dt
      ep.group.children.forEach((m) => { if (m.material) m.material.opacity = 0.55 + 0.45 * Math.sin(u * 4) })
      return !this.state.reset
    })
  }

  // drop, crush, slide and tilt a stack of floors
  _pancake(floors, { axis, outward, fl, dur = 1.8, tiltMax = 0.3, slide = 6, delay = 0 }) {
    const sign = dipSign(axis, outward)
    const n = floors.length
    const finals = floors.map((f, i) => ({
      y: i * fl * 0.32 + (i === n - 1 ? 0.4 : 0),
      sy: i === n - 1 ? 0.6 : 0.32,
      slide: outward.clone().multiplyScalar((slide * (i + 1)) / n),
      ang: sign * tiltMax * (0.3 + (0.7 * (i + 1)) / n) * (0.8 + Math.random() * 0.4),
    }))
    let u = -delay
    const q = new THREE.Quaternion()
    this.anim((dt) => {
      u = Math.min(1, u + dt / dur)
      if (u < 0) return true
      floors.forEach((f, i) => {
        const k = clamp((u - i * 0.07) / (1 - i * 0.07), 0, 1)
        const e = k * k
        const fi = finals[i]
        f.pivot.position.set(f.home.x + fi.slide.x * e, f.home.y + (fi.y - f.home.y) * e, f.home.z + fi.slide.z * e)
        f.pivot.scale.y = 1 + (fi.sy - 1) * e
        f.pivot.quaternion.copy(q.setFromAxisAngle(axis, fi.ang * e))
      })
      return u < 1
    })
  }

  _resetFloors(part) {
    if (!part) return
    for (const f of part.floors) { f.pivot.position.copy(f.home); f.pivot.scale.set(1, 1, 1); f.pivot.quaternion.identity() }
    part.material?.color.set(0xffffff)
  }

  // collapsed parts turn grey with dust
  _dusty(parts, dur) {
    const dust = new THREE.Color(0.66, 0.63, 0.6)
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / dur)
      for (const p of parts) if (p?.material) p.material.color.setRGB(1, 1, 1).lerp(dust, u)
      return u < 1
    })
  }

  // ---- Q2: half of the residential building in שכונה ב׳ pancakes
  collapse() {
    const c = this.lm.collapse
    if (!c || this.state.collapsed) return
    this.state.collapsed = true
    this.sound.boom(1)
    const cut = c.split.cuts[0]
    const outward = new V3().subVectors(c.fall.center, cut).setY(0).normalize()
    this._pancake(c.fall.floors, { axis: c.split.tilt, outward, fl: c.split.floorH, dur: 1.7, tiltMax: 0.28, slide: 5 })
    this._dusty([c.fall], 2)
    let g = 0
    this.anim((dt) => { g = Math.min(1, g + dt / 2.2); c.mound.scale.set(Math.max(0.001, g * 1.2), Math.max(0.001, g), Math.max(0.001, g * 1.2)); return g < 1 })
    for (const f of c.stand.floors) f.pivot.quaternion.setFromAxisAngle(c.split.tilt, -dipSign(c.split.tilt, outward) * 0.01)
    const E = c.fall.center
    this.debris.burst(E.x, 6, E.z, 150, { spread: 16, speed: 10 })
    this.fx.dustBurst(E.x, 2, E.z, 170, 16, { up: 8, out: 15, size: 1.25 })
    let age = 0
    this.fx.add((dt) => {
      age += dt
      if (Math.random() < 0.5) this.fx.dustPuff(E.x + (Math.random() - 0.5) * 22, E.z + (Math.random() - 0.5) * 16, 0.8, 2)
      return age < 14 && !this.state.reset
    })
  }

  collapseAfter() {
    const c = this.lm.collapse
    if (!c) return
    const E = c.fall.center
    this.fx.dustBurst(E.x, 3, E.z, 50, 10, { up: 4, out: 6, size: 0.8 })
    this.sound.crack(this.sound.ctx?.currentTime || 0, 0.4)
  }

  // ---- Q4: police on site, people kept back, tape
  policeAtCollapse() {
    const c = this.lm.collapse
    if (!c) return
    const E = c.fall.center
    const pose = this.net.parkingPose(c.center.x, c.center.z)
    const v = new Vehicle('security_patrol', this.scene)
    v.setPose(pose.x, pose.z, pose.heading)
    v.lights = true
    this.vehicles.push(v)
    const R = Math.max(26, Math.sqrt(c.building.area) * 1.3)
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * Math.PI * 2 + (Math.random() - 0.5) * 0.15
      const r = R + 3 + Math.random() * 7
      const tx = E.x + Math.cos(a) * r, tz = E.z + Math.sin(a) * r
      if (this.world.map.insideBuilding(tx, tz, 1)) continue
      this.people.add({ x: tx + Math.cos(a) * 25, z: tz + Math.sin(a) * 25, tx, tz, delay: Math.random() * 2, speed: 2.2, color: ['#5a6b80', '#c7b8a0', '#2f3b4c', '#a34a3a', '#e8e4da', '#4a6a4a'][k % 6], face: { x: E.x, z: E.z }, tag: 'onlookers' })
    }
    const pts = []
    for (let k = 0; k <= 40; k++) { const a = (k / 40) * Math.PI * 2; pts.push(new V3(c.center.x + Math.cos(a) * R, 1.1, c.center.z + Math.sin(a) * R * 0.85)) }
    const tape = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xff3030, dashSize: 1.6, gapSize: 1.2 }))
    tape.computeLineDistances()
    this.scene.add(tape)
    this.extras.push(tape)
    this.world.siteLight.position.set(pose.x, 6, pose.z)
    let u = 0
    this.anim((dt) => { u += dt; this.world.siteLight.intensity = (u * 1.9) % 1 < 0.3 ? 28 : 2; return !this.state.reset })
  }

  // ---- Q5: gas leak in the old city
  gasLeak() {
    const g = this.lm.gas
    if (!g) return
    this.state.gas = this.fx.add(() => {
      if (Math.random() < 0.7) this.fx.gasPuff(g.leak.x, g.leak.y, g.leak.z)
      return !this.state.reset
    })
  }

  // ---- Q6: fire (flames, flickering light, smoke column), the building chars
  fire() {
    const f = this.lm.fire
    if (!f || this.state.fire) return
    const L = this.world.fireLight, L2 = this.world.fireLight2
    L.position.copy(f.flames[0]).add(new V3(0, 3, 0))
    L2.position.copy(f.roof).add(new V3(0, 4, 0))
    const mat = f.building.material
    const c0 = f.baseColor.clone(), c1 = new THREE.Color('#3b2f25')
    let age = 0, strength = 0
    this.state.fire = { strength: 1 }
    this.fx.add((dt, t) => {
      age += dt
      const target = this.state.fire ? this.state.fire.strength : 0
      strength += (target - strength) * Math.min(1, dt * 0.8)
      const grow = clamp(age / 6, 0.25, 1) * strength
      for (const p of f.flames) if (Math.random() < grow * 0.85) this.fx.flame(p.x, p.y, p.z, 0.8 + grow * 0.5)
      if (Math.random() < 0.85 * Math.max(grow, strength < 0.5 ? 0.6 : 0)) this.fx.smokePuff(f.roof.x, f.roof.y + 2, f.roof.z, 1 + grow * 0.6, strength < 0.5 ? 0.2 : 1)
      const fl = (0.75 + 0.25 * Math.sin(t * 17) * Math.sin(t * 7.3 + 1)) * grow
      L.intensity = 210 * fl
      L2.intensity = 0
      mat.color.copy(c0).lerp(c1, clamp(age / 30, 0, 0.75))
      if (this.state.reset) { L.intensity = L2.intensity = 0; mat.color.copy(c0); return false }
      if (!this.state.fire && strength < 0.02) { L.intensity = L2.intensity = 0; return false }
      return true
    })
  }

  // ---- Q7: sparks at תה״ר באר שבע, then רמות and שכונה ג׳ go dark
  substation() {
    const s = this.lm.substation
    const fl = this.world.flashLight
    fl.position.copy(s.center).add(new V3(0, 14, 0))
    this.sound.zap()
    let age = 0, next = 0
    this.fx.add((dt) => {
      age += dt
      if (age > next && age < 4.5) {
        const p = s.sparkPoints[Math.floor(Math.random() * s.sparkPoints.length)]
        this.fx.sparkBurst(p.x, p.y, p.z, 70)
        fl.intensity = 700
        next = age + 0.15 + Math.random() * 0.45
      }
      fl.intensity *= Math.exp(-dt * 14)
      if (age > 1 && Math.random() < 0.3) this.fx.smokePuff(s.center.x, 7, s.center.z, 0.7, 0.85)
      if (this.state.reset) { fl.intensity = 0; return false }
      return age < 40
    })
    const dark = this.blackoutPred
    let u = 0
    this.anim((dt) => {
      u += dt
      if (this.state.reset) return false
      if (u < 1.0) return true
      if (u < 2.8) { this.city.setPower(dark, () => (Math.random() < 0.45 ? 1 : 0)); return true }
      this.city.setPower(dark, -1)
      this.lm.pump.light.emissiveIntensity = 0
      this.state.pumpOff = true
      this.blackoutLabel.visible = true
      return false
    })
  }

  // ---- Q8: overload rings around every cell tower
  cellOverload() { this.state.cell = true }

  // ---- Q9: ambulances queue at Soroka's emergency entrance
  sorokaQueue() {
    const so = this.lm.soroka
    const er = this.net.project(so.center.x, so.center.z)
    if (!er) return
    for (let k = 0; k < 5; k++) {
      const start = { x: so.center.x - 360 - k * 30, z: so.center.z + 40 }
      const path = this.net.route(start, { x: er.x, z: er.z }, { stopShort: 4 + k * 9.5 })
      if (!path) continue
      const v = new Vehicle('ambulance', this.scene)
      const p0 = new THREE.Vector2(), d0 = new THREE.Vector2()
      path.at(0, p0, d0)
      v.setPose(p0.x, p0.y, Math.atan2(d0.x, d0.y))
      v.lights = true
      v.drive(path, { vmax: 38, delay: k * 0.8 })
      this.vehicles.push(v)
    }
  }

  // ---- Q10: a wall falls across Rager Blvd
  ragerWall() {
    const r = this.lm.rager
    if (!r || this.state.wall) return
    this.state.wall = true
    const Z = new V3(0, 0, 1)
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / 1.15)
      const a = u < 1 ? u * u * 1.5 : 1.5
      r.pivot.rotation.set(0, r.yaw, 0)
      r.pivot.rotateOnAxis(Z, r.fallSign * a)
      if (u >= 1) {
        this.sound.boom(0.7)
        this.fx.dustBurst(r.center.x, 2, r.center.z, 120, 14, { up: 5, out: 13, size: 1 })
        this.debris.burst(r.center.x, 1.5, r.center.z, 120, { spread: 18, speed: 7, dir: r.outward.clone().negate(), tag: 'road' })
        let g = 0
        this.anim((d2) => { g = Math.min(1, g + d2 / 1.5); r.mound.scale.set(g, g, g); return g < 1 })
        return false
      }
      return true
    })
    this.net.block(r.center.x, r.center.z, 20)
    // ambulances stuck south of the debris
    const south = r.dir.z > 0 ? r.dir.clone() : r.dir.clone().negate()
    for (let k = 0; k < 2; k++) {
      const s0 = { x: r.center.x + south.x * (230 + k * 50), z: r.center.z + south.z * (230 + k * 50) }
      const s1 = { x: r.center.x + south.x * (30 + k * 11), z: r.center.z + south.z * (30 + k * 11) }
      const path = this.net.route(s0, s1)
      if (!path) continue
      const v = new Vehicle('ambulance', this.scene)
      const p0 = new THREE.Vector2(), d0 = new THREE.Vector2()
      path.at(0, p0, d0)
      v.setPose(p0.x, p0.y, Math.atan2(d0.x, d0.y))
      v.lights = true
      v.drive(path, { vmax: 30, delay: 0.4 + k * 0.6 })
      this.vehicles.push(v)
    }
  }

  // ---- Q11: viral post bubble over the city
  viral(ev) {
    const el = document.createElement('div')
    el.className = 'viral'
    el.innerHTML = `<div class="v-head"><span class="v-app">💬 קבוצת וואטסאפ · הודעה מועברת</span><span class="v-count">שותף <b>0</b> פעמים</span></div>
      <div class="v-body">${ev.title.replace(/[&<>]/g, '')}</div>
      <div class="v-foot"><span>⚠ אין מקור רשמי</span><span class="v-flag">חשד למידע כוזב</span></div>`
    const o = new CSS2DObject(el)
    o.position.copy(VIRAL_POS)
    o.center.set(0.5, 1)
    this.scene.add(o)
    this.extras.push(o)
    this.viralEl = el
    requestAnimationFrame(() => el.classList.add('in'))
    let u = 0
    const b = el.querySelector('.v-count b')
    this.anim((dt) => {
      u += dt
      const n = 14800 * (1 - Math.exp(-u / 7)) * (0.97 + 0.03 * Math.sin(u))
      b.textContent = Math.round(n).toLocaleString('he-IL')
      return !this.state.reset && u < 90
    })
  }

  // ---- Q12: cracks in בי״ס מצפה, students gather in the yard
  school() {
    const s = this.lm.school
    if (!s) return
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / 1.6)
      for (const c of s.cracks) c.material.opacity = u
      return u < 1
    })
    this.fx.dustBurst(s.center.x, 4, s.center.z, 26, 18, { up: 2, out: 4, size: 0.45 })
    const shirts = ['#f4f4f2', '#f4f4f2', '#2f5fa8', '#4a78c2', '#f4f4f2', '#c7d4e8', '#e2b23a', '#d24f45']
    const yard = s.yard.pts
    for (let i = 0; i < 240; i++) {
      const t = yard[Math.floor(Math.random() * yard.length)]
      this.people.add({
        x: s.door.x + (Math.random() - 0.5) * 6, z: s.door.z + (Math.random() - 0.5) * 6,
        tx: t.x + (Math.random() - 0.5) * 3, tz: t.z + (Math.random() - 0.5) * 3,
        delay: (i / 30) * 1.1 + Math.random() * 0.3, speed: 2.6 + Math.random() * 0.8, color: shirts[i % shirts.length], tag: 'school',
      })
    }
  }

  // ---- Q13: the main building of the Sami Shamoon College (SCE) partially collapses
  sce() {
    const s = this.lm.sce
    if (!s || this.state.sce) return
    this.state.sce = true
    this.sound.boom(1.4)
    setTimeout(() => this.sound.boom(0.8), 650)
    const tilt = s.split.tilt
    const [cutA, cutB] = s.split.cuts
    // the wing pancakes
    if (s.wing) {
      const outward = new V3().subVectors(s.wing.center, cutA).setY(0).normalize()
      this._pancake(s.wing.floors, { axis: tilt, outward, fl: s.split.floorH, dur: 2.1, tiltMax: 0.34, slide: 11 })
    }
    this._dusty([s.wing, s.sag], 2.4)
    // the middle section breaks at the standing part and sags towards the wing
    if (s.sag) {
      const hinge = new THREE.Group()
      hinge.position.set(cutB.x, s.split.height, cutB.z)
      this.scene.add(hinge)
      this.state.hinge = { hinge, floors: s.sag.floors, parent: s.sag.floors[0].pivot.parent }
      for (const f of s.sag.floors) hinge.attach(f.pivot)
      const toward = new V3().subVectors(cutA, cutB).setY(0).normalize()
      const sign = dipSign(tilt, toward)
      let u = -0.35
      this.anim((dt) => {
        u = Math.min(1, u + dt / 1.9)
        if (u < 0) return true
        const e = u * u
        hinge.quaternion.setFromAxisAngle(tilt, sign * 0.2 * e)
        hinge.position.y = s.split.height - 2.2 * e
        return u < 1
      })
    }
    let g = 0
    this.anim((dt) => { g = Math.min(1, g + dt / 2.6); s.mound.scale.set(Math.max(0.001, g * 1.15), Math.max(0.001, g), Math.max(0.001, g * 1.15)); return g < 1 })
    const W = s.wing ? s.wing.center : s.center
    this.debris.burst(W.x, 6, W.z, 170, { spread: 30, speed: 12, size: [0.5, 2.2], tag: 'sce' })
    this.debris.burst(cutB.x, 9, cutB.z, 50, { spread: 10, speed: 6, size: [0.4, 1.6], tag: 'sce' })
    this.fx.dustBurst(W.x, 2, W.z, 200, 30, { up: 9, out: 20, size: 1.35 })
    if (s.sag) this.fx.dustBurst(s.sag.center.x, 6, s.sag.center.z, 60, 16, { up: 6, out: 10, size: 1 })
    let age = 0
    this.fx.add((dt) => {
      age += dt
      if (Math.random() < 0.3) this.fx.dustPuff(W.x + (Math.random() - 0.5) * 50, W.z + (Math.random() - 0.5) * 40, 1, 2)
      return age < 18 && !this.state.reset
    })
    // students flee the standing part of the building and gather on open campus ground
    const colors = ['#f4f4f2', '#2b2e33', '#3b4f73', '#c7b8a0', '#8e2b2b', '#e9e4d8', '#5a6b80', '#d9a441', '#4a6a4a']
    const exits = s.exits.length ? s.exits : [{ x: s.center.x, z: s.center.z + 20 }]
    for (let i = 0; i < 190; i++) {
      const e = exits[i % exits.length]
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 22
      this.people.add({
        x: e.x + (Math.random() - 0.5) * 3, z: e.z + (Math.random() - 0.5) * 3,
        tx: s.gather.x + Math.cos(a) * r, tz: s.gather.z + Math.sin(a) * r,
        delay: 0.6 + Math.random() * 5.5, speed: 4 + Math.random() * 1.8, color: colors[i % colors.length], face: { x: W.x, z: W.z }, tag: 'sce',
      })
    }
  }

  // ---- when the commander's task is done ------------------------------------------------
  resolve({ eventIds = [], serviceId, resourceType }) {
    const has = (...ids) => ids.some((i) => eventIds.includes(i))
    if ((has('Q6', 'Q5') && resourceType === 'fire_team') || (has('Q6') && !resourceType)) {
      if (this.state.fire) this.state.fire.strength = 0
      this.state.fire = null
      if (this.state.gas) { this.fx.remove(this.state.gas); this.state.gas = null }
    }
    if ((has('Q10') || serviceId === 'svc-road-soroka') && (resourceType === 'field_team' || !resourceType)) {
      const r = this.lm.rager
      let g = 1
      this.anim((dt) => { g = Math.max(0.001, g - dt / 2); r.mound.scale.setScalar(g); return g > 0.001 })
      r.pivot.visible = false
      this.debris.clear('road')
      this.net.unblock()
    }
    if (serviceId === 'svc-water-pump-d' || resourceType === 'generator') {
      this.state.pumpOff = false
      this.lm.pump.light.emissiveIntensity = 2.2
    }
  }

  // ---- overlays --------------------------------------------------------------------------
  _initRings() {
    const tex = ringTexture()
    this.ringPool = []
    for (let i = 0; i < 32; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0xff5a3a).multiplyScalar(2.6), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }))
      m.visible = false
      m.renderOrder = 4
      this.scene.add(m)
      this.ringPool.push({ m, age: 0 })
    }
    this.ringClock = 0
  }

  _updateRings(dt, t) {
    const towers = this.lm.towers
    if (this.state.cell) {
      this.ringClock += dt
      if (this.ringClock > 0.55) {
        this.ringClock = 0
        for (const tw of towers) {
          const r = this.ringPool.find((x) => !x.m.visible)
          if (!r) break
          r.m.visible = true; r.age = 0; r.m.position.copy(tw.pos)
        }
      }
      for (const tw of towers) tw.beacon.emissiveIntensity = (t * 4) % 1 < 0.5 ? 18 : 1
    } else for (const tw of towers) tw.beacon.emissiveIntensity = (t * 0.8) % 1 < 0.15 ? 6 : 0.6
    for (const r of this.ringPool) {
      if (!r.m.visible) continue
      r.age += dt
      const u = r.age / 1.6
      r.m.scale.setScalar(8 + u * 110)
      r.m.material.opacity = Math.max(0, 1 - u)
      if (u >= 1) r.m.visible = false
    }
    this.lm.municipality.beacon.emissiveIntensity = (t * 0.9) % 1 < 0.2 ? 8 : 0.8
    if (!this.state.pumpOff) this.lm.pump.fan.rotation.y += dt * 9
  }

  // the districts fed by the substation: רמות and שכונה ג׳ (OSM neighbourhood points)
  _initBlackout() {
    const map = this.world.map
    const zones = [['רמות', 760], ["רמות ד'", 520], ['שכונה ג', 640]]
      .map(([n, r]) => { const p = map.places.find((q) => q.name === n); return p ? { x: p.x, z: p.z, r } : null })
      .filter(Boolean)
    this.blackoutPred = (b) => zones.some((z) => Math.hypot(b.cx - z.x, b.cz - z.z) < z.r)
    const el = document.createElement('div')
    el.className = 'zone-label'
    el.innerHTML = '⚡ הפסקת חשמל · רמות ושכונה ג׳'
    const lb = new CSS2DObject(el)
    const s = this.lm.substation.center
    lb.position.set(s.x, 160, s.z)
    lb.visible = false
    this.scene.add(lb)
    this.blackoutLabel = lb
  }

  // ---- reset ------------------------------------------------------------------------------
  reset() {
    this.state.reset = true
    for (const fn of [...this.anims]) fn(0, 0)
    this.anims.clear()
    if (this.state.hinge) {
      const { hinge, floors, parent } = this.state.hinge
      hinge.quaternion.identity()
      hinge.position.y = this.lm.sce.split.height
      hinge.updateMatrixWorld(true)
      for (const f of floors) parent.attach(f.pivot)
      this.scene.remove(hinge)
    }
    this.state = {}
    this.fx.clear()
    this.debris.clear()
    this.people.clear()
    for (const v of this.vehicles) v.dispose(this.scene)
    this.vehicles = []
    for (const o of this.extras) { this.scene.remove(o); if (o.element) o.element.remove() }
    this.extras = []
    this.viralEl = null
    const c = this.lm.collapse
    if (c) { this._resetFloors(c.fall); this._resetFloors(c.stand); c.mound.scale.setScalar(0.001) }
    const s = this.lm.sce
    if (s) { this._resetFloors(s.wing); this._resetFloors(s.sag); this._resetFloors(s.stand); s.mound.scale.setScalar(0.001) }
    const r = this.lm.rager
    if (r) { r.pivot.rotation.set(0, r.yaw, 0); r.pivot.visible = true; r.mound.scale.setScalar(0.001) }
    this.net.unblock()
    if (this.lm.school) for (const cr of this.lm.school.cracks) cr.material.opacity = 0
    this.city.restorePower()
    this.lm.pump.light.emissiveIntensity = 2.2
    this.blackoutLabel.visible = false
    this.lm.epicenter.group.visible = false
    const w = this.world
    w.fireLight.intensity = w.fireLight2.intensity = w.flashLight.intensity = w.siteLight.intensity = 0
    for (const rr of this.ringPool) rr.m.visible = false
    if (this.lm.fire) this.lm.fire.building.material.color.copy(this.lm.fire.baseColor)
  }
}
