// Road network: geometry for rendering + a graph for routing vehicles along the roads.
import * as THREE from 'three'
import { clamp } from './geo.js'
import { roadTexture, asphaltPlain, pavingTexture, zebraTexture, ROAD_REPEAT } from './textures.js'

const V2 = THREE.Vector2

// how far right of the centre line a vehicle drives, per road kind
const LANE = { boulevard: 8.6, highway: 7.2, avenue: 5.2, street: 2.4, oldstreet: 0, access: 0 }
const SPEED = { boulevard: 1.3, highway: 1.5, avenue: 1.12, street: 0.8, oldstreet: 0.55, access: 0.6 }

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

function distToSeg(px, pz, ax, az, bx, bz) {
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
    segN.push(new V2(-d.y, d.x)) // right-hand normal for x=east, y(z)=south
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
function filletPolyline(pts, radius = 14) {
  if (pts.length < 3) return pts
  const out = [pts[0]]
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], a = pts[i - 1], b = pts[i + 1]
    const da = new V2().subVectors(a, p), db = new V2().subVectors(b, p)
    const la = da.length(), lb = db.length()
    if (la < 0.5 || lb < 0.5) { out.push(p); continue }
    da.divideScalar(la); db.divideScalar(lb)
    if (da.dot(db) < -0.985) { out.push(p); continue } // straight
    const r = Math.min(radius, la * 0.45, lb * 0.45)
    const p0 = p.clone().addScaledVector(da, r), p1 = p.clone().addScaledVector(db, r)
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t
      out.push(new V2(u * u * p0.x + 2 * u * t * p.x + t * t * p1.x, u * u * p0.y + 2 * u * t * p.y + t * t * p1.y))
    }
  }
  out.push(pts[pts.length - 1])
  return out
}

export class RoadNetwork {
  constructor() {
    this.roads = []
    this.blocks = [] // {x, z, r}
  }

  add(points, width, kind, name = '') {
    const pts = points.map((p) => (Array.isArray(p) ? new V2(p[0], p[1]) : new V2(p.x, p.z)))
    const road = { id: this.roads.length, pts, width, kind, name }
    this.roads.push(road)
    return road
  }

