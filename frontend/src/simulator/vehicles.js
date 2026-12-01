// Emergency vehicles (dispatched after the commander approves a task) and background traffic.
import * as THREE from 'three'
import { M } from './materials.js'
import { Path } from './roads.js'

const V2 = THREE.Vector2
const unit = new THREE.BoxGeometry(1, 1, 1)
const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.36, 12).rotateZ(Math.PI / 2)
const tyre = new THREE.MeshStandardMaterial({ color: 0x1c1d1f, roughness: 0.9 })

export const VEHICLE = {
  ambulance: { L: 6.4, W: 2.3, H: 2.75, body: 0xf4f4f1, stripe: 0xd32f2f, lights: [0xff2424, 0x2a6bff], he: 'מד״א', icon: '🚑', route: '#ff5a6e' },
  fire_team: { L: 9.6, W: 2.55, H: 3.1, body: 0xc41e1e, stripe: 0xf2f2f2, lights: [0xff2424, 0xffffff], ladder: true, he: 'כבאות', icon: '🚒', route: '#ff7a3d' },
  search_rescue: { L: 8.8, W: 2.55, H: 3.2, body: 0x5b6b3a, stripe: 0xff8a00, lights: [0xff8a00, 0x2a6bff], crane: true, he: 'חילוץ', icon: '🚛', route: '#ffb04a' },
  security_patrol: { L: 4.8, W: 1.9, H: 1.5, body: 0xf4f6f8, stripe: 0x1f4fa0, lights: [0x2a6bff, 0xff2424], sedan: true, he: 'משטרה', icon: '🚓', route: '#6aa8ff' },
  field_team: { L: 7.4, W: 2.5, H: 3.0, body: 0xe0a82e, stripe: 0x2b2b2b, lights: [0xffa000, 0xffa000], loader: true, he: 'תשתיות', icon: '🚜', route: '#ffd34a' },
  generator: { L: 8.2, W: 2.5, H: 3.0, body: 0xdedbd2, stripe: 0xff8a1c, lights: [0xffa000, 0xffa000], genset: true, he: 'גנרטור', icon: '⚡', route: '#ffd34a' },
}

function part(g, mat, w, h, d, x, y, z) {
  const m = new THREE.Mesh(unit, mat)
  m.scale.set(w, h, d)
  m.position.set(x, y + h / 2, z)
  m.castShadow = true
  g.add(m)
  return m
}

export function makeVehicleModel(type) {
  const s = VEHICLE[type] || VEHICLE.field_team
  const g = new THREE.Group()
  const body = new THREE.MeshStandardMaterial({ color: s.body, roughness: 0.45, metalness: 0.3 })
  const stripe = new THREE.MeshStandardMaterial({ color: s.stripe, roughness: 0.6 })
  const la = new THREE.MeshStandardMaterial({ color: 0x150505, emissive: s.lights[0], emissiveIntensity: 0, roughness: 0.4 })
  const lb = new THREE.MeshStandardMaterial({ color: 0x050515, emissive: s.lights[1], emissiveIntensity: 0, roughness: 0.4 })
  const { L, W, H } = s
  const axles = s.sedan ? [L * 0.32, -L * 0.32] : [L / 2 - 1.3, -L / 2 + 1.4, ...(L > 8 ? [-L / 2 + 2.6] : [])]
  for (const z of axles) for (const x of [-W / 2 + 0.15, W / 2 - 0.15]) {
    const w = new THREE.Mesh(wheelGeo, tyre)
    w.position.set(x, 0.5, z)
    g.add(w)
  }
  let barY
  if (s.sedan) {
    part(g, body, W, 0.75, L, 0, 0.42, 0)
    part(g, M.glass, W - 0.16, 0.58, L * 0.46, 0, 1.17, -0.15)
    part(g, body, W - 0.2, 0.06, L * 0.42, 0, 1.75, -0.15)
    part(g, stripe, W + 0.04, 0.22, L * 0.7, 0, 0.72, 0)
    barY = 1.81
  } else {
    part(g, M.darkMetal, W, 0.45, L, 0, 0.45, 0)
    part(g, body, W, H - 1.1, 2.2, 0, 0.9, L / 2 - 1.1)
    part(g, M.glass, W - 0.2, 0.9, 0.1, 0, H - 1.25, L / 2 - 0.02)
    barY = H - 0.2 + 0.02
    if (s.genset) {
      part(g, M.darkMetal, W, 0.25, L - 2.4, 0, 0.9, -1.2)
      part(g, stripe, W - 0.3, 2.0, L - 3.4, 0, 1.15, -1.5)
      part(g, M.darkMetal, 0.25, 0.9, 0.25, 0.6, 3.15, -2.6)
    } else if (s.loader) {
      part(g, body, W, H - 1.3, L - 3.2, 0, 0.9, -1.4)
      part(g, M.darkMetal, W + 0.5, 1.0, 1.0, 0, 0.3, L / 2 + 0.6)
    } else {
      part(g, body, W, H - 0.9, L - 2.3, 0, 0.9, -1.15)
      part(g, stripe, W + 0.04, 0.32, L - 0.3, 0, 1.6, 0)
      if (s.ladder) {
        part(g, M.metal, 0.12, 0.12, L - 1.5, -0.55, H + 0.05, -0.6)
        part(g, M.metal, 0.12, 0.12, L - 1.5, 0.55, H + 0.05, -0.6)
        for (let k = 0; k < 9; k++) part(g, M.metal, 1.1, 0.08, 0.08, 0, H + 0.07, -L / 2 + 1.2 + k * 0.85)
      }
      if (s.crane) part(g, M.darkMetal, 0.4, 0.4, 3.6, 0, H, -1.8)
    }
  }
  const a = part(g, la, 0.55, 0.22, 0.35, -0.42, barY, s.sedan ? -0.15 : L / 2 - 1.1)
  const b = part(g, lb, 0.55, 0.22, 0.35, 0.42, barY, s.sedan ? -0.15 : L / 2 - 1.1)
  a.castShadow = b.castShadow = false
  return { group: g, la, lb, spec: s }
}

