// Procedural Beer Sheva: road plan, building blocks (InstancedMesh), roof clutter, trees, parked
// cars, street lamps. Landmarks reserve their footprints through `zones` (see landmarks.js).
import * as THREE from 'three'
import { RoadNetwork, alongRoads } from './roads.js'
import { rng, makeNoise, clamp } from './geo.js'
import { facadeMaterial, M } from './materials.js'

const V2 = THREE.Vector2

// rotated rectangle zone
export class Zone {
  constructor(cx, cz, hw, hd, ang = 0, name = '') { Object.assign(this, { cx, cz, hw, hd, ang, name }) }
  hits(x, z, margin = 0) {
    const dx = x - this.cx, dz = z - this.cz
    const c = Math.cos(this.ang), s = Math.sin(this.ang)
    const u = dx * c + dz * s, v = -dx * s + dz * c
    return Math.abs(u) < this.hw + margin && Math.abs(v) < this.hd + margin
  }
  segHits(a, b, margin = 0) {
    const n = Math.ceil(a.distanceTo(b) / 6)
    for (let i = 0; i <= n; i++) {
      const t = i / n
      if (this.hits(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, margin)) return true
    }
    return false
  }
}

export function planCity(layout, landmarkPlan) {
  const { anchors: A } = layout
  const R = rng(2026)
  const noise = makeNoise(7)
  const density = (x, z) => {
    const dx = (x - 420) / 2950, dz = (z - 60) / 2250
    const r = Math.hypot(dx, dz) + (noise.fbm(x * 0.0011 + 3, z * 0.0011 - 2, 3) - 0.5) * 0.42
    return clamp((1.04 - r) / 0.26, 0, 1)
  }
  const old = { cx: A.fire.x + 20, cz: A.fire.z + 10, ang: 0.21, hu: 370, hv: 300 }
  const oc = Math.cos(old.ang), os = Math.sin(old.ang)
  const toOld = (x, z) => { const dx = x - old.cx, dz = z - old.cz; return [dx * oc + dz * os, -dx * os + dz * oc] }
  const fromOld = (u, v) => new V2(old.cx + u * oc - v * os, old.cz + u * os + v * oc)
  const inOld = (x, z, m = 0) => { const [u, v] = toOld(x, z); return Math.abs(u) < old.hu + m && Math.abs(v) < old.hv + m }
  const wadiZ = (x) => old.cz + old.hv + 150 + Math.sin(x / 520) * 70
  const inWadi = (x, z, m = 0) => Math.abs(z - wadiZ(x)) < 60 + m && x > -2600 && x < 3000
  const parks = [
    { x: 250, z: 240, r: 85 }, { x: -720, z: -120, r: 72 }, { x: 1180, z: 330, r: 95 },
    { x: 2200, z: -640, r: 80 }, { x: -420, z: 660, r: 62 }, { x: 160, z: -820, r: 70 },
  ]
  const zones = [...landmarkPlan.zones]

  const net = new RoadNetwork()
  const RX = A.rager.x + 5
  const art = []
  const addArt = (pts, w, kind, name) => art.push(net.add(pts, w, kind, name))
  addArt([[RX, 1800], [RX, -2050]], 34, 'boulevard', 'rager')
  addArt([[-2250, -330], [3300, -330]], 26, 'avenue')
  addArt([[-2250, 560], [2800, 560]], 26, 'avenue')
  addArt([[-150, 1900], [-150, -2050]], 24, 'avenue')
  addArt([[-1000, 1950], [-1000, -1850]], 22, 'avenue')
  addArt([[-1850, -1180], [3300, -1180]], 22, 'avenue')
  addArt([[1600, 800], [1600, -2050]], 22, 'avenue')
  addArt([[-2700, 2200], [-600, 2160], [900, 2040], [2400, 1540], [3260, 720], [3480, -300], [3480, -2400]], 30, 'highway')

  // local streets: each district between the arterials gets its own rotated grid
  addArt([[1600, 800], [1600, 2150]], 22, 'avenue')
  const REG_X = [-2450, -1000, -150, RX, 1600, 3400]
  const REG_Z = [-2150, -1180, -330, 560, 2350]
  const ANG = [-0.42, -0.3, -0.17, -0.08, 0, 0, 0.1, 0.2, 0.31, 0.4]
  const regions = []
  for (let i = 0; i < REG_X.length - 1; i++) for (let j = 0; j < REG_Z.length - 1; j++) {
    const x0 = REG_X[i], x1 = REG_X[i + 1], z0 = REG_Z[j], z1 = REG_Z[j + 1]
    const ang = R.pick(ANG), step = R.range(150, 200)
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const ua = new V2(Math.cos(ang), Math.sin(ang)), va = new V2(-Math.sin(ang), Math.cos(ang))
    const half = Math.hypot(x1 - x0, z1 - z0) / 2 + step
    const off = R.range(0, step)
    const us = [], vs = []
    for (let u = -half + off; u <= half; u += step) us.push(u + R.range(-14, 14))
    for (let v = -half + R.range(0, step); v <= half; v += step * R.range(0.85, 1.15)) vs.push(v)
    regions.push({ x0, x1, z0, z1, ang, cx, cz, ua, va, us, vs })
  }
  const inRect = (r, x, z, m = 0) => x > r.x0 + m && x < r.x1 - m && z > r.z0 + m && z < r.z1 - m
  // clip the line P(s) = o + s*d to the region rectangle -> [s0, s1] or null
  const clip = (r, o, d) => {
    let s0 = -Infinity, s1 = Infinity
    for (const [p, dp, lo, hi] of [[o.x, d.x, r.x0, r.x1], [o.y, d.y, r.z0, r.z1]]) {
      if (Math.abs(dp) < 1e-9) { if (p < lo || p > hi) return null; continue }
      let a = (lo - p) / dp, b = (hi - p) / dp
      if (a > b) [a, b] = [b, a]
      s0 = Math.max(s0, a); s1 = Math.min(s1, b)
    }
    return s1 - s0 > 20 ? [s0, s1] : null
  }
  const keepSeg = (a, b) => {
    const mx = (a.x + b.x) / 2, mz = (a.y + b.y) / 2
    if (density(mx, mz) < 0.16) return false
    if (inOld(mx, mz, 30) || inOld(a.x, a.y, 10) || inOld(b.x, b.y, 10)) return false
    if (inWadi(mx, mz)) return false
    if (zones.some((zn) => zn.segHits(a, b, 6))) return false
    return R() < 0.88
  }
  const addRuns = (cands) => {
    let run = []
    const flush = () => { if (run.length >= 2) net.add(run.map((p) => [p.x, p.y]), 11, 'street'); run = [] }
    for (const [a, b, ok] of cands) {
      if (ok) { if (!run.length) run.push(a); run.push(b) } else flush()
    }
    flush()
  }
  for (const r of regions) {
    const P = (u, v) => new V2(r.cx + u * r.ua.x + v * r.va.x, r.cz + u * r.ua.y + v * r.va.y)
    for (const [fixed, others, along] of [[r.us, r.vs, 'v'], [r.vs, r.us, 'u']]) {
      for (const f of fixed) {
        const o = along === 'v' ? P(f, 0) : P(0, f)
        const d = along === 'v' ? r.va : r.ua
        const c = clip(r, o, d)
        if (!c) continue
        const stops = [c[0], ...others.filter((x) => x > c[0] + 8 && x < c[1] - 8), c[1]]
        const cands = []
        for (let k = 0; k < stops.length - 1; k++) {
          const a = o.clone().addScaledVector(d, stops[k]), b = o.clone().addScaledVector(d, stops[k + 1])
          cands.push([a, b, keepSeg(a, b)])
        }
        addRuns(cands)
      }
    }
  }

  // old city: denser rotated grid of narrow streets
  const OU = 76, OV = 68
  const oldBlocked = (a, b) => zones.some((zn) => zn.segHits(a, b, 3))
  for (let u = -old.hu; u <= old.hu + 1; u += OU) {
    const c = []
    for (let v = -old.hv - 40; v < old.hv + 40; v += OV) {
      const a = fromOld(u, v), b = fromOld(u, Math.min(v + OV, old.hv + 40))
      c.push([a, b, !oldBlocked(a, b) && R() < 0.9])
    }
    let run = []
    for (const [a, b, ok] of c) { if (ok) { if (!run.length) run.push(a); run.push(b) } else { if (run.length > 1) net.add(run.map((p) => [p.x, p.y]), 8, 'oldstreet'); run = [] } }
    if (run.length > 1) net.add(run.map((p) => [p.x, p.y]), 8, 'oldstreet')
  }
  for (let v = -old.hv; v <= old.hv + 1; v += OV) {
    const c = []
    for (let u = -old.hu - 40; u < old.hu + 40; u += OU) {
      const a = fromOld(u, v), b = fromOld(Math.min(u + OU, old.hu + 40), v)
      c.push([a, b, !oldBlocked(a, b) && R() < 0.9])
    }
    let run = []
    for (const [a, b, ok] of c) { if (ok) { if (!run.length) run.push(a); run.push(b) } else { if (run.length > 1) net.add(run.map((p) => [p.x, p.y]), 8, 'oldstreet'); run = [] } }
    if (run.length > 1) net.add(run.map((p) => [p.x, p.y]), 8, 'oldstreet')
  }

  // explicit landmark roads (driveways, ER access ...)
  for (const r of landmarkPlan.roads) net.add(r.pts, r.width || 9, r.kind || 'access', r.name)

  // driveways to places that are still far from any road
  const nearestOnRoads = (x, z) => {
    let best = null
    for (const r of net.roads) {
      for (let i = 0; i < r.pts.length - 1; i++) {
        const a = r.pts[i], b = r.pts[i + 1]
        const dx = b.x - a.x, dz = b.y - a.y, l2 = dx * dx + dz * dz
        const t = clamp(((x - a.x) * dx + (z - a.y) * dz) / l2, 0, 1)
        const px = a.x + dx * t, pz = a.y + dz * t
        const d = Math.hypot(px - x, pz - z) - r.width / 2
        if (!best || d < best.d) best = { d, x: px, z: pz, road: r }
      }
    }
    return best
  }
  for (const p of landmarkPlan.access) {
    const n = nearestOnRoads(p.x, p.z)
    if (n && n.d > (p.maxGap ?? 28)) net.add([[n.x, n.z], [p.x, p.z]], 8, 'access', p.name)
  }
  net.build()

  return { net, zones, parks, density, old, inOld, fromOld, toOld, inWadi, wadiZ, regions, inRect, RX, rand: R }
}