  build() {
    const segs = []
    for (const r of this.roads) {
      for (let i = 0; i < r.pts.length - 1; i++) segs.push({ a: r.pts[i], b: r.pts[i + 1], road: r, cuts: [] })
    }
    const CELL = 260
    const grid = new Map()
    segs.forEach((s, idx) => {
      const x0 = Math.floor(Math.min(s.a.x, s.b.x) / CELL), x1 = Math.floor(Math.max(s.a.x, s.b.x) / CELL)
      const z0 = Math.floor(Math.min(s.a.y, s.b.y) / CELL), z1 = Math.floor(Math.max(s.a.y, s.b.y) / CELL)
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = i + ',' + j
        if (!grid.has(k)) grid.set(k, [])
        grid.get(k).push(idx)
      }
    })
    const tested = new Set()
    const TOL = 3
    for (const list of grid.values()) {
      for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
        const i = list[p], j = list[q]
        const A = segs[i], B = segs[j]
        if (A.road === B.road) continue
        const key = i < j ? i * 131071 + j : j * 131071 + i
        if (tested.has(key)) continue
        tested.add(key)
        const d1x = A.b.x - A.a.x, d1z = A.b.y - A.a.y, d2x = B.b.x - B.a.x, d2z = B.b.y - B.a.y
        const den = d1x * d2z - d1z * d2x
        if (Math.abs(den) < 1e-6) continue
        const wx = B.a.x - A.a.x, wz = B.a.y - A.a.y
        const t = (wx * d2z - wz * d2x) / den
        const u = (wx * d1z - wz * d1x) / den
        const l1 = Math.hypot(d1x, d1z), l2 = Math.hypot(d2x, d2z)
        if (t < -TOL / l1 || t > 1 + TOL / l1 || u < -TOL / l2 || u > 1 + TOL / l2) continue
        const tc = clamp(t, 0, 1), uc = clamp(u, 0, 1)
        // the junction point lies on the segment that was not clamped
        const P = tc !== t ? new V2(B.a.x + d2x * uc, B.a.y + d2z * uc) : new V2(A.a.x + d1x * tc, A.a.y + d1z * tc)
        A.cuts.push({ t: tc, p: P })
        B.cuts.push({ t: uc, p: P })
      }
    }
    // nodes, merged within 1.5 m
    this.nodes = []
    const nodeGrid = new Map()
    const nodeAt = (p) => {
      const cx = Math.floor(p.x / 3), cz = Math.floor(p.y / 3)
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const l = nodeGrid.get(cx + i + ',' + (cz + j))
        if (l) for (const id of l) if (this.nodes[id].p.distanceTo(p) < 1.5) return id
      }
      const id = this.nodes.length
      this.nodes.push({ id, p: p.clone(), roads: new Set() })
      const k = cx + ',' + cz
      if (!nodeGrid.has(k)) nodeGrid.set(k, [])
      nodeGrid.get(k).push(id)
      return id
    }
    this.edges = []
    for (const s of segs) {
      const cuts = [...s.cuts]
      if (!cuts.some((c) => c.t <= 1e-9)) cuts.push({ t: 0, p: s.a })
      if (!cuts.some((c) => c.t >= 1 - 1e-9)) cuts.push({ t: 1, p: s.b })
      cuts.sort((x, y) => x.t - y.t)
      let prev = nodeAt(cuts[0].p)
      this.nodes[prev].roads.add(s.road.id)
      for (let c = 1; c < cuts.length; c++) {
        const id = nodeAt(cuts[c].p)
        this.nodes[id].roads.add(s.road.id)
        if (id !== prev) {
          const len = this.nodes[id].p.distanceTo(this.nodes[prev].p)
          if (len > 0.3) this.edges.push({ id: this.edges.length, a: prev, b: id, len, road: s.road, kind: s.road.kind, width: s.road.width })
        }
        prev = id
      }
    }
    this.adj = this.nodes.map(() => [])
    for (const e of this.edges) {
      this.adj[e.a].push({ e, to: e.b })
      this.adj[e.b].push({ e, to: e.a })
    }
    // spatial index of edges
    this.edgeGrid = new Map()
    this.ECELL = 200
    for (const e of this.edges) {
      const A = this.nodes[e.a].p, B = this.nodes[e.b].p
      const x0 = Math.floor((Math.min(A.x, B.x) - e.width) / this.ECELL), x1 = Math.floor((Math.max(A.x, B.x) + e.width) / this.ECELL)
      const z0 = Math.floor((Math.min(A.y, B.y) - e.width) / this.ECELL), z1 = Math.floor((Math.max(A.y, B.y) + e.width) / this.ECELL)
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = i + ',' + j
        if (!this.edgeGrid.has(k)) this.edgeGrid.set(k, [])
        this.edgeGrid.get(k).push(e)
      }
    }
    this.blockedEdges = new Set()
    return this
  }

  _edgesNear(x, z, ring) {
    const cx = Math.floor(x / this.ECELL), cz = Math.floor(z / this.ECELL), out = new Set()
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      const l = this.edgeGrid.get(cx + i + ',' + (cz + j))
      if (l) for (const e of l) out.add(e)
    }
    return out
  }

  // distance from a point to the nearest road edge (kerb), negative inside a road
  clearance(x, z) {
    let best = Infinity
    for (const e of this._edgesNear(x, z, 1)) {
      const A = this.nodes[e.a].p, B = this.nodes[e.b].p
      const d = distToSeg(x, z, A.x, A.y, B.x, B.y).d - e.width / 2
      if (d < best) best = d
    }
    return best
  }

  // nearest point on the network: {e, t, x, z, d}
  project(x, z, kinds) {
    let best = null
    for (let ring = 1; ring < 14 && !best; ring += 3) {
      for (const e of this._edgesNear(x, z, ring)) {
        if (kinds && !kinds.includes(e.kind)) continue
        const A = this.nodes[e.a].p, B = this.nodes[e.b].p
        const r = distToSeg(x, z, A.x, A.y, B.x, B.y)
        if (!best || r.d < best.d) best = { e, ...r }
      }
    }
    return best
  }

  block(x, z, r) {
    this.blocks.push({ x, z, r })
    for (const e of this.edges) {
      const A = this.nodes[e.a].p, B = this.nodes[e.b].p
      if (distToSeg(x, z, A.x, A.y, B.x, B.y).d < r + e.width / 2) this.blockedEdges.add(e.id)
    }
  }

  unblock() {
    this.blocks = []
    this.blockedEdges.clear()
  }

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
      while (heap.size) {
        const [d, u] = heap.pop()
        if (d > dist[u]) continue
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
      const chain = []
      const edges = []
      while (cur !== -1) { chain.push(cur); if (prevE[cur]) edges.push(prevE[cur]); cur = prev[cur] }
      chain.reverse(); edges.reverse()
      nodesPts.push(P0, ...chain.map((id) => this.nodes[id].p.clone()), P1)
      viaEdges = [S.e, ...edges, G.e]
    }
    // drop duplicate points
    const pts = [], offs = []
    for (let i = 0; i < nodesPts.length; i++) {
      if (pts.length && pts[pts.length - 1].distanceTo(nodesPts[i]) < 0.5) continue
      pts.push(nodesPts[i])
      offs.push(lane ? LANE[viaEdges[Math.min(i, viaEdges.length - 1)].kind] || 0 : 0)
    }
    if (pts.length < 2) pts.push(pts[0].clone().add(new V2(0.5, 0)))
    if (stopShort > 0) {
      const last = pts[pts.length - 1], before = pts[pts.length - 2]
      const len = last.distanceTo(before)
      if (len > stopShort + 1) last.lerp(before, stopShort / len)
    }
    const lanePts = lane ? offsetPolyline(pts, offs) : pts
    return new Path(filletPolyline(lanePts, 14))
  }

  // pose for a vehicle parked at the road point nearest to (x, z)
  parkingPose(x, z) {
    const S = this.project(x, z)
    if (!S) return { x, z, heading: 0 }
    const A = this.nodes[S.e.a].p, B = this.nodes[S.e.b].p
    const d = new V2().subVectors(B, A).normalize()
    const off = Math.min(S.e.width / 2 - 2, (LANE[S.e.kind] || 2) + 2)
    return { x: S.x - d.y * off, z: S.z + d.x * off, heading: Math.atan2(d.x, d.y), edge: S.e }
  }
}

