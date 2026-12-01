// Real streets (OpenStreetMap): ribbons for rendering, and a graph for routing vehicles along them.
import * as THREE from 'three'
import { clamp } from './geo.js'
import { roadTexture, pavingTexture, ROAD_REPEAT } from './textures.js'

const V2 = THREE.Vector2

// OSM road class 0..3 (see data/maps/fetch_beersheva.py)
export const CLASSES = [
  { kind: 'service', width: 5.5, lane: 0, speed: 0.5 },
  { kind: 'residential', width: 8, lane: 2, speed: 0.8 },
  { kind: 'secondary', width: 11, lane: 2.8, speed: 1.15 },
  { kind: 'primary', width: 10.5, lane: 2.6, speed: 1.45 },
]
const LANE = Object.fromEntries(CLASSES.map((c) => [c.kind, c.lane]))
const SPEED = Object.fromEntries(CLASSES.map((c) => [c.kind, c.speed]))

class MinHeap {
  constructor() { this.a = [] }
  push(k, v) {
    const a = this.a; a.push([k, v]); let i = a.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop()
    if (a.length) {
      a[0] = last; let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i
        if (l < a.length && a[l][0] < a[m][0]) m = l
        if (r < a.length && a[r][0] < a[m][0]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]; i = m
      }
    }
    return top
  }
  get size() { return this.a.length }
}

export function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0
  t = clamp(t, 0, 1)
  const x = ax + dx * t, z = az + dz * t
  return { d: Math.hypot(px - x, pz - z), t, x, z }
}

export class Path {
  constructor(pts) {
    this.pts = pts
    this.cum = [0]
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + pts[i].distanceTo(pts[i - 1]))
    this.length = this.cum[this.cum.length - 1] || 0
  }
  // position (Vector2) and unit direction at arc length s
  at(s, pos, dir) {
    const { pts, cum } = this
    if (pts.length < 2) { pos.copy(pts[0] || new V2()); dir.set(1, 0); return }
    s = clamp(s, 0, this.length)
    let lo = 0, hi = cum.length - 1
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m }
    const seg = cum[hi] - cum[lo] || 1
    const t = (s - cum[lo]) / seg
    pos.lerpVectors(pts[lo], pts[hi], t)
    dir.subVectors(pts[hi], pts[lo]).normalize()
  }
}

// offset a polyline sideways (positive = right of travel direction), with mitred joints
function offsetPolyline(pts, offs) {
  const n = pts.length, out = []
  const segN = []
  for (let i = 0; i < n - 1; i++) {
    const d = new V2().subVectors(pts[i + 1], pts[i]).normalize()
    segN.push(new V2(-d.y, d.x))
  }
  for (let i = 0; i < n; i++) {
    const a = segN[Math.max(0, i - 1)], b = segN[Math.min(n - 2, i)]
    const o = offs[Math.min(i, offs.length - 1)]
    const m = new V2().addVectors(a, b)
    if (m.lengthSq() < 1e-6) { out.push(pts[i].clone().addScaledVector(b, o)); continue }
    m.normalize()
    const k = 1 / Math.max(0.35, m.dot(b))
    out.push(pts[i].clone().addScaledVector(m, o * k))
  }
  return out
}

// round the corners of a polyline
function filletPolyline(pts, radius = 12) {
  if (pts.length < 3) return pts
  const out = [pts[0]]
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], a = pts[i - 1], b = pts[i + 1]
    const da = new V2().subVectors(a, p), db = new V2().subVectors(b, p)
    const la = da.length(), lb = db.length()
    if (la < 0.5 || lb < 0.5) { out.push(p); continue }
    da.divideScalar(la); db.divideScalar(lb)
    if (da.dot(db) < -0.97) { out.push(p); continue }
    const r = Math.min(radius, la * 0.45, lb * 0.45)
    const p0 = p.clone().addScaledVector(da, r), p1 = p.clone().addScaledVector(db, r)
    for (let k = 0; k <= 5; k++) {
      const t = k / 5, u = 1 - t
      out.push(new V2(u * u * p0.x + 2 * u * t * p.x + t * t * p1.x, u * u * p0.y + 2 * u * t * p.y + t * t * p1.y))
    }
  }
  out.push(pts[pts.length - 1])
  return out
}