// --- buildings ---------------------------------------------------------------------------------

const TINTS = {
  shikun: ['#e8dcc2', '#efe6d4', '#dccbad', '#e6d6b8', '#f1ece2', '#d9c9ab', '#e9d9c0', '#e2d2b6'],
  modern: ['#f2efe9', '#ece7de', '#e4ddd1', '#f5f3ee', '#dcd6cc', '#e9e2d4'],
  stone: ['#dcc49c', '#d4b88f', '#e0cca8', '#cfb48a', '#e4d2b2', '#c9ab80'],
  tower: ['#cfd6dc', '#dfe3e6', '#c9ced2', '#e8e6e0', '#d6d0c4'],
  office: ['#e6e1d6', '#d8d2c6', '#efe9dd', '#ddd5c5'],
}
const FLOOR = { shikun: 3.2, modern: 3.25, stone: 3.6, tower: 3.7, office: 3.8 }

export function buildCity(plan, scene) {
  const { net, zones, parks, density, old, inOld, fromOld, inWadi } = plan
  const R = rng(99)
  const blds = []
  const district = (x, z) => {
    if (inOld(x, z)) return 'old'
    if (Math.hypot(x - 120, z - 120) < 640) return 'center'
    if (x > 1560 && z < -300) return 'dalet'
    if (x < plan.RX - 40 && z < -330) return 'gimel'
    if (x > plan.RX && x < 1600 && z < 600) return 'east'
    return 'south'
  }
  // the footprint (not its bounding circle) must stay clear of roads and sidewalks
  const rectClear = (x, z, w, d, yaw, margin) => {
    const rad = Math.hypot(w, d) / 2
    const c0 = net.clearance(x, z)
    if (c0 > rad + margin) return true
    if (c0 < margin) return false
    const cs = Math.cos(yaw), sn = Math.sin(yaw)
    const at = (lx, lz) => net.clearance(x + lx * cs + lz * sn, z - lx * sn + lz * cs) >= margin
    const nx = Math.max(1, Math.ceil(w / 10)), nz = Math.max(1, Math.ceil(d / 10))
    for (let i = 0; i <= nx; i++) { const lx = -w / 2 + (w * i) / nx; if (!at(lx, -d / 2) || !at(lx, d / 2)) return false }
    for (let j = 1; j < nz; j++) { const lz = -d / 2 + (d * j) / nz; if (!at(-w / 2, lz) || !at(w / 2, lz)) return false }
    return true
  }
  const free = (x, z, w, d, yaw, style) => {
    const rad = Math.hypot(w, d) / 2
    if (!rectClear(x, z, w, d, yaw, style === 'stone' ? 1.2 : 4.2)) return false
    for (const zn of zones) if (zn.hits(x, z, rad * 0.75 + 3)) return false
    for (const p of parks) if (Math.hypot(p.x - x, p.z - z) < p.r + rad * 0.7) return false
    if (inWadi(x, z, rad)) return false
    return true
  }
  const add = (x, z, w, d, floors, style, yaw = 0) => {
    if (!free(x, z, w, d, yaw, style)) return false
    const h = floors * FLOOR[style] + 1.2
    blds.push({ x, z, w, d, h, floors, style, yaw, tint: R.pick(TINTS[style]), district: district(x, z) })
    return true
  }

  // fill one block of a district grid; coordinates are local to the district (u along its streets)
  let frame = null
  const addL = (u, v, w, d, floors, style) => {
    const p = frame.toWorld(u, v)
    if (!plan.inRect(frame.region, p.x, p.y, 13)) return false
    return add(p.x, p.y, w, d, floors, style, frame.yaw)
  }
  const fillBlock = (x0, x1, z0, z1) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const wc = frame.toWorld(cx, cz)
    const dens = density(wc.x, wc.y)
    if (dens < 0.12 || inOld(wc.x, wc.y, 20)) return
    const dist = district(wc.x, wc.y)
    const add = addL
    const W = x1 - x0, D = z1 - z0
    if (W < 20 || D < 20) return
    const roll = R()
    if (dens < 0.42) {
      // outskirts: small houses
      for (let x = x0 + 8; x < x1 - 8; x += R.range(19, 26)) for (let z = z0 + 8; z < z1 - 8; z += R.range(19, 26)) {
        if (R() < 0.62 * (0.4 + dens)) add(x + R.range(-2, 2), z + R.range(-2, 2), R.range(10, 15), R.range(10, 14), R.int(1, 2), R() < 0.7 ? 'shikun' : 'modern')
      }
      return
    }
    if (dist === 'center') {
      if (roll < 0.42) {
        const tx = cx + R.range(-W * 0.18, W * 0.18), tz = cz + R.range(-D * 0.18, D * 0.18)
        const s = R.range(22, 30)
        add(tx, tz, s, s * R.range(0.8, 1.1), R.int(13, 26), 'tower')
        if (R() < 0.7) add(tx + R.pick([-1, 1]) * (s + 14), tz, R.range(34, 46), R.range(26, 34), R.int(2, 3), 'office')
        for (let k = 0; k < 3; k++) add(R.range(x0 + 14, x1 - 14), R.range(z0 + 14, z1 - 14), R.range(16, 22), R.range(16, 22), R.int(6, 10), 'modern')
        return
      }
      for (let x = x0 + 12; x < x1 - 10; x += R.range(28, 36)) for (let z = z0 + 12; z < z1 - 10; z += R.range(28, 36)) {
        const st = R() < 0.3 ? 'office' : 'modern'
        add(x + R.range(-3, 3), z + R.range(-3, 3), R.range(17, 25), R.range(16, 24), st === 'office' ? R.int(3, 6) : R.int(6, 11), st)
      }
      return
    }
    if (dist === 'east' && roll < 0.45) {
      for (let x = x0 + 14; x < x1 - 12; x += R.range(40, 54)) for (let z = z0 + 14; z < z1 - 12; z += R.range(34, 44)) {
        add(x, z, R.range(26, 40), R.range(20, 30), R.int(2, 4), 'office')
      }
      return
    }
    if ((dist === 'gimel' || dist === 'dalet' || dist === 'south') && roll < 0.72) {
      // long "shikun" slabs in parallel rows
      const alongX = W >= D ? R() < 0.72 : R() < 0.28
      const U0 = alongX ? x0 : z0, U1 = alongX ? x1 : z1, V0 = alongX ? z0 : x0, V1 = alongX ? z1 : x1
      const depth = R.range(11, 13.5)
      const floors = R() < 0.14 ? R.int(7, 9) : R() < 0.2 ? 3 : 4
      const rowGap = R.range(17, 25)
      for (let v = V0 + 6 + depth / 2; v < V1 - 6 - depth / 2; v += depth + rowGap) {
        let u = U0 + 6
        while (u < U1 - 20) {
          const len = Math.min(R.range(30, 58), U1 - 6 - u)
          if (len < 18) break
          const c = u + len / 2
          if (alongX) add(c, v, len, depth, floors, 'shikun')
          else add(v, c, depth, len, floors, 'shikun')
          u += len + R.range(9, 16)
        }
      }
      return
    }
    // mid-rise grid
    for (let x = x0 + 12; x < x1 - 10; x += R.range(27, 34)) for (let z = z0 + 12; z < z1 - 10; z += R.range(27, 34)) {
      if (R() < 0.88) add(x + R.range(-2, 2), z + R.range(-2, 2), R.range(15, 22), R.range(15, 22), R.int(5, 8), R() < 0.55 ? 'modern' : 'shikun')
    }
  }
  for (const r of plan.regions) {
    frame = { toWorld: (u, v) => new V2(r.cx + u * r.ua.x + v * r.va.x, r.cz + u * r.ua.y + v * r.va.y), yaw: -r.ang, region: r }
    const us = [...r.us].sort((a, b) => a - b), vs = [...r.vs].sort((a, b) => a - b)
    for (let i = 0; i < us.length - 1; i++) for (let j = 0; j < vs.length - 1; j++) fillBlock(us[i] + 9, us[i + 1] - 9, vs[j] + 9, vs[j + 1] - 9)
  }
  // old city: perimeter blocks of 2-3 storey sandstone houses
  const OU = 76, OV = 68
  for (let u = -old.hu; u < old.hu; u += OU) for (let v = -old.hv; v < old.hv; v += OV) {
    const cu = u + OU / 2, cv = v + OV / 2
    const iu = OU / 2 - 6.5, iv = OV / 2 - 6.5
    const put = (pu, pv, w, d) => {
      const p = fromOld(cu + pu, cv + pv)
      const floors = R() < 0.2 ? 1 : R() < 0.75 ? 2 : 3
      add(p.x, p.y, w, d, floors, 'stone', -old.ang)
    }
    for (let s = -iu; s < iu - 6; s += R.range(10, 15)) { const w = Math.min(R.range(9, 14), iu - s); put(s + w / 2, -iv + 6, w - 0.6, 12); put(s + w / 2, iv - 6, w - 0.6, 12) }
    for (let s = -iv + 12; s < iv - 12; s += R.range(10, 14)) { const d = Math.min(R.range(9, 13), iv - 12 - s); if (d > 5) { put(-iu + 6, s + d / 2, 12, d - 0.6); put(iu - 6, s + d / 2, 12, d - 0.6) } }
  }

  // --- instanced building layers
  const group = new THREE.Group()
  group.name = 'city'
  const unit = new THREE.BoxGeometry(1, 1, 1)
  unit.translate(0, 0.5, 0)
  const layers = {}
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color()
  const yAxis = new THREE.Vector3(0, 1, 0)
  for (const style of Object.keys(TINTS)) {
    const list = blds.filter((b) => b.style === style)
    if (!list.length) continue
    const geo = unit.clone()
    const power = new Float32Array(list.length).fill(1)
    const uvo = new Float32Array(list.length * 2)
    const mesh = new THREE.InstancedMesh(geo, facadeMaterial(style), list.length)
    list.forEach((b, i) => {
      b.layer = style
      b.index = i
      q.setFromAxisAngle(yAxis, b.yaw)
      mesh.setMatrixAt(i, mtx.compose(pos.set(b.x, 0, b.z), q, sc.set(b.w, b.h, b.d)))
      mesh.setColorAt(i, col.set(b.tint))
      uvo[i * 2] = Math.floor(R() * 8) / 8
      uvo[i * 2 + 1] = Math.floor(R() * 8) / 8
      power[i] = R() < 0.06 ? 0 : 1
    })
    geo.setAttribute('aPower', new THREE.InstancedBufferAttribute(power, 1))
    geo.setAttribute('aUvOff', new THREE.InstancedBufferAttribute(uvo, 2))
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    group.add(mesh)
    layers[style] = { mesh, list, base: mesh.instanceMatrix.array.slice(), power: geo.attributes.aPower }
  }

  // --- roof clutter: solar water heaters (panels face south = +z), AC units, stair housings
  const tanks = [], panels = [], acs = [], huts = []
  for (const b of blds) {
    if (b.style === 'tower') {
      huts.push({ b, x: 0, z: 0, w: b.w * 0.45, d: b.d * 0.4, h: 4.5 })
      continue
    }
    const area = b.w * b.d
    const n = clamp(Math.round(area / 150), 1, 12)
    const cs = Math.cos(b.yaw), sn = Math.sin(b.yaw)
    const local = (lx, lz) => ({ x: b.x + lx * cs + lz * sn, z: b.z - lx * sn + lz * cs })
    for (let k = 0; k < n; k++) {
      const lx = -b.w / 2 + 2 + ((k + 0.5) / n) * (b.w - 4)
      const p = local(lx, b.d / 2 - 2.4)
      const pp = local(lx, b.d / 2 - 1.15)
      tanks.push({ b, x: p.x, z: p.z, y: b.h + 0.55 })
      panels.push({ b, x: pp.x, z: pp.z, y: b.h + 0.45 })
    }
    const na = R.int(1, Math.min(6, 1 + Math.floor(area / 200)))
    for (let k = 0; k < na; k++) {
      const p = local(R.range(-b.w / 2 + 1.5, b.w / 2 - 1.5), R.range(-b.d / 2 + 1.5, b.d / 2 - 4))
      acs.push({ b, x: p.x, z: p.z, y: b.h + 0.3, yaw: b.yaw })
    }
    if (b.w > 13 && b.floors >= 3) huts.push({ b, x: R.range(-b.w / 4, b.w / 4), z: R.range(-b.d / 5, b.d / 5), w: 3.6, d: 3.4, h: 2.6 })
  }
  const clutter = []
  const mkInst = (geo, mat, items, place, { cast = false, colorFn } = {}) => {
    const mesh = new THREE.InstancedMesh(geo, mat, items.length)
    items.forEach((it, i) => {
      place(it, mtx)
      mesh.setMatrixAt(i, mtx)
      if (colorFn) mesh.setColorAt(i, colorFn(it))
    })
    mesh.castShadow = cast
    mesh.receiveShadow = true
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    group.add(mesh)
    clutter.push({ mesh, items, base: mesh.instanceMatrix.array.slice() })
    return mesh
  }
  const tankGeo = new THREE.CylinderGeometry(0.34, 0.34, 1.7, 10)
  tankGeo.rotateZ(Math.PI / 2)
  mkInst(tankGeo, M.heaterTank, tanks, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(yAxis, t.b.yaw), sc.set(1, 1, 1)))
  const panelGeo = new THREE.BoxGeometry(1.9, 0.06, 1.15)
  panelGeo.rotateX(0.6)
  mkInst(panelGeo, M.solar, panels, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(yAxis, t.b.yaw), sc.set(1, 1, 1)))
  const acGeo = new THREE.BoxGeometry(0.95, 0.6, 0.7)
  mkInst(acGeo, M.acUnit, acs, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(yAxis, t.yaw), sc.set(1, 1, 1)))
  const hutGeo = unit.clone()
  mkInst(hutGeo, M.concrete, huts, (t, m) => {
    const b = t.b, cs = Math.cos(b.yaw), sn = Math.sin(b.yaw)
    return m.compose(pos.set(b.x + t.x * cs + t.z * sn, b.h - 0.2, b.z - t.x * sn + t.z * cs), q.setFromAxisAngle(yAxis, b.yaw), sc.set(t.w, t.h, t.d))
  }, { cast: true, colorFn: (t) => col.set(t.b.tint) })
  for (const c of clutter) for (const it of c.items) it.h = it.b.h

  // --- trees
  const palms = [], trees = [], bushes = []
  // spatial grid of buildings for quicker tree checks
  const bgrid = new Map()
  for (const b of blds) { const k = Math.floor(b.x / 60) + ',' + Math.floor(b.z / 60); if (!bgrid.has(k)) bgrid.set(k, []); bgrid.get(k).push(b) }
  const nearBld = (x, z, r) => {
    const cx = Math.floor(x / 60), cz = Math.floor(z / 60)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = bgrid.get(cx + i + ',' + (cz + j))
      if (l) for (const b of l) { const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z; if (Math.abs(dx * c - dz * s) < b.w / 2 + r && Math.abs(dx * s + dz * c) < b.d / 2 + r) return true }
    }
    return false
  }
  const okTree = (x, z, r = 2, roadGap = 1.5) => net.clearance(x, z) > roadGap && !zones.some((zn) => zn.hits(x, z, 0.5)) && !nearBld(x, z, r)
  for (const p of alongRoads(net, { kinds: ['boulevard'], spacing: 15, offset: 0, both: false, skipJunction: 18 })) palms.push({ x: p.x, z: p.z, s: R.range(0.9, 1.15) })
  for (const p of alongRoads(net, { kinds: ['avenue'], spacing: 26, offset: (e) => e.width / 2 + 2.2, skipJunction: 20, rand: R, prob: 0.8 })) {
    if (!nearBld(p.x, p.z, 1.5)) (R() < 0.55 ? palms : trees).push({ x: p.x, z: p.z, s: R.range(0.8, 1.1) })
  }
  for (const p of alongRoads(net, { kinds: ['street'], spacing: 30, offset: (e) => e.width / 2 + 2, skipJunction: 16, rand: R, prob: 0.45 })) {
    if (!nearBld(p.x, p.z, 1.5)) trees.push({ x: p.x, z: p.z, s: R.range(0.65, 1) })
  }
  for (const pk of parks) {
    for (let k = 0; k < pk.r * 0.7; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * pk.r * 0.92
      const x = pk.x + Math.cos(a) * d, z = pk.z + Math.sin(a) * d
      if (okTree(x, z, 1)) (R() < 0.3 ? palms : trees).push({ x, z, s: R.range(0.8, 1.25) })
    }
  }
  // courtyards
  for (let k = 0; k < 2600; k++) {
    const x = R.range(-2300, 3200), z = R.range(-2000, 2100)
    const d = density(x, z)
    if (d < 0.3 || R() > d) continue
    if (okTree(x, z, 2.5, 6)) trees.push({ x, z, s: R.range(0.6, 1.05) })
  }
  // tamarisks along the wadi, desert shrubs outside the city
  for (let x = -2400; x < 2900; x += 22) {
    const z = plan.wadiZ(x) + R.range(-55, 55)
    if (net.clearance(x, z) > 3) trees.push({ x, z, s: R.range(0.55, 0.95) })
  }
  for (let k = 0; k < 900; k++) {
    const x = R.range(-5200, 5600), z = R.range(-4800, 4800)
    if (density(x, z) > 0.05) continue
    if (net.clearance(x, z) > 4) bushes.push({ x, z, s: R.range(0.6, 1.6) })
  }
  for (const t of plan.extraPalms || []) palms.push(t)
  const trunkGeo = new THREE.CylinderGeometry(0.2, 0.34, 1, 7, 4)
  trunkGeo.translate(0, 0.5, 0)
  mkInst(trunkGeo, M.trunk, palms, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.identity(), sc.set(t.s, 9 * t.s, t.s)), { cast: true })
  const crownGeo = palmCrownGeometry()
  mkInst(crownGeo, M.palm, palms, (t, m) => m.compose(pos.set(t.x, 9 * t.s, t.z), q.setFromAxisAngle(yAxis, (t.x * 13.1 + t.z * 7.7) % 6.28), sc.set(t.s, t.s, t.s)), { cast: true, colorFn: (t) => col.setHSL(0.24 + ((t.x * 0.37) % 0.04), 0.38, 0.27 + ((t.z * 0.11) % 0.06)) })
  const tTrunk = new THREE.CylinderGeometry(0.22, 0.34, 1, 6)
  tTrunk.translate(0, 0.5, 0)
  mkInst(tTrunk, M.trunk, trees, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.identity(), sc.set(t.s, 2.8 * t.s, t.s)), { cast: false })
  const canopy = lumpyCanopy()
  mkInst(canopy, M.tree, trees, (t, m) => m.compose(pos.set(t.x, 2.6 * t.s + 2.2 * t.s, t.z), q.setFromAxisAngle(yAxis, t.x % 6.28), sc.set(3.6 * t.s, 2.9 * t.s, 3.6 * t.s)), { cast: true, colorFn: (t) => col.setHSL(0.22 + ((t.x * 0.13) % 0.05), 0.33, 0.22 + ((t.z * 0.07) % 0.07)) })
  const bushGeo = lumpyCanopy(2)
  mkInst(bushGeo, M.bush, bushes, (t, m) => m.compose(pos.set(t.x, 0.5 * t.s, t.z), q.identity(), sc.set(1.6 * t.s, 0.9 * t.s, 1.6 * t.s)))

  // --- parked cars along local streets
  const cars = alongRoads(net, { kinds: ['street'], spacing: 6.2, offset: (e) => e.width / 2 - 1.15, skipJunction: 13, rand: R, prob: 0.34, jitter: 0.8 })
  for (const c of plan.extraCars || []) cars.push(c)
  const CAR_COLORS = ['#f4f4f2', '#f4f4f2', '#d9dcdf', '#b9bec4', '#8d939a', '#2b2e33', '#3b4f73', '#8e2b2b', '#e9e4d8', '#5b6670']
  const bodyGeo = new THREE.BoxGeometry(1.8, 0.8, 4.4)
  bodyGeo.translate(0, 0.72, 0)
  const cabGeo = new THREE.BoxGeometry(1.58, 0.62, 2.2)
  cabGeo.translate(0, 1.42, -0.2)
  const carMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.45 })
  mkInst(bodyGeo, carMat, cars, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(yAxis, t.heading), sc.set(1, 1, 1)), { colorFn: (t) => col.set(CAR_COLORS[Math.floor(Math.abs(Math.sin(t.x * 3.1 + t.z)) * CAR_COLORS.length) % CAR_COLORS.length]) })
  mkInst(cabGeo, M.glass, cars, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(yAxis, t.heading), sc.set(1, 1, 1)))

  // --- street lamps
  const lamps = alongRoads(net, { kinds: ['avenue', 'boulevard'], spacing: 44, offset: (e) => (e.kind === 'boulevard' ? 0 : e.width / 2 + 1), both: true, skipJunction: 22 })
  const lampGeo = lampGeometry()
  mkInst(lampGeo, M.pole, lamps, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(yAxis, t.heading + Math.PI / 2), sc.set(1, 1, 1)))

  scene.add(group)

  // --- quake sway: shear every building (and what stands on its roof) about its base
  const swayParams = blds.map((b) => ({
    f: clamp(9 / Math.max(2, b.floors), 0.55, 3.2) * (0.9 + R() * 0.2),
    p1: R() * Math.PI * 2, p2: R() * Math.PI * 2, a: (0.7 + R() * 0.5) * (b.floors > 10 ? 0.65 : 1),
  }))
  blds.forEach((b, i) => { b.sway = swayParams[i]; b.kx = 0; b.kz = 0; b.ty = 0 })
  let swaying = false
  function sway(ampAt, t) {
    // ampAt(x, z) -> 0..1 envelope at that place
    let any = false
    for (const L of Object.values(layers)) {
      const e = L.mesh.instanceMatrix.array, base = L.base
      for (const b of L.list) {
        const A = ampAt(b.x, b.z)
        const i = b.index * 16
        if (A < 0.002) {
          if (b.kx !== 0 || b.kz !== 0 || b.ty !== 0) { e[i + 4] = base[i + 4]; e[i + 6] = base[i + 6]; e[i + 13] = base[i + 13]; b.kx = b.kz = b.ty = 0 }
          continue
        }
        any = true
        const s = b.sway, w = 2 * Math.PI * s.f
        b.kx = 0.028 * A * s.a * (Math.sin(w * t + s.p1) + 0.45 * Math.sin(2.7 * w * t + s.p2))
        b.kz = 0.028 * A * s.a * (Math.cos(w * 0.93 * t + s.p2) + 0.4 * Math.sin(2.2 * w * t + s.p1))
        b.ty = 0.22 * A * Math.sin(17 * t + s.p1)
        const h = base[i + 5]
        e[i + 4] = base[i + 4] + b.kx * h
        e[i + 6] = base[i + 6] + b.kz * h
        e[i + 13] = base[i + 13] + b.ty
      }
      L.mesh.instanceMatrix.needsUpdate = true
    }
    for (const c of clutter) {
      const e = c.mesh.instanceMatrix.array, base = c.base
      let dirty = false
      c.items.forEach((it, k) => {
        const b = it.b
        if (!b) return
        const i = k * 16
        if (b.kx === 0 && b.kz === 0 && b.ty === 0) {
          if (e[i + 12] !== base[i + 12] || e[i + 13] !== base[i + 13] || e[i + 14] !== base[i + 14]) { e[i + 12] = base[i + 12]; e[i + 13] = base[i + 13]; e[i + 14] = base[i + 14]; dirty = true }
          return
        }
        e[i + 12] = base[i + 12] + b.kx * it.h
        e[i + 13] = base[i + 13] + b.ty
        e[i + 14] = base[i + 14] + b.kz * it.h
        dirty = true
      })
      if (dirty) c.mesh.instanceMatrix.needsUpdate = true
    }
    swaying = any
    return any
  }

  // windows lose power per building (blackout in a district)
  function setPower(pred, value) {
    for (const L of Object.values(layers)) {
      let dirty = false
      for (const b of L.list) if (pred(b)) { L.power.array[b.index] = typeof value === 'function' ? value(b) : value; dirty = true }
      if (dirty) L.power.needsUpdate = true
    }
  }
  const basePower = Object.fromEntries(Object.entries(layers).map(([k, L]) => [k, L.power.array.slice()]))
  function restorePower() {
    for (const [k, L] of Object.entries(layers)) { L.power.array.set(basePower[k]); L.power.needsUpdate = true }
  }

  return { group, buildings: blds, layers, sway, setPower, restorePower, get swaying() { return swaying }, counts: { buildings: blds.length, palms: palms.length, trees: trees.length, cars: cars.length } }
}