// --- meshes ---------------------------------------------------------------------------------

function stripGeometry(pts, width, uScale = 1) {
  const n = pts.length
  const pos = [], uv = [], idx = []
  let dist = 0
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(n - 1, i + 1)]
    const d = new V2().subVectors(next, prev).normalize()
    let nx = -d.y, nz = d.x
    let k = 1
    if (i > 0 && i < n - 1) {
      const d0 = new V2().subVectors(pts[i], pts[i - 1]).normalize()
      const nn = new V2(-d0.y, d0.x)
      k = 1 / Math.max(0.4, nn.x * nx + nn.y * nz)
    }
    if (i > 0) dist += pts[i].distanceTo(pts[i - 1])
    const hw = (width / 2) * k
    pos.push(pts[i].x - nx * hw, 0, pts[i].y - nz * hw, pts[i].x + nx * hw, 0, pts[i].y + nz * hw)
    uv.push(0, (dist / ROAD_REPEAT) * uScale, 1, (dist / ROAD_REPEAT) * uScale)
    if (i < n - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
  g.setIndex(idx)
  return g
}

function quad(cx, cz, w, d, ang, y = 0) {
  const g = new THREE.PlaneGeometry(w, d)
  g.rotateX(-Math.PI / 2)
  g.rotateY(ang)
  g.translate(cx, y, cz)
  return g
}

