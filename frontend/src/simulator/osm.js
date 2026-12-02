// Real Beer Sheva from OpenStreetMap: frontend/public/maps/beersheva.json, made by
// data/maps/fetch_beersheva.py. Shapes there are in decimetres, x = east and y = NORTH of the city
// centre. In the scene x = east (m) and z = south (m), so z = -y / 10.
import * as THREE from 'three'

const V2 = THREE.Vector2 // .x = east, .y = scene z (south)

export async function loadMap(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`map ${res.status}`)
  return prepareMap(await res.json())
}

const toPts = (flat) => {
  const out = []
  for (let i = 0; i + 1 < flat.length; i += 2) out.push(new V2(flat[i] / 10, -flat[i + 1] / 10))
  return out
}

// signed area in the (x, z) plane; > 0 means clockwise seen from above with north up
export function polyArea(p) {
  let s = 0
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length]
    s += a.x * b.y - b.x * a.y
  }
  return s / 2
}

export function polyCentroid(p) {
  let a = 0, cx = 0, cz = 0
  for (let i = 0; i < p.length; i++) {
    const p0 = p[i], p1 = p[(i + 1) % p.length]
    const f = p0.x * p1.y - p1.x * p0.y
    a += f; cx += (p0.x + p1.x) * f; cz += (p0.y + p1.y) * f
  }
  if (Math.abs(a) < 1e-6) {
    const m = p.reduce((s, q) => s.add(q), new V2()).multiplyScalar(1 / p.length)
    return m
  }
  return new V2(cx / (3 * a), cz / (3 * a))
}

export function pointInPoly(x, z, p) {
  let inside = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j]
    if ((a.y > z) !== (b.y > z) && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

// distance from a point to the outline of a polygon
export function distToPoly(x, z, p) {
  let best = Infinity
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length]
    const dx = b.x - a.x, dz = b.y - a.y, l2 = dx * dx + dz * dz || 1
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.y) * dz) / l2))
    const d = Math.hypot(a.x + dx * t - x, a.y + dz * t - z)
    if (d < best) best = d
  }
  return best
}

const bboxOf = (p) => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (const q of p) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); z0 = Math.min(z0, q.y); z1 = Math.max(z1, q.y) }
  return { x0, z0, x1, z1 }
}

// main axis of a footprint (unit vector in x/z) from the covariance of its outline
export function principalAxis(p) {
  const c = polyCentroid(p)
  let sxx = 0, szz = 0, sxz = 0
  for (const q of p) { const dx = q.x - c.x, dz = q.y - c.y; sxx += dx * dx; szz += dz * dz; sxz += dx * dz }
  const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz)
  return new V2(Math.cos(ang), Math.sin(ang))
}

// keep the part of a polygon where dot(p - o, n) <= 0 (Sutherland-Hodgman with one half-plane)
export function clipHalf(p, o, n) {
  const out = []
  const side = (q) => (q.x - o.x) * n.x + (q.y - o.y) * n.y
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length]
    const sa = side(a), sb = side(b)
    if (sa <= 0) out.push(a.clone())
    if ((sa <= 0) !== (sb <= 0)) {
      const t = sa / (sa - sb)
      out.push(new V2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t))
    }
  }
  return out
}

// uniform grid of items with bounding boxes, for quick spatial queries
export class Grid {
  constructor(cell = 50) { this.cell = cell; this.map = new Map() }
  add(item, x0, z0, x1, z1) {
    const c = this.cell
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++) {
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const k = i * 100003 + j
        let l = this.map.get(k)
        if (!l) this.map.set(k, (l = []))
        l.push(item)
      }
    }
  }
  query(x, z, r = 0) {
    const c = this.cell, out = new Set()
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++) {
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++) {
        const l = this.map.get(i * 100003 + j)
        if (l) for (const it of l) out.add(it)
      }
    }
    return out
  }
}

export function prepareMap(raw) {
  const buildings = []
  for (const [id, h, tag, flat, name] of raw.buildings) {
    const pts = toPts(flat)
    if (pts.length < 3) continue
    let a = polyArea(pts)
    if (a < 0) { pts.reverse(); a = -a }
    if (a < 8) continue
    const c = polyCentroid(pts)
    buildings.push({ id, h: Math.max(3, Number(h) || 6), tag, name: name || '', pts, area: a, cx: c.x, cz: c.y, ...bboxOf(pts) })
  }
  const roads = raw.roads.map(([cls, name, flat]) => ({ cls, name: name || '', pts: toPts(flat), keys: keysOf(flat) })).filter((r) => r.pts.length >= 2)
  const green = raw.green.map(([kind, flat]) => {
    const pts = toPts(flat)
    if (polyArea(pts) < 0) pts.reverse()
    return { kind, pts, area: Math.abs(polyArea(pts)), ...bboxOf(pts) }
  }).filter((g) => g.pts.length >= 3)
  const areas = raw.areas.map((a) => {
    const pts = toPts(a.poly)
    if (polyArea(pts) < 0) pts.reverse()
    const c = polyCentroid(pts)
    return { id: a.id, kind: a.kind, name: a.name, name_en: a.name_en, pts, cx: c.x, cz: c.y, ...bboxOf(pts) }
  })
  const places = raw.places.map((p) => ({
    kind: p.kind, name: p.name, name_en: p.name_en, x: p.x / 10, z: -p.y / 10, pts: p.poly ? toPts(p.poly) : null,
  }))
  const [ex0, ey0, ex1, ey1] = raw.extent
  const grid = new Grid(40)
  buildings.forEach((b) => grid.add(b, b.x0, b.z0, b.x1, b.z1))
  return {
    attribution: raw.attribution || '© OpenStreetMap contributors (ODbL)',
    center: raw.center,
    extent: { x0: ex0 / 10, x1: ex1 / 10, z0: -ey1 / 10, z1: -ey0 / 10 },
    buildings, roads, green, areas, places, grid,
    byId: new Map(buildings.map((b) => [b.id, b])),
    // the building that contains a point (or the nearest within maxDist)
    buildingAt(x, z, maxDist = 0) {
      let best = null, bd = Infinity
      for (const b of grid.query(x, z, maxDist + 1)) {
        if (pointInPoly(x, z, b.pts)) return b
        if (maxDist > 0) { const d = distToPoly(x, z, b.pts); if (d < bd && d <= maxDist) { bd = d; best = b } }
      }
      return best
    },
    insideBuilding(x, z, margin = 0) {
      for (const b of grid.query(x, z, margin + 1)) {
        if (x < b.x0 - margin || x > b.x1 + margin || z < b.z0 - margin || z > b.z1 + margin) continue
        if (pointInPoly(x, z, b.pts) || (margin > 0 && distToPoly(x, z, b.pts) < margin)) return true
      }
      return false
    },
  }
}

// integer decimetre keys of a polyline's vertices (exact for shared OSM nodes)
function keysOf(flat) {
  const k = []
  for (let i = 0; i + 1 < flat.length; i += 2) k.push(flat[i] + ',' + flat[i + 1])
  return k
}