function palmCrownGeometry() {
  const pos = [], idx = []
  const N = 11, SEG = 6
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2 + (k % 2) * 0.2
    const len = 4.2 + (k % 3) * 0.5
    const lift = 0.9 - (k % 2) * 0.5
    const base = pos.length / 3
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG
      const r = t * len
      const y = lift * Math.sin(t * Math.PI * 0.8) * 1.4 - t * t * 2.4
      const w = 0.62 * Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.08))
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r
      const px = -Math.sin(a) * w, pz = Math.cos(a) * w
      pos.push(cx - px, y - 0.12 * w, cz - pz, cx + px, y - 0.12 * w, cz + pz)
      if (s < SEG) { const b = base + s * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3) }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  // double-sided look without DoubleSide: duplicate with flipped winding
  const flipped = g.index.array.slice()
  for (let i = 0; i < flipped.length; i += 3) { const t = flipped[i + 1]; flipped[i + 1] = flipped[i + 2]; flipped[i + 2] = t }
  const all = new THREE.BufferGeometry()
  const p = g.attributes.position.array
  const n = g.attributes.normal.array
  const P = new Float32Array(p.length * 2), Nn = new Float32Array(n.length * 2)
  P.set(p); P.set(p, p.length)
  Nn.set(n); for (let i = 0; i < n.length; i++) Nn[n.length + i] = -n[i]
  all.setAttribute('position', new THREE.BufferAttribute(P, 3))
  all.setAttribute('normal', new THREE.BufferAttribute(Nn, 3))
  const I = [...g.index.array, ...Array.from(flipped, (v) => v + p.length / 3)]
  all.setIndex(I)
  return all
}