function mergeGeoms(list) {
  if (!list.length) return null
  let pos = [], uv = [], nor = [], idx = [], off = 0
  for (const g of list) {
    const ng = g.index ? g : g
    const p = ng.attributes.position.array, u = ng.attributes.uv.array, n = ng.attributes.normal.array
    for (let i = 0; i < p.length; i++) pos.push(p[i])
    for (let i = 0; i < u.length; i++) uv.push(u[i])
    for (let i = 0; i < n.length; i++) nor.push(n[i])
    const id = ng.index.array
    for (let i = 0; i < id.length; i++) idx.push(id[i] + off)
    off += p.length / 3
    g.dispose()
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

const decal = (map, layer, opts = {}) =>
  new THREE.MeshStandardMaterial({
    map, roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -4 * layer, ...opts,
  })

export function buildRoadMeshes(net) {
  const group = new THREE.Group()
  group.name = 'roads'
  const byKind = new Map()
  const sidewalks = []
  for (const r of net.roads) {
    const key = r.kind + ':' + r.width
    if (!byKind.has(key)) byKind.set(key, { kind: r.kind, width: r.width, geoms: [] })
    byKind.get(key).geoms.push(stripGeometry(r.pts, r.width))
    if (r.kind !== 'oldstreet' && r.kind !== 'access') sidewalks.push(stripGeometry(r.pts, r.width + 7, 0.35))
  }
  const paving = pavingTexture()
  paving.repeat.set(3, 1)
  const sw = new THREE.Mesh(mergeGeoms(sidewalks), decal(paving, 1, { color: 0xd9d2c4 }))
  sw.receiveShadow = true
  group.add(sw)
  for (const { kind, width, geoms } of byKind.values()) {
    const tex = roadTexture(kind === 'access' ? 'street' : kind, width)
    const m = new THREE.Mesh(mergeGeoms(geoms), decal(tex, kind === 'street' || kind === 'oldstreet' || kind === 'access' ? 2 : 3))
    m.receiveShadow = true
    group.add(m)
  }
  // junction patches (plain asphalt) and zebra crossings on the big roads
  const patches = [], zebras = []
  const major = (k) => k === 'boulevard' || k === 'avenue' || k === 'highway'
  for (const node of net.nodes) {
    if (node.roads.size < 2) continue
    const inc = net.adj[node.id].map(({ e }) => e)
    if (!inc.length) continue
    const roads = [...new Set(inc.map((e) => e.road))]
    if (roads.length < 2) continue
    if (roads.every((r) => r.kind === 'oldstreet')) continue
    const main = roads.reduce((a, b) => (b.width > a.width ? b : a))
    const e0 = inc.find((e) => e.road === main)
    const A = net.nodes[e0.a].p, B = net.nodes[e0.b].p
    const ang = Math.atan2(B.y - A.y, B.x - A.x)
    const crossW = Math.max(...roads.filter((r) => r !== main).map((r) => r.width))
    const p = node.p
    patches.push(quad(p.x, p.y, crossW + 0.5, main.width + 0.5, -ang))
    if (major(main.kind) && roads.some((r) => r !== main && major(r.kind))) {
      for (const e of inc) {
        if (!major(e.kind)) continue
        const o = net.nodes[e.a === node.id ? e.b : e.a].p
        const d = new V2().subVectors(o, p).normalize()
        const other = roads.filter((r) => r !== e.road).reduce((m, r) => Math.max(m, r.width), 0)
        const c = p.clone().addScaledVector(d, other / 2 + 3.2)
        zebras.push(quad(c.x, c.y, e.width - 1.4, 4, -Math.atan2(d.y, d.x) + Math.PI / 2))
      }
    }
  }
  if (patches.length) {
    const pm = new THREE.Mesh(mergeGeoms(patches), decal(asphaltPlain(), 4))
    pm.receiveShadow = true
    group.add(pm)
  }
  if (zebras.length) {
    const zm = new THREE.Mesh(mergeGeoms(zebras), decal(zebraTexture(), 5, { transparent: true, depthWrite: false }))
    zm.receiveShadow = true
    group.add(zm)
  }
  return group
}

// regularly spaced points along roads (for lamps, palms, parked cars)
export function alongRoads(net, { kinds, spacing, offset, both = true, skipJunction = 14, jitter = 0, rand = Math.random, prob = 1 }) {
  const out = []
  for (const e of net.edges) {
    if (!kinds.includes(e.kind)) continue
    const A = net.nodes[e.a].p, B = net.nodes[e.b].p
    const d = new V2().subVectors(B, A)
    const len = d.length()
    d.normalize()
    const nrm = new V2(-d.y, d.x)
    const off = typeof offset === 'function' ? offset(e) : offset
    for (let s = skipJunction; s < len - skipJunction; s += spacing) {
      for (const side of both ? [1, -1] : [1]) {
        if (rand() > prob) continue
        const ss = s + (jitter ? (rand() - 0.5) * jitter : 0)
        out.push({ x: A.x + d.x * ss + nrm.x * off * side, z: A.y + d.y * ss + nrm.y * off * side, heading: Math.atan2(d.x, d.y) + (side < 0 ? Math.PI : 0), side, edge: e })
      }
    }
  }
  return out
}
