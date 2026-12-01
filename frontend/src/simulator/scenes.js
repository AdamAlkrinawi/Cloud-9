// What happens in the 3D world when each report is sent (Q1..Q12), what happens when the
// commander's task for it is done, and how everything is restored on reset.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { Vehicle } from './vehicles.js'
import { clamp } from './geo.js'
import { M } from './materials.js'
import { ringTexture } from './textures.js'

// where the viral post floats (above the city centre); its report marker stands under it
export const VIRAL_POS = new THREE.Vector3(-60, 300, 420)

// physical debris chunks
class Debris {
  constructor(scene, max = 420) {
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
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); this.p = new THREE.Vector3(); this.s = new THREE.Vector3()
  }

  burst(cx, cy, cz, n, { spread = 8, speed = 9, size = [0.4, 1.6], dir = null } = {}) {
    for (let k = 0; k < n && this.items.length < this.max; k++) {
      const a = Math.random() * Math.PI * 2
      const sp = speed * (0.3 + Math.random())
      const v = dir ? new THREE.Vector3(dir.x * sp + (Math.random() - 0.5) * 4, 2 + Math.random() * 5, dir.z * sp + (Math.random() - 0.5) * 4)
        : new THREE.Vector3(Math.cos(a) * sp, 2 + Math.random() * 6, Math.sin(a) * sp)
      const s = size[0] + Math.random() * (size[1] - size[0])
      this.items.push({
        p: new THREE.Vector3(cx + (Math.random() - 0.5) * spread, cy + Math.random() * 4, cz + (Math.random() - 0.5) * spread),
        v, r: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6), w: new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8),
        s: new THREE.Vector3(s * (0.7 + Math.random() * 0.6), s * (0.4 + Math.random() * 0.4), s * (0.7 + Math.random() * 0.6)), rest: false, tag: dir ? 'road' : 'site',
      })
    }
  }

  clear(tag) {
    this.items = tag ? this.items.filter((i) => i.tag !== tag) : []
    this.mesh.count = this.items.length
  }

  update(dt) {
    this.items.forEach((d, i) => {
      if (!d.rest) {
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
      }
      this.m.compose(d.p, this.q.setFromEuler(this.e.set(d.r.x, d.r.y, d.r.z)), d.s)
      this.mesh.setMatrixAt(i, this.m)
    })
    this.mesh.count = this.items.length
    this.mesh.instanceMatrix.needsUpdate = true
  }
}