function lumpyCanopy(detail = 1) {
  const g = new THREE.IcosahedronGeometry(1, detail)
  const p = g.attributes.position
  const r = rng(4)
  const seen = new Map()
  for (let i = 0; i < p.count; i++) {
    const k = p.getX(i).toFixed(3) + p.getY(i).toFixed(3) + p.getZ(i).toFixed(3)
    if (!seen.has(k)) seen.set(k, 0.82 + r() * 0.32)
    const f = seen.get(k)
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * (p.getY(i) < 0 ? 0.6 : 1), p.getZ(i) * f)
  }
  g.computeVertexNormals()
  return g
}

function lampGeometry() {
  const parts = []
  const pole = new THREE.CylinderGeometry(0.08, 0.13, 9, 6)
  pole.translate(0, 4.5, 0)
  parts.push(pole)
  const arm = new THREE.BoxGeometry(2.4, 0.1, 0.1)
  arm.translate(1.1, 8.9, 0)
  parts.push(arm)
  const head = new THREE.BoxGeometry(0.75, 0.16, 0.36)
  head.translate(2.2, 8.82, 0)
  parts.push(head)
  return mergeSimple(parts)
}

export function mergeSimple(parts) {
  const pos = [], nor = [], idx = []
  let off = 0
  for (const g of parts) {
    const p = g.attributes.position.array, n = g.attributes.normal.array
    for (let i = 0; i < p.length; i++) { pos.push(p[i]); nor.push(n[i]) }
    if (g.index) for (const i of g.index.array) idx.push(i + off)
    else for (let i = 0; i < p.length / 3; i++) idx.push(i + off)
    off += p.length / 3
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}