export class RoadNetwork {
  constructor() {
    this.roads = []
    this.nodes = []
    this.edges = []
    this.blockedEdges = new Set()
  }

  // graph from OSM ways: ways that share a node (same decimetre key) are connected
  static fromRoads(roads, minClass = 1) {
    const net = new RoadNetwork()
    const keyToNode = new Map()
    const nodeFor = (key, p) => {
      let id = keyToNode.get(key)
      if (id === undefined) { id = net.nodes.length; net.nodes.push({ id, p: p.clone() }); keyToNode.set(key, id) }
      return id
    }
    for (const r of roads) {
      if (r.cls < minClass) continue
      const C = CLASSES[r.cls]
      const road = { id: net.roads.length, pts: r.pts, width: C.width, kind: C.kind, name: r.name, cls: r.cls }
      net.roads.push(road)
      let prev = nodeFor(r.keys[0], r.pts[0])
      for (let i = 1; i < r.pts.length; i++) {
        const id = nodeFor(r.keys[i], r.pts[i])
        if (id !== prev) {
          const len = net.nodes[id].p.distanceTo(net.nodes[prev].p)
          if (len > 0.05) net.edges.push({ id: net.edges.length, a: prev, b: id, len, road, kind: C.kind, width: C.width })
        }
        prev = id
      }
    }
    net._finish(true)
    return net
  }