export class Scenes {
  constructor(ctx) {
    Object.assign(this, ctx) // world, fx, sound, people, net, lm, city, markers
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
      return this.state.reset !== true
    })
  }

  // ---- Q2: half of the apartment building pancakes
  collapse() {
    const c = this.lm.collapse
    if (this.state.collapsed) return
    this.state.collapsed = true
    this.sound.boom(1)
    const parts = c.halves.east
    const finals = parts.map((p, f) => {
      const top = f === parts.length - 1
      return {
        y: top ? 4 * 1.05 + 0.4 : f * 1.05,
        x: p.home.x + (top ? 4.5 : f * 1.15),
        sy: top ? 1 : 0.33,
        rz: -(0.04 + f * 0.07),
        rx: (Math.random() - 0.5) * 0.14,
      }
    })
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / 1.7)
      parts.forEach((p, f) => {
        const k = clamp((u - f * 0.06) / (1 - f * 0.06), 0, 1)
        const e = k * k
        const fi = finals[f]
        p.part.position.set(p.home.x + (fi.x - p.home.x) * e, p.home.y + (fi.y - p.home.y) * e, 0)
        p.part.scale.y = 1 + (fi.sy - 1) * e
        p.part.rotation.set(fi.rx * e, 0, fi.rz * e)
      })
      c.mound.scale.set(clamp(u * 1.4, 0.001, 1), clamp(u * 1.2, 0.001, 1), clamp(u * 1.4, 0.001, 1))
      return u < 1
    })
    // the standing half leans a little
    c.halves.west.forEach((p) => { p.part.rotation.z = -0.012; p.part.position.x = p.home.x + 0.06 * p.home.y })
    const E = c.east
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
    const E = this.lm.collapse.east
    this.fx.dustBurst(E.x, 3, E.z, 50, 10, { up: 4, out: 6, size: 0.8 })
    this.sound.crack(this.sound.ctx?.currentTime || 0, 0.4)
  }

  // ---- Q4: police on site, people kept back, tape
  policeAtCollapse() {
    const c = this.lm.collapse
    const pose = this.net.parkingPose(c.center.x + 22, c.center.z + 18)
    const v = new Vehicle('security_patrol', this.scene)
    v.setPose(pose.x, pose.z, pose.heading)
    v.lights = true
    this.vehicles.push(v)
    const E = c.east
    for (let k = 0; k < 26; k++) {
      const a = -0.4 + (k / 26) * 2.4 + (Math.random() - 0.5) * 0.1
      const r = 30 + Math.random() * 7
      const tx = E.x + Math.cos(a) * r, tz = E.z + Math.sin(a) * r
      this.people.add({ x: tx + Math.cos(a) * 25, z: tz + Math.sin(a) * 25, tx, tz, delay: Math.random() * 2, speed: 2.2, color: ['#5a6b80', '#c7b8a0', '#2f3b4c', '#a34a3a', '#e8e4da', '#4a6a4a'][k % 6], face: { x: E.x, z: E.z }, tag: 'onlookers' })
    }
    // police tape
    const pts = []
    for (let k = 0; k <= 40; k++) { const a = (k / 40) * Math.PI * 2; pts.push(new THREE.Vector3(c.center.x + Math.cos(a) * 30, 1.1, c.center.z + Math.sin(a) * 22)) }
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
    this.state.gas = this.fx.add(() => {
      if (Math.random() < 0.7) this.fx.gasPuff(g.leak.x, g.leak.y, g.leak.z)
      return !this.state.reset
    })
  }

  // ---- Q6: fire (flames, flickering light, smoke column), building chars
  fire() {
    const f = this.lm.fire
    if (this.state.fire) return
    const L = this.world.fireLight, L2 = this.world.fireLight2
    L.position.copy(f.flames[0]).add(new THREE.Vector3(0, 3, 4))
    L2.position.copy(f.roof).add(new THREE.Vector3(0, 4, 0))
    const mat = f.building.material
    const c0 = mat.color.clone(), c1 = new THREE.Color('#3b2f25')
    let age = 0, strength = 0
    this.state.fire = { strength: 1 }
    this.state.fireFn = this.fx.add((dt, t) => {
      age += dt
      const target = this.state.fire ? this.state.fire.strength : 0
      strength += (target - strength) * Math.min(1, dt * 0.8)
      const grow = clamp(age / 6, 0.25, 1) * strength
      for (const p of f.flames) if (Math.random() < grow * 0.85) this.fx.flame(p.x, p.y, p.z, 0.8 + grow * 0.5)
      if (Math.random() < 0.85 * Math.max(grow, strength < 0.5 ? 0.6 : 0)) this.fx.smokePuff(f.roof.x, f.roof.y + 2, f.roof.z, 1 + grow * 0.6, strength < 0.5 ? 0.2 : 1)
      const fl = (0.75 + 0.25 * Math.sin(t * 17) * Math.sin(t * 7.3 + 1)) * grow
      L.intensity = 150 * fl
      L2.intensity = 95 * fl * (0.8 + 0.2 * Math.sin(t * 11))
      mat.color.copy(c0).lerp(c1, clamp(age / 30, 0, 0.75))
      if (this.state.reset) { L.intensity = L2.intensity = 0; mat.color.copy(c0); return false }
      if (!this.state.fire && strength < 0.02) { L.intensity = L2.intensity = 0; return false }
      return true
    })
  }

  // ---- Q7: sparks at the substation, then שכונה ד׳ goes dark
  substation() {
    const s = this.lm.substation
    const fl = this.world.flashLight
    fl.position.copy(s.center).add(new THREE.Vector3(0, 14, 0))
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
      if (age > 1 && Math.random() < 0.3) this.fx.smokePuff(s.center.x, 7, s.center.z + 6, 0.7, 0.85)
      if (this.state.reset) { fl.intensity = 0; return false }
      return age < 40
    })
    // blackout: flicker, then off
    const dalet = (b) => b.district === 'dalet'
    let u = 0
    this.anim((dt) => {
      u += dt
      if (this.state.reset) return false
      if (u < 1.0) return true
      if (u < 2.8) { this.city.setPower(dalet, () => (Math.random() < 0.45 ? 1 : 0)); return true }
      this.city.setPower(dalet, 0)
      this.lm.pump.light.emissiveIntensity = 0
      this.state.pumpOff = true
      this.blackout.visible = true
      this.dome.visible = true
      this.blackoutLabel.visible = true
      return false
    })
  }

  // ---- Q8: overload rings around every cell tower
  cellOverload() { this.state.cell = true }

  // ---- Q9: ambulances queue at Soroka's ER
  sorokaQueue() {
    const so = this.lm.soroka
    const start = new THREE.Vector3(so.erRoadStart.x - 170, 0, -330)
    for (let k = 0; k < 5; k++) {
      const path = this.net.route({ x: start.x - k * 32, z: start.z }, { x: so.er.x, z: so.er.z }, { stopShort: 4 + k * 9.5 })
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
    if (this.state.wall) return
    this.state.wall = true
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / 1.15)
      const a = u < 1 ? u * u * 1.5 : 1.5
      r.pivot.rotation.z = -a
      if (u >= 1) {
        this.sound.boom(0.7)
        this.fx.dustBurst(r.center.x - 6, 2, r.center.z, 120, 14, { up: 5, out: 13, size: 1 })
        this.debris.burst(r.building.x + 12, 1.5, r.center.z, 120, { spread: 20, speed: 9, dir: { x: 1, z: 0 } })
        let g = 0
        this.anim((d2) => { g = Math.min(1, g + d2 / 1.5); r.mound.scale.set(g, g, g); return g < 1 })
        return false
      }
      return true
    })
    this.net.block(r.center.x, r.center.z, 16)
    // ambulances stuck south of the debris
    for (let k = 0; k < 2; k++) {
      const z0 = r.center.z + 230 + k * 50
      const path = this.net.route({ x: r.center.x + 8, z: z0 }, { x: r.center.x + 8, z: r.center.z + 26 + k * 11 })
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

  // ---- Q12: cracks in the school, students gather in the yard
  school() {
    const s = this.lm.school
    let u = 0
    this.anim((dt) => {
      u = Math.min(1, u + dt / 1.6)
      for (const c of s.cracks) c.material.opacity = u
      return u < 1
    })
    this.fx.dustBurst(s.wingA.position.x, 4, s.wingA.position.z + 9, 26, 22, { up: 2, out: 4, size: 0.45 })
    const shirts = ['#f4f4f2', '#f4f4f2', '#2f5fa8', '#4a78c2', '#f4f4f2', '#c7d4e8', '#e2b23a', '#d24f45']
    const Y = s.yard
    let k = 0
    for (let cls = 0; cls < 8; cls++) {
      const cx = Y.x - Y.hw + 6 + (cls % 4) * ((Y.hw * 2 - 12) / 3)
      const cz = Y.z - Y.hd + 8 + Math.floor(cls / 4) * (Y.hd - 2)
      for (let i = 0; i < 30; i++, k++) {
        this.people.add({
          x: s.door.x + (Math.random() - 0.5) * 6, z: s.door.z + 6 + Math.random() * 3,
          tx: cx + (i % 6) * 1.6 + (Math.random() - 0.5) * 0.6, tz: cz + Math.floor(i / 6) * 1.7 + (Math.random() - 0.5) * 0.6,
          delay: cls * 1.1 + i * 0.05, speed: 2.6 + Math.random() * 0.8, color: shirts[(i + cls) % shirts.length], tag: 'school',
        })
      }
      this.people.add({ x: s.door.x, z: s.door.z + 6, tx: cx - 2.5, tz: cz - 2, delay: cls * 1.1, speed: 2.2, color: '#3b3f46', tag: 'school' })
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
    if (has('Q10') && (resourceType === 'field_team' || !resourceType)) {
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
    for (let i = 0; i < 28; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0xff5a3a).multiplyScalar(2.6), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }))
      m.visible = false
      m.renderOrder = 4
      this.scene.add(m)
      this.ringPool.push({ m, age: 0, tower: null })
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
    // municipality beacon + pump fan
    this.lm.municipality.beacon.emissiveIntensity = (t * 0.9) % 1 < 0.2 ? 8 : 0.8
    if (!this.state.pumpOff) this.lm.pump.fan.rotation.y += dt * 9
  }

  _initBlackout() {
    const s = this.lm.substation.center
    const g = new THREE.CircleGeometry(900, 64).rotateX(-Math.PI / 2)
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x0b1530, transparent: true, opacity: 0.22, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -30 }))
    m.position.set(s.x + 350, 0.7, s.z - 80)
    m.visible = false
    this.scene.add(m)
    this.blackout = m
    // a dark translucent dome over the district that lost power
    const dg = new THREE.SphereGeometry(1, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2)
    const dome = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ color: 0x0a1430, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }))
    dome.scale.set(880, 150, 880)
    dome.position.copy(m.position)
    dome.visible = false
    dome.renderOrder = 2
    this.scene.add(dome)
    this.dome = dome
    const el = document.createElement('div')
    el.className = 'zone-label'
    el.innerHTML = '⚡ הפסקת חשמל · שכונה ד׳'
    const lb = new CSS2DObject(el)
    lb.position.set(m.position.x, 190, m.position.z)
    lb.visible = false
    this.scene.add(lb)
    this.blackoutLabel = lb
  }

  // ---- reset ------------------------------------------------------------------------------
  reset() {
    this.state.reset = true
    for (const fn of [...this.anims]) fn(0, 0)
    this.anims.clear()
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
    for (const side of ['east', 'west']) for (const p of c.halves[side]) { p.part.position.copy(p.home); p.part.scale.set(1, 1, 1); p.part.rotation.set(0, 0, 0) }
    c.mound.scale.setScalar(0.001)
    const r = this.lm.rager
    r.pivot.rotation.z = 0
    r.pivot.visible = true
    r.mound.scale.setScalar(0.001)
    this.net.unblock()
    for (const cr of this.lm.school.cracks) cr.material.opacity = 0
    this.city.restorePower()
    this.lm.pump.light.emissiveIntensity = 2.2
    this.blackout.visible = false
    this.dome.visible = false
    this.blackoutLabel.visible = false
    this.lm.epicenter.group.visible = false
    const w = this.world
    w.fireLight.intensity = w.fireLight2.intensity = w.flashLight.intensity = w.siteLight.intensity = 0
    for (const rr of this.ringPool) rr.m.visible = false
    const fb = this.lm.fire.building.material
    fb.color.set('#d8bf95')
  }
}

