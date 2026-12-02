// Real Beer Sheva buildings (OpenStreetMap footprints and heights), extruded and merged into one mesh
// per facade style, with solar water heaters and AC units on the roofs, trees, parked cars and lamps.
// Buildings that a scene animates are left out here and built as their own meshes (landmarks.js).
import * as THREE from 'three'
import { cityMaterial, swayDepthMaterial, M } from './materials.js'
import { pointInPoly, distToPoly, principalAxis } from './osm.js'
import { CLASSES, makeRoadIndex, alongPolylines } from './roads.js'
import { rng, clamp } from './geo.js'

const TINTS = {
  shikun: ['#e8dcc2', '#efe6d4', '#dccbad', '#e6d6b8', '#f1ece2', '#d9c9ab', '#e9d9c0', '#e2d2b6'],
  modern: ['#f2efe9', '#ece7de', '#e4ddd1', '#f5f3ee', '#dcd6cc', '#e9e2d4'],
  stone: ['#dcc49c', '#d4b88f', '#e0cca8', '#cfb48a', '#e4d2b2', '#c9ab80'],
  tower: ['#cfd6dc', '#dfe3e6', '#c9ced2', '#e8e6e0', '#d6d0c4'],
  office: ['#e6e1d6', '#d8d2c6', '#efe9dd', '#ddd5c5'],
}
const INSTITUTION = new Set(['university', 'college', 'school', 'hospital', 'government', 'public', 'office', 'commercial', 'retail',
  'kindergarten', 'train_station', 'industrial', 'warehouse', 'civic', 'synagogue', 'mosque', 'church', 'dormitory', 'hotel'])
const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'garage', 'shed', 'roof', 'hut'])

const TILE = 1100
export const tileOf = (x, z) => Math.floor(x / TILE) + ',' + Math.floor(z / TILE)

export const idHash = (id, k = 1) => { const s = Math.sin(id * 0.000001 * 12.9898 * k + id * 78.233) * 43758.5453; return s - Math.floor(s) }

export function styleOf(b, oldCity) {
  if (oldCity && Math.hypot(b.cx - oldCity.x, b.cz - oldCity.z) < oldCity.r && b.h < 24) return 'stone'
  if (b.h >= 42) return 'tower'
  if (INSTITUTION.has(b.tag)) return b.h > 24 ? 'modern' : 'office'
  if (HOUSE.has(b.tag)) return 'shikun'
  return idHash(b.id) < 0.56 ? 'shikun' : 'modern'
}

export const tintOf = (b, style) => { const l = TINTS[style]; return l[Math.floor(idHash(b.id, 3) * l.length) % l.length] }

// Accumulates extruded polygons with every attribute the facade shader needs.
export class Extruder {
  constructor() {
    this.pos = []; this.nor = []; this.uv = []; this.col = []; this.pow = []; this.hgt = []; this.uvo = []; this.sway = []; this.idx = []
    this.n = 0
  }

  _v(x, y, z, nx, ny, nz, u, v, a) {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz); this.uv.push(u, v)
    this.col.push(a.color.r, a.color.g, a.color.b); this.pow.push(a.power ?? 1); this.hgt.push(a.height)
    this.uvo.push(a.uvo[0], a.uvo[1]); this.sway.push(a.sway[0], a.sway[1], a.sway[2], a.sway[3])
    return this.n++
  }

  // pts: ring with positive area (osm.js); walls from y0 to y1, a roof at y1, optionally a bottom
  add(pts, y0, y1, a) {
    const start = this.n
    let s = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length]
      const dx = q.x - p.x, dz = q.y - p.y, len = Math.hypot(dx, dz)
      if (len < 0.05) continue
      const nx = dz / len, nz = -dx / len
      const v = this.n
      this._v(p.x, y0, p.y, nx, 0, nz, s, y0, a)
      this._v(q.x, y0, q.y, nx, 0, nz, s + len, y0, a)
      this._v(q.x, y1, q.y, nx, 0, nz, s + len, y1, a)
      this._v(p.x, y1, p.y, nx, 0, nz, s, y1, a)
      this.idx.push(v, v + 2, v + 1, v, v + 3, v + 2)
      s += len
    }
    if (a.roof !== false) this._cap(pts, y1, 1, a)
    if (a.bottom) this._cap(pts, y0, -1, a)
    return { start, end: this.n }
  }

  _cap(pts, y, up, a) {
    let tris
    try { tris = THREE.ShapeUtils.triangulateShape(pts, []) } catch { return }
    const base = this.n
    for (const p of pts) this._v(p.x, y, p.y, 0, up, 0, p.x, -1, a)
    for (const [i0, i1, i2] of tris) {
      const A = pts[i0], B = pts[i1], C = pts[i2]
      const cross = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x)
      if ((up > 0 && cross > 0) || (up < 0 && cross < 0)) this.idx.push(base + i0, base + i2, base + i1)
      else this.idx.push(base + i0, base + i1, base + i2)
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('aPower', new THREE.Float32BufferAttribute(this.pow, 1))
    g.setAttribute('aHeight', new THREE.Float32BufferAttribute(this.hgt, 1))
    g.setAttribute('aUvOff', new THREE.Float32BufferAttribute(this.uvo, 2))
    g.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 4))
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    return g
  }
}