  _finish(snap) {
    this.adj = this.nodes.map(() => [])
    for (const e of this.edges) { this.adj[e.a].push({ e, to: e.b }); this.adj[e.b].push({ e, to: e.a }) }
    if (snap) {
      // close small mapping gaps: a dead end within 4 m of another street joins it
      const g = new Map(), C = 8
      this.nodes.forEach((n) => { const k = Math.floor(n.p.x / C) + ',' + Math.floor(n.p.y / C); if (!g.has(k)) g.set(k, []); g.get(k).push(n.id) })
      for (const n of this.nodes) {
        if (this.adj[n.id].length !== 1) continue
        const road = this.adj[n.id][0].e.road
        let best = null, bd = 4
        const cx = Math.floor(n.p.x / C), cz = Math.floor(n.p.y / C)
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const id of g.get(cx + i + ',' + (cz + j)) || []) {
          if (id === n.id || this.adj[id].some(({ e }) => e.road === road)) continue
          const d = this.nodes[id].p.distanceTo(n.p)
          if (d < bd) { bd = d; best = id }
        }
        if (best !== null) {
          const e = { id: this.edges.length, a: n.id, b: best, len: Math.max(0.1, bd), road, kind: road.kind, width: road.width }
          this.edges.push(e)
          this.adj[n.id].push({ e, to: best }); this.adj[best].push({ e, to: n.id })
        }
      }
    }
    // connected components: routes are only snapped onto the biggest one
    const comp = new Int32Array(this.nodes.length).fill(-1)
    let nc = 0, bestC = 0, bestN = 0
    for (let s = 0; s < this.nodes.length; s++) {
      if (comp[s] !== -1) continue
      let count = 0
      const stack = [s]; comp[s] = nc
      while (stack.length) {
        const u = stack.pop(); count++
        for (const { to } of this.adj[u]) if (comp[to] === -1) { comp[to] = nc; stack.push(to) }
      }
      if (count > bestN) { bestN = count; bestC = nc }
      nc++
    }
    this.comp = comp
    this.mainComp = bestC
    // spatial index of edges
    this.edgeGrid = new Map()
    this.ECELL = 120
    for (const e of this.edges) {
      const A = this.nodes[e.a].p, B = this.nodes[e.b].p
      const x0 = Math.floor((Math.min(A.x, B.x) - e.width) / this.ECELL), x1 = Math.floor((Math.max(A.x, B.x) + e.width) / this.ECELL)
      const z0 = Math.floor((Math.min(A.y, B.y) - e.width) / this.ECELL), z1 = Math.floor((Math.max(A.y, B.y) + e.width) / this.ECELL)
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = i * 100003 + j
        if (!this.edgeGrid.has(k)) this.edgeGrid.set(k, [])
        this.edgeGrid.get(k).push(e)
      }
    }
  }

  _edgesNear(x, z, ring) {
    const cx = Math.floor(x / this.ECELL), cz = Math.floor(z / this.ECELL), out = new Set()
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      const l = this.edgeGrid.get((cx + i) * 100003 + cz + j)
      if (l) for (const e of l) out.add(e)
    }
    return out
  }

  // nearest point on the (main component of the) network: {e, t, x, z, d}
  project(x, z, kinds) {
    let best = null
    for (let ring = 1; ring < 24 && !best; ring += 3) {
      for (const e of this._edgesNear(x, z, ring)) {
        if (kinds && !kinds.includes(e.kind)) continue
        if (this.comp[e.a] !== this.mainComp) continue
        const A = this.nodes[e.a].p, B = this.nodes[e.b].p
        const r = distToSeg(x, z, A.x, A.y, B.x, B.y)
        if (!best || r.d < best.d) best = { e, ...r }
      }
    }
    return best
  }

  // direction of the nearest street of some kinds at a point
  directionAt(x, z, kinds) {
    const p = this.project(x, z, kinds)
    if (!p) return null
    const A = this.nodes[p.e.a].p, B = this.nodes[p.e.b].p
    return { ...p, dir: new V2().subVectors(B, A).normalize() }
  }

  block(x, z, r) {
    for (const e of this.edges) {
      const A = this.nodes[e.a].p, B = this.nodes[e.b].p
      if (distToSeg(x, z, A.x, A.y, B.x, B.y).d < r) this.blockedEdges.add(e.id)
    }
  }

  unblock() { this.blockedEdges.clear() }

  // shortest route between two world points, as a smoothed lane path. Returns Path or null.
  route(from, to, { lane = true, stopShort = 0 } = {}) {
    const S = this.project(from.x, from.z), G = this.project(to.x, to.z)
    if (!S || !G) return null
    const P0 = new V2(S.x, S.z), P1 = new V2(G.x, G.z)
    const nodesPts = []
    let viaEdges = []
    if (S.e === G.e) {
      nodesPts.push(P0, P1)
      viaEdges = [S.e]
    } else {
      const N = this.nodes.length
      const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), prevE = new Array(N)
      const heap = new MinHeap()
      const sp = SPEED[S.e.kind] || 1
      const seed = (id, d) => { if (d < dist[id]) { dist[id] = d; heap.push(d, id) } }
      seed(S.e.a, P0.distanceTo(this.nodes[S.e.a].p) / sp)
      seed(S.e.b, P0.distanceTo(this.nodes[S.e.b].p) / sp)
      const goalA = G.e.a, goalB = G.e.b
      let settledA = false, settledB = false
      while (heap.size) {
        const [d, u] = heap.pop()
        if (d > dist[u]) continue
        if (u === goalA) settledA = true
        if (u === goalB) settledB = true
        if (settledA && settledB) break
        for (const { e, to: v } of this.adj[u]) {
          if (this.blockedEdges.has(e.id)) continue
          const nd = d + e.len / (SPEED[e.kind] || 1)
          if (nd < dist[v]) { dist[v] = nd; prev[v] = u; prevE[v] = e; heap.push(nd, v) }
        }
      }
      const gs = SPEED[G.e.kind] || 1
      const ca = dist[goalA] + this.nodes[goalA].p.distanceTo(P1) / gs
      const cb = dist[goalB] + this.nodes[goalB].p.distanceTo(P1) / gs
      if (!isFinite(ca) && !isFinite(cb)) return null
      let cur = ca <= cb ? goalA : goalB
      const chain = [], edges = []
      while (cur !== -1) { chain.push(cur); if (prevE[cur]) edges.push(prevE[cur]); cur = prev[cur] }
      chain.reverse(); edges.reverse()
      nodesPts.push(P0, ...chain.map((id) => this.nodes[id].p.clone()), P1)
      viaEdges = [S.e, ...edges, G.e]
    }
    const pts = [], offs = []
    for (let i = 0; i < nodesPts.length; i++) {
      if (pts.length && pts[pts.length - 1].distanceTo(nodesPts[i]) < 0.5) continue
      pts.push(nodesPts[i])
      offs.push(lane ? LANE[viaEdges[Math.min(i, viaEdges.length - 1)].kind] || 0 : 0)
    }
    if (pts.length < 2) pts.push(pts[0].clone().add(new V2(0.5, 0)))
    if (stopShort > 0) {
      // walk back along the path so vehicles can queue behind each other
      let left = stopShort
      while (pts.length > 2 && left > 0) {
        const last = pts[pts.length - 1], before = pts[pts.length - 2]
        const len = last.distanceTo(before)
        if (len > left + 0.5) { last.lerp(before, left / len); left = 0 } else { pts.pop(); offs.pop(); left -= len }
      }
      if (left > 0 && pts.length === 2) { const len = pts[1].distanceTo(pts[0]); if (len > left + 0.5) pts[1].lerp(pts[0], left / len) }
    }
    const lanePts = lane ? offsetPolyline(pts, offs) : pts
    return new Path(filletPolyline(lanePts, 12))
  }

  // pose for a vehicle parked at the road point nearest to (x, z)
  parkingPose(x, z) {
    const S = this.project(x, z)
    if (!S) return { x, z, heading: 0 }
    const A = this.nodes[S.e.a].p, B = this.nodes[S.e.b].p
    const d = new V2().subVectors(B, A).normalize()
    const off = Math.min(S.e.width / 2 - 1.5, (LANE[S.e.kind] || 2) + 1.2)
    return { x: S.x - d.y * off, z: S.z + d.x * off, heading: Math.atan2(d.x, d.y), edge: S.e }
  }
}