export class Vehicle {
  constructor(type, scene) {
    this.type = type
    const m = makeVehicleModel(type)
    this.model = m
    this.group = m.group
    scene.add(this.group)
    this.path = null
    this.s = 0
    this.speed = 0
    this.vmax = 30
    this.lights = false
    this.phase = Math.random()
    this.pos = new V2()
    this.dir = new V2(0, 1)
  }

  setPose(x, z, heading) {
    this.group.position.set(x, 0, z)
    this.group.rotation.y = heading
    this.pos.set(x, z)
    this.path = null
  }

  drive(path, { vmax = 30, onArrive, delay = 0 } = {}) {
    this.path = path
    this.s = 0
    this.speed = Math.min(this.speed, 6)
    this.vmax = vmax
    this.onArrive = onArrive
    this.delay = delay
  }

  get remaining() { return this.path ? this.path.length - this.s : 0 }

  update(dt, t) {
    if (this.delay > 0) this.delay -= dt
    else if (this.path) {
      const left = this.path.length - this.s
      const brake = Math.max(2.5, Math.sqrt(2 * 9 * Math.max(0, left - 1)))
      const target = Math.min(this.vmax, brake)
      this.speed += Math.sign(target - this.speed) * Math.min(Math.abs(target - this.speed), (target > this.speed ? 7 : 14) * dt * (this.vmax / 25))
      this.s += this.speed * dt
      this.path.at(this.s, this.pos, this.dir)
      this.group.position.set(this.pos.x, 0, this.pos.y)
      const h = Math.atan2(this.dir.x, this.dir.y)
      let dh = h - this.group.rotation.y
      dh = Math.atan2(Math.sin(dh), Math.cos(dh))
      this.group.rotation.y += dh * Math.min(1, dt * 10)
      if (left < 0.8) {
        const cb = this.onArrive
        this.path = null
        this.speed = 0
        this.onArrive = null
        cb?.()
      }
    }
    const { la, lb } = this.model
    if (this.lights) {
      const p = (t * 1.9 + this.phase) % 1
      la.emissiveIntensity = (p < 0.12 || (p > 0.2 && p < 0.32)) ? 16 : 0.4
      lb.emissiveIntensity = ((p > 0.5 && p < 0.62) || (p > 0.7 && p < 0.82)) ? 16 : 0.4
    } else {
      la.emissiveIntensity = lb.emissiveIntensity = 0
    }
  }

  dispose(scene) {
    scene.remove(this.group)
  }
}

// glowing ribbon showing a dispatched vehicle's route
export function routeRibbon(path, color) {
  const pts = path.pts
  const pos = [], idx = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]
    const d = new V2().subVectors(b, a).normalize()
    const n = new V2(-d.y, d.x).multiplyScalar(3)
    pos.push(pts[i].x - n.x, 0.9, pts[i].y - n.y, pts[i].x + n.x, 0.9, pts[i].y + n.y)
    if (i < pts.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2.6), transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -24 }))
  m.renderOrder = 3
  return m
}