// per-building shader attributes
export function attrsOf(b, style, extra = {}) {
  return {
    color: new THREE.Color(tintOf(b, style)),
    power: idHash(b.id, 5) < 0.07 ? 0 : 1,
    height: b.h,
    uvo: [Math.floor(idHash(b.id, 7) * 8) / 8, Math.floor(idHash(b.id, 11) * 8) / 8],
    sway: [b.cx, b.cz, idHash(b.id, 13), b.h],
    ...extra,
  }
}

export function buildCity(map, scene, { special = new Set(), oldCity, blackout } = {}) {
  const group = new THREE.Group()
  group.name = 'city'
  scene.add(group)
  const R = rng(99)
  // merged per facade style and per map tile, so the camera can skip tiles it does not see
  const ex = {}, list = []
  for (const b of map.buildings) {
    b.style = styleOf(b, oldCity)
    if (special.has(b.id)) { b.special = true; continue }
    const key = b.style + ':' + tileOf(b.cx, b.cz)
    const e = (ex[key] ||= new Extruder())
    const a = attrsOf(b, b.style)
    b.basePower = a.power
    b.range = e.add(b.pts, 0, b.h, a)
    b.layer = key
    list.push(b)
  }
  const layers = {}
  const mats = {}
  for (const [key, e] of Object.entries(ex)) {
    const style = key.split(':')[0]
    const mesh = new THREE.Mesh(e.geometry(), (mats[style] ||= cityMaterial(style)))
    mesh.castShadow = mesh.receiveShadow = true
    mesh.customDepthMaterial = swayDepthMaterial()
    mesh.name = 'buildings-' + key
    group.add(mesh)
    layers[key] = { mesh, power: mesh.geometry.attributes.aPower }
  }

  // --- roof clutter: solar water heaters (panels face south = +z), AC units, stair housings
  const tanks = [], panels = [], acs = [], huts = []
  for (const b of list) {
    const tall = b.h >= 42
    const step = Math.max(2.4, Math.sqrt(b.area) / 7)
    const spots = []
    for (let x = b.x0 + 1.5; x < b.x1 - 1.5; x += step) {
      for (let z = b.z0 + 1.5; z < b.z1 - 1.5; z += step) {
        if (pointInPoly(x, z, b.pts) && distToPoly(x, z, b.pts) > 1.3) spots.push({ x, z })
      }
    }
    if (!spots.length) continue
    const axis = principalAxis(b.pts)
    const yaw = -Math.atan2(axis.y, axis.x)
    if (tall) {
      const s = Math.min(b.x1 - b.x0, b.z1 - b.z0) * 0.38
      huts.push({ b, x: b.cx, z: b.cz, y: b.h - 0.2, w: s, h: 4.5, d: s * 0.8, yaw })
      continue
    }
    const residential = !INSTITUTION.has(b.tag)
    if (residential && b.h > 5) {
      const n = clamp(Math.round(b.area / 140), 1, 12)
      const south = spots.slice().sort((p, q) => q.z - p.z)
      const used = []
      for (const p of south) {
        if (used.length >= n) break
        if (used.some((u) => Math.abs(u.x - p.x) < 2.2 && Math.abs(u.z - p.z) < 2.6)) continue
        if (!pointInPoly(p.x, p.z + 1.6, b.pts)) continue
        used.push(p)
        tanks.push({ b, x: p.x, z: p.z - 0.4, y: b.h + 0.55 })
        panels.push({ b, x: p.x, z: p.z + 0.85, y: b.h + 0.45 })
      }
    }
    const na = Math.min(spots.length, R.int(residential ? 1 : 3, residential ? 4 : 9))
    for (let k = 0; k < na; k++) { const p = spots[Math.floor(R() * spots.length)]; acs.push({ b, x: p.x, z: p.z, y: b.h + 0.3, yaw }) }
    if (b.area > 140 && b.h > 8 && R() < 0.75) { const p = spots[Math.floor(R() * spots.length)]; huts.push({ b, x: p.x, z: p.z, y: b.h - 0.2, w: 3.6, h: 2.6, d: 3.4, yaw }) }
  }
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color()
  const Y = new THREE.Vector3(0, 1, 0)
  // instanced meshes split by map tile (frustum culling works per tile)
  const inst = (geo, mat, items, place, { cast = false, colorFn, sway = false } = {}) => {
    if (!items.length) return null
    const byTile = new Map()
    for (const it of items) { const k = tileOf(it.x, it.z); if (!byTile.has(k)) byTile.set(k, []); byTile.get(k).push(it) }
    for (const tileItems of byTile.values()) {
      const g = byTile.size > 1 ? geo.clone() : geo
      const mesh = new THREE.InstancedMesh(g, mat, tileItems.length)
      const sw = sway ? new Float32Array(tileItems.length * 4) : null
      tileItems.forEach((it, i) => {
        mesh.setMatrixAt(i, place(it, mtx))
        if (colorFn) mesh.setColorAt(i, colorFn(it))
        if (sw) sw.set([it.b.cx, it.b.cz, idHash(it.b.id, 13), it.b.h], i * 4)
      })
      if (sw) g.setAttribute('aSway', new THREE.InstancedBufferAttribute(sw, 4))
      mesh.castShadow = cast
      mesh.receiveShadow = true
      if (cast && sway) mesh.customDepthMaterial = swayDepthMaterial()
      mesh.computeBoundingSphere()
      group.add(mesh)
    }
    return true
  }
  const tankGeo = new THREE.CylinderGeometry(0.34, 0.34, 1.7, 6, 1, true).rotateZ(Math.PI / 2)
  inst(tankGeo, M.heaterTank, tanks, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.identity(), sc.set(1, 1, 1)), { sway: true })
  const panelGeo = new THREE.BoxGeometry(1.9, 0.06, 1.15).rotateX(0.6)
  inst(panelGeo, M.solar, panels, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.identity(), sc.set(1, 1, 1)), { sway: true })
  inst(new THREE.BoxGeometry(0.95, 0.6, 0.7), M.acUnit, acs, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(Y, t.yaw), sc.set(1, 1, 1)), { sway: true })
  inst(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), M.hut, huts, (t, m) => m.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(Y, t.yaw), sc.set(t.w, t.h, t.d)),
    { cast: true, sway: true, colorFn: (t) => col.set(tintOf(t.b, t.b.style)) })

  // --- trees, parked cars, lamps
  const roadIdx = makeRoadIndex(map.roads)
  const free = (x, z, roadGap = 1.5, bGap = 1.5, except) => roadIdx.clearance(x, z, except) > roadGap && !map.insideBuilding(x, z, bGap)
  const palms = [], trees = [], bushes = []
  for (const p of alongPolylines(map.roads, { classes: [3], spacing: 19, offset: (r) => CLASSES[r.cls].width / 2 + 3, rand: R, prob: 0.85 })) {
    if (free(p.x, p.z, 1.2, 2, p.road)) palms.push({ x: p.x, z: p.z, s: R.range(0.9, 1.15) })
  }
  for (const p of alongPolylines(map.roads, { classes: [2], spacing: 24, offset: (r) => CLASSES[r.cls].width / 2 + 2.8, rand: R, prob: 0.7 })) {
    if (free(p.x, p.z, 1.2, 2, p.road)) (R() < 0.4 ? palms : trees).push({ x: p.x, z: p.z, s: R.range(0.75, 1.05) })
  }
  for (const g of map.green) {
    if (!['park', 'garden', 'grass', 'recreation_ground'].includes(g.kind)) continue
    const n = Math.min(160, Math.round(g.area / 420))
    for (let k = 0; k < n * 2 && k < 400; k++) {
      const x = R.range(g.x0, g.x1), z = R.range(g.z0, g.z1)
      if (!pointInPoly(x, z, g.pts) || !free(x, z, 1.5, 2)) continue
      ;(R() < 0.25 ? palms : trees).push({ x, z, s: R.range(0.8, 1.25) })
    }
  }
  const E = map.extent
  for (let k = 0; k < 14000; k++) {
    const x = R.range(E.x0, E.x1), z = R.range(E.z0, E.z1)
    const near = map.grid.query(x, z, 30)
    if (near.size < 2 || R() > 0.45) continue
    if (free(x, z, 3, 3.5)) trees.push({ x, z, s: R.range(0.6, 1.05) })
  }
  for (let k = 0; k < 900; k++) {
    const x = R.range(-6500, 7000), z = R.range(-6500, 6500)
    if (x > E.x0 - 100 && x < E.x1 + 100 && z > E.z0 - 100 && z < E.z1 + 100) continue
    bushes.push({ x, z, s: R.range(0.6, 1.6) })
  }
  const trunkGeo = new THREE.CylinderGeometry(0.2, 0.34, 1, 6, 1, true).translate(0, 0.5, 0)
  inst(trunkGeo, M.trunk, palms, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.identity(), sc.set(t.s, 9 * t.s, t.s)), { cast: true })
  inst(palmCrownGeometry(), M.palm, palms, (t, m) => m.compose(pos.set(t.x, 9 * t.s, t.z), q.setFromAxisAngle(Y, (t.x * 13.1 + t.z * 7.7) % 6.28), sc.set(t.s, t.s, t.s)),
    { cast: true, colorFn: (t) => col.setHSL(0.24 + Math.abs((t.x * 0.37) % 0.04), 0.38, 0.27 + Math.abs((t.z * 0.11) % 0.06)) })
  inst(new THREE.CylinderGeometry(0.22, 0.34, 1, 6).translate(0, 0.5, 0), M.trunk, trees, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.identity(), sc.set(t.s, 2.8 * t.s, t.s)))
  inst(lumpyCanopy(), M.tree, trees, (t, m) => m.compose(pos.set(t.x, 4.8 * t.s, t.z), q.setFromAxisAngle(Y, t.x % 6.28), sc.set(3.6 * t.s, 2.9 * t.s, 3.6 * t.s)),
    { cast: true, colorFn: (t) => col.setHSL(0.22 + Math.abs((t.x * 0.13) % 0.05), 0.33, 0.22 + Math.abs((t.z * 0.07) % 0.07)) })
  inst(lumpyCanopy(2), M.bush, bushes, (t, m) => m.compose(pos.set(t.x, 0.5 * t.s, t.z), q.identity(), sc.set(1.6 * t.s, 0.9 * t.s, 1.6 * t.s)))

  const cars = []
  for (const p of alongPolylines(map.roads, { classes: [1], spacing: 6.4, offset: (r) => CLASSES[r.cls].width / 2 - 1.1, rand: R, prob: 0.22, endSkip: 12 })) {
    if (roadIdx.clearance(p.x, p.z, p.road) > 0.5 && !map.insideBuilding(p.x, p.z, 1)) cars.push(p)
  }
  const CAR_COLORS = ['#f4f4f2', '#f4f4f2', '#d9dcdf', '#b9bec4', '#8d939a', '#2b2e33', '#3b4f73', '#8e2b2b', '#e9e4d8', '#5b6670']
  const carMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.45 })
  inst(new THREE.BoxGeometry(1.8, 0.8, 4.4).translate(0, 0.72, 0), carMat, cars, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(Y, t.heading), sc.set(1, 1, 1)),
    { colorFn: (t) => col.set(CAR_COLORS[Math.floor(Math.abs(Math.sin(t.x * 3.1 + t.z)) * CAR_COLORS.length) % CAR_COLORS.length]) })
  inst(new THREE.BoxGeometry(1.58, 0.62, 2.2).translate(0, 1.42, -0.2), M.glass, cars, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(Y, t.heading), sc.set(1, 1, 1)))
  const lamps = alongPolylines(map.roads, { classes: [3], spacing: 42, offset: (r) => CLASSES[r.cls].width / 2 + 0.8, rand: R }).filter((p) => !map.insideBuilding(p.x, p.z, 1))
  inst(lampGeometry(), M.pole, lamps, (t, m) => m.compose(pos.set(t.x, 0, t.z), q.setFromAxisAngle(Y, t.heading + Math.PI / 2), sc.set(1, 1, 1)))

  // --- windows lose power per building (blackout in a district)
  function setPower(pred, value) {
    const dirty = new Set()
    for (const b of list) {
      if (!pred(b)) continue
      const v = typeof value === 'function' ? value(b) : value
      const arr = layers[b.layer].power.array
      for (let i = b.range.start; i < b.range.end; i++) arr[i] = v
      dirty.add(b.layer)
    }
    for (const l of dirty) layers[l].power.needsUpdate = true
  }
  function restorePower() { setPower(() => true, (b) => b.basePower) }

  return { group, buildings: map.buildings, list, layers, setPower, restorePower, roadIdx, counts: { buildings: list.length, palms: palms.length, trees: trees.length, cars: cars.length, heaters: tanks.length } }
}

function palmCrownGeometry() {
  const pos = [], idx = []
  const N = 9, SEG = 4
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2 + (k % 2) * 0.2
    const len = 4.2 + (k % 3) * 0.5
    const lift = 0.9 - (k % 2) * 0.5
    const base = pos.length / 3
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG
      const r = t * len
      const y = lift * Math.sin(t * Math.PI * 0.8) * 1.4 - t * t * 2.4
      const w = 0.66 * Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.08))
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
  return g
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
  const parts = [
    new THREE.CylinderGeometry(0.08, 0.13, 9, 6).translate(0, 4.5, 0),
    new THREE.BoxGeometry(2.4, 0.1, 0.1).translate(1.1, 8.9, 0),
    new THREE.BoxGeometry(0.75, 0.16, 0.36).translate(2.2, 8.82, 0),
  ]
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