// clearance to every street (all classes), for placing trees and parked cars
export function makeRoadIndex(roads) {
  const C = 60, g = new Map()
  for (const r of roads) {
    const w = CLASSES[r.cls].width / 2
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1]
      const seg = { a, b, w, road: r }
      for (let x = Math.floor((Math.min(a.x, b.x) - w) / C); x <= Math.floor((Math.max(a.x, b.x) + w) / C); x++) {
        for (let z = Math.floor((Math.min(a.y, b.y) - w) / C); z <= Math.floor((Math.max(a.y, b.y) + w) / C); z++) {
          const k = x * 100003 + z
          if (!g.has(k)) g.set(k, [])
          g.get(k).push(seg)
        }
      }
    }
  }
  return {
    // distance to the nearest kerb (negative inside a street); `except` ignores one road
    clearance(x, z, except) {
      let best = Infinity
      const cx = Math.floor(x / C), cz = Math.floor(z / C)
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const l = g.get((cx + i) * 100003 + cz + j)
        if (l) for (const s of l) {
          if (s.road === except) continue
          const d = distToSeg(x, z, s.a.x, s.a.y, s.b.x, s.b.y).d - s.w
          if (d < best) best = d
        }
      }
      return best
    },
  }
}

// points every `spacing` metres along OSM ways of some classes, offset to the side
export function alongPolylines(roads, { classes, spacing, offset, both = true, rand = Math.random, prob = 1, endSkip = 8 }) {
  const out = []
  for (const r of roads) {
    if (!classes.includes(r.cls)) continue
    const off = typeof offset === 'function' ? offset(r) : offset
    let acc = 0
    for (let i = 0; i < r.pts.length - 1; i++) {
      const A = r.pts[i], B = r.pts[i + 1]
      const d = new V2().subVectors(B, A)
      const len = d.length()
      if (len < 0.01) continue
      d.divideScalar(len)
      const nrm = new V2(-d.y, d.x)
      let s = (spacing - (acc % spacing)) % spacing
      for (; s < len; s += spacing) {
        const along = acc + s
        if (along < endSkip) continue
        for (const side of both ? [1, -1] : [1]) {
          if (rand() > prob) continue
          out.push({ x: A.x + d.x * s + nrm.x * off * side, z: A.y + d.y * s + nrm.y * off * side, heading: Math.atan2(d.x, d.y) + (side < 0 ? Math.PI : 0), road: r })
        }
      }
      acc += len
    }
  }
  return out
}