// --- background traffic --------------------------------------------------------------------

const LANE = { boulevard: 8.6, highway: 7.2, avenue: 5.2 }
const KINDS = ['boulevard', 'avenue', 'highway']

export class Traffic {
  constructor(net, scene, count = 80, seed = 5) {
    this.net = net
    let s = seed
    this.r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    const bodyGeo = new THREE.BoxGeometry(1.8, 0.8, 4.4).translate(0, 0.72, 0)
    const cabGeo = new THREE.BoxGeometry(1.58, 0.62, 2.2).translate(0, 1.42, -0.2)
    const tailGeo = new THREE.BoxGeometry(1.6, 0.18, 0.08).translate(0, 0.95, -2.22)
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff1a1a, emissiveIntensity: 0.8 })
    this.body = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.45 }), count)
    this.cab = new THREE.InstancedMesh(cabGeo, M.glass, count)
    this.tail = new THREE.InstancedMesh(tailGeo, this.tailMat, count)
    const colors = ['#f4f4f2', '#d9dcdf', '#b9bec4', '#2b2e33', '#3b4f73', '#8e2b2b', '#f4f4f2', '#5b6670', '#e9e4d8']
    const col = new THREE.Color()
    for (let i = 0; i < count; i++) this.body.setColorAt(i, col.set(colors[i % colors.length]))
    for (const m of [this.body, this.cab, this.tail]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; scene.add(m) }
    this.body.castShadow = true
    this.edges = net.edges.filter((e) => KINDS.includes(e.kind))
    this.cars = []
    for (let i = 0; i < count; i++) this.cars.push(this._spawn())
    this.stopping = false
    this.m = new THREE.Matrix4()
    this.q = new THREE.Quaternion()
    this.p = new THREE.Vector3()
    this.one = new THREE.Vector3(1, 1, 1)
    this.Y = new THREE.Vector3(0, 1, 0)
  }

  _spawn() {
    const e = this.edges[Math.floor(this.r() * this.edges.length)]
    const fwd = this.r() < 0.5
    const car = { e, from: fwd ? e.a : e.b, to: fwd ? e.b : e.a, s: this.r() * e.len, v: 11 + this.r() * 6, vmax: 11 + this.r() * 6 }
    this._path(car)
    return car
  }

  _path(car) {
    const A = this.net.nodes[car.from].p, B = this.net.nodes[car.to].p
    const d = new V2().subVectors(B, A).normalize()
    const o = LANE[car.e.kind] || 4
    const n = new V2(-d.y, d.x).multiplyScalar(o)
    car.path = new Path([A.clone().add(n), B.clone().add(n)])
  }

  _next(car) {
    const opts = this.net.adj[car.to].filter(({ e }) => KINDS.includes(e.kind) && e !== car.e && !this.net.blockedEdges.has(e.id))
    const pick = opts.length ? opts[Math.floor(this.r() * opts.length)] : this.net.adj[car.to].find(({ e }) => e === car.e)
    if (!pick) return false
    car.e = pick.e
    car.from = car.to
    car.to = pick.to
    car.s = 0
    this._path(car)
    return true
  }

  stopAll() { this.stopping = true }
  reset() {
    this.stopping = false
    this.tailMat.emissiveIntensity = 0.8
    for (const c of this.cars) c.v = c.vmax
  }

  update(dt, t) {
    const pos = new V2(), dir = new V2()
    this.cars.forEach((c, i) => {
      if (this.stopping) c.v = Math.max(0, c.v - 7 * dt)
      c.s += c.v * dt
      if (c.s > c.path.length) {
        const over = c.s - c.path.length
        if (!this._next(c)) c.s = c.path.length
        else c.s = over
      }
      c.path.at(c.s, pos, dir)
      this.p.set(pos.x, 0, pos.y)
      this.q.setFromAxisAngle(this.Y, Math.atan2(dir.x, dir.y))
      this.m.compose(this.p, this.q, this.one)
      this.body.setMatrixAt(i, this.m)
      this.cab.setMatrixAt(i, this.m)
      this.tail.setMatrixAt(i, this.m)
    })
    if (this.stopping) this.tailMat.emissiveIntensity = (t * 1.6) % 1 < 0.5 ? 9 : 1.2
    this.body.instanceMatrix.needsUpdate = this.cab.instanceMatrix.needsUpdate = this.tail.instanceMatrix.needsUpdate = true
  }
}