// --- meshes ---------------------------------------------------------------------------------

function stripGeometry(pts, width, uScale = 1) {
  const n = pts.length
  const pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), nor = new Float32Array(n * 6), idx = []
  let dist = 0
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(n - 1, i + 1)]
    const d = new V2().subVectors(next, prev)
    if (d.lengthSq() < 1e-9) d.set(1, 0)
    d.normalize()
    const nx = -d.y, nz = d.x
    let k = 1
    if (i > 0 && i < n - 1) {
      const d0 = new V2().subVectors(pts[i], pts[i - 1]).normalize()
      k = 1 / Math.max(0.4, -d0.y * nx + d0.x * nz)
    }
    if (i > 0) dist += pts[i].distanceTo(pts[i - 1])
    const hw = (width / 2) * k
    pos.set([pts[i].x - nx * hw, 0, pts[i].y - nz * hw, pts[i].x + nx * hw, 0, pts[i].y + nz * hw], i * 6)
    nor.set([0, 1, 0, 0, 1, 0], i * 6)
    const v = (dist / ROAD_REPEAT) * uScale
    uv.set([0, v, 1, v], i * 4)
    if (i < n - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) }
  }
  return { pos, uv, nor, idx }
}

function mergeStrips(list) {
  let nv = 0, ni = 0
  for (const s of list) { nv += s.pos.length / 3; ni += s.idx.length }
  const pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), nor = new Float32Array(nv * 3)
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni)
  let ov = 0, oi = 0
  for (const s of list) {
    pos.set(s.pos, ov * 3); uv.set(s.uv, ov * 2); nor.set(s.nor, ov * 3)
    for (let i = 0; i < s.idx.length; i++) idx[oi + i] = s.idx[i] + ov
    ov += s.pos.length / 3; oi += s.idx.length
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  g.setIndex(new THREE.BufferAttribute(idx, 1))
  g.computeBoundingSphere()
  return g
}

const decal = (map, layer, opts = {}) =>
  new THREE.MeshStandardMaterial({ map, roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -4 * layer, ...opts })

export function buildRoadMeshes(roads) {
  const group = new THREE.Group()
  group.name = 'roads'
  const byCls = [[], [], [], []]
  const walks = []
  for (const r of roads) {
    const C = CLASSES[r.cls]
    byCls[r.cls].push(stripGeometry(r.pts, C.width))
    if (r.cls >= 1) walks.push(stripGeometry(r.pts, C.width + 5, 0.35))
  }
  const paving = pavingTexture()
  paving.repeat.set(3, 1)
  if (walks.length) {
    const sw = new THREE.Mesh(mergeStrips(walks), decal(paving, 1, { color: 0xd6cfc1 }))
    sw.receiveShadow = true
    group.add(sw)
  }
  byCls.forEach((list, cls) => {
    if (!list.length) return
    const C = CLASSES[cls]
    const m = new THREE.Mesh(mergeStrips(list), decal(roadTexture(C.kind, C.width), 2 + cls))
    m.receiveShadow = true
    group.add(m)
  })
  return group
}
