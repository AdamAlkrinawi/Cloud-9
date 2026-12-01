// What the scenario needs on top of the real city: the buildings that collapse or burn (own meshes,
// split into wings and floors), the substation yard of תה״ר באר שבע, the pumping station and water
// tower in רמות, Soroka's helipad, the wall on Rager, cell towers, the epicentre marker, and labels
// for neighbourhoods, campuses and a few streets.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { cityMaterial, swayDepthMaterial, M } from './materials.js'
import { Extruder, attrsOf, mergeSimple } from './city.js'
import { pointInPoly, distToPoly, principalAxis, clipHalf, polyCentroid, polyArea } from './osm.js'
import { helipadTexture, crackTexture, fenceTexture } from './textures.js'
import { rng } from './geo.js'

const V2 = THREE.Vector2
const Y = new THREE.Vector3(0, 1, 0)

// ids of OSM buildings the scenes act on, from the reports' raw.osm_building
export function specialIds(layout, map) {
  const ids = new Set(Object.values(layout.osm || {}).filter(Boolean))
  const s = layout.anchors.school
  const sb = map.buildingAt(s.x, s.z, 30)
  if (sb) { ids.add(sb.id); layout.osm.school = sb.id }
  return ids
}

export function oldCityOf(map) {
  const p = map.places.find((q) => q.name === 'העיר העתיקה')
  return p ? { x: p.x, z: p.z, r: 430 } : { x: -238, z: 1234, r: 430 }
}

// --- helpers ---------------------------------------------------------------------------------

const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
function box(parent, mat, w, h, d, x, y, z, yaw = 0, { cast = true } = {}) {
  const m = new THREE.Mesh(unitBox, mat)
  m.scale.set(w, h, d); m.position.set(x, y, z); m.rotation.y = yaw
  m.castShadow = cast; m.receiveShadow = true
  parent.add(m)
  return m
}
function cyl(parent, mat, r, h, x, y, z, seg = 16) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat)
  m.position.set(x, y + h / 2, z); m.castShadow = true; m.receiveShadow = true
  parent.add(m)
  return m
}
function emissiveMat(color, intensity = 1) {
  return new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: intensity, roughness: 0.5 })
}
function beam(a, b, t) {
  const len = a.distanceTo(b)
  const g = new THREE.BoxGeometry(t, len, t).translate(0, len / 2, 0)
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, new THREE.Vector3().subVectors(b, a).normalize()))
  g.translate(a.x, a.y, a.z)
  return g
}
function lattice(height, baseW, topW, arms = []) {
  const parts = []
  const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  for (const [sx, sz] of legs) parts.push(beam(new THREE.Vector3((sx * baseW) / 2, 0, (sz * baseW) / 2), new THREE.Vector3((sx * topW) / 2, height, (sz * topW) / 2), 0.28))
  const levels = Math.floor(height / 5)
  for (let i = 1; i <= levels; i++) {
    const y0 = ((i - 1) / levels) * height, y1 = (i / levels) * height
    const w0 = baseW + (topW - baseW) * (y0 / height), w1 = baseW + (topW - baseW) * (y1 / height)
    for (let s = 0; s < 4; s++) {
      const a = legs[s], b = legs[(s + 1) % 4]
      parts.push(beam(new THREE.Vector3((a[0] * w0) / 2, y0, (a[1] * w0) / 2), new THREE.Vector3((b[0] * w1) / 2, y1, (b[1] * w1) / 2), 0.12))
      parts.push(beam(new THREE.Vector3((a[0] * w1) / 2, y1, (a[1] * w1) / 2), new THREE.Vector3((b[0] * w1) / 2, y1, (b[1] * w1) / 2), 0.12))
    }
  }
  for (const [y, len] of arms) parts.push(beam(new THREE.Vector3(-len / 2, y, 0), new THREE.Vector3(len / 2, y, 0), 0.3))
  return mergeSimple(parts)
}
function fenceAlong(parent, pts, h = 2.4) {
  const tex = fenceTexture()
  const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.6 })
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    const len = a.distanceTo(b)
    if (len < 0.5) continue
    const t = tex.clone(); t.repeat.set(len / 4, 1); t.needsUpdate = true
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len, h), mat.clone())
    m.material.map = t
    m.position.set((a.x + b.x) / 2, h / 2, (a.y + b.y) / 2)
    m.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x)
    parent.add(m)
  }
}
// flat polygon on the ground (x/z), slightly lifted
function groundPoly(parent, pts, mat, y = 0.06) {
  const shape = new THREE.Shape(pts.map((p) => new V2(p.x, -p.y)))
  const g = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2)
  const m = new THREE.Mesh(g, mat)
  m.position.y = y
  m.receiveShadow = true
  parent.add(m)
  return m
}
const flatMat = (color, layer = 3) => new THREE.MeshStandardMaterial({ color, roughness: 0.97, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -4 * layer })

// find a spot near (x, z) with nothing built within `r` metres
function freeSpot(map, roadIdx, x, z, r, maxDist = 120) {
  for (let d = 0; d <= maxDist; d += 6) {
    const n = d === 0 ? 1 : Math.ceil((2 * Math.PI * d) / 10)
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2
      const px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d
      if (!map.insideBuilding(px, pz, r) && roadIdx.clearance(px, pz) > r * 0.6) return { x: px, z: pz }
    }
  }
  return { x, z }
}

function buildingMesh(parent, b, style, extra = {}) {
  const e = new Extruder()
  e.add(b.pts, 0, b.h, attrsOf(b, style, extra))
  const mat = cityMaterial(style)
  const mesh = new THREE.Mesh(e.geometry(), mat)
  mesh.castShadow = mesh.receiveShadow = true
  mesh.customDepthMaterial = swayDepthMaterial()
  parent.add(mesh)
  return mesh
}

// Split a footprint along its main axis at the given fractions and extrude every part floor by
// floor. Each floor is a mesh inside a pivot group so it can drop, crush and tilt.
function splitBuilding(parent, b, style, fractions) {
  const axis = principalAxis(b.pts)
  const c = new V2(b.cx, b.cz)
  const us = b.pts.map((p) => (p.x - c.x) * axis.x + (p.y - c.y) * axis.y)
  const umin = Math.min(...us), umax = Math.max(...us)
  const cuts = fractions.map((f) => umin + f * (umax - umin))
  const P = (u) => new V2(c.x + axis.x * u, c.y + axis.y * u)
  const neg = axis.clone().negate()
  const parts = []
  let rest = b.pts
  for (const u of cuts) {
    parts.push(clipHalf(rest, P(u), axis))
    rest = clipHalf(rest, P(u), neg)
  }
  parts.push(rest)
  const floorH = 3.2
  const nFl = Math.max(2, Math.round((b.h - 1) / floorH))
  const fl = b.h / nFl
  const attrs = attrsOf(b, style)
  attrs.power = 1
  const out = parts.map((pts, pi) => {
    if (pts.length < 3 || Math.abs(polyArea(pts)) < 4) return null
    if (polyArea(pts) < 0) pts.reverse()
    const pc = polyCentroid(pts)
    const mat = cityMaterial(style) // one per part, so a collapsing part can turn dusty
    const floors = []
    for (let f = 0; f < nFl; f++) {
      const e = new Extruder()
      e.add(pts, f * fl, (f + 1) * fl, { ...attrs, bottom: true })
      const mesh = new THREE.Mesh(e.geometry(), mat)
      mesh.castShadow = mesh.receiveShadow = true
      mesh.customDepthMaterial = swayDepthMaterial()
      const pivot = new THREE.Group()
      pivot.position.set(pc.x, f * fl, pc.y)
      mesh.position.set(-pc.x, -f * fl, -pc.y)
      pivot.add(mesh)
      parent.add(pivot)
      floors.push({ pivot, home: pivot.position.clone(), y0: f * fl })
    }
    return { index: pi, pts, center: new THREE.Vector3(pc.x, 0, pc.y), floors, material: mat }
  })
  return { axis: new THREE.Vector3(axis.x, 0, axis.y), tilt: new THREE.Vector3(-axis.y, 0, axis.x), cuts: cuts.map((u) => { const p = P(u); return new THREE.Vector3(p.x, 0, p.y) }), parts: out, floorH: fl, nFl, height: b.h }
}

// --- build -----------------------------------------------------------------------------------

export function buildLandmarks(map, layout, scene, { net, roadIdx }) {
  const { anchors: A } = layout
  const root = new THREE.Group()
  root.name = 'landmarks'
  scene.add(root)
  const out = { labels: [], outlines: [] }
  const byId = (id) => (id ? map.byId.get(id) : null)

  // ---- residential building in שכונה ב׳ that half-collapses (Q2-Q4)
  {
    const b = byId(layout.osm.collapse) || map.buildingAt(A.collapse.x, A.collapse.z, 40)
    if (b) {
      const s = splitBuilding(root, b, b.style || 'shikun', [0.5])
      const fall = s.parts[0], stand = s.parts[1]
      const mound = new THREE.Mesh(rubbleGeometry(Math.sqrt(b.area) * 0.42, 2.8, 5), M.rubble)
      mound.position.copy(fall.center).addScaledVector(new THREE.Vector3().subVectors(fall.center, s.cuts[0]).setY(0).normalize(), 3)
      mound.rotation.y = -Math.atan2(s.axis.z, s.axis.x)
      mound.scale.setScalar(0.001)
      mound.castShadow = mound.receiveShadow = true
      root.add(mound)
      out.collapse = { building: b, split: s, fall, stand, mound, center: new THREE.Vector3(b.cx, 0, b.cz), east: fall.center.clone() }
    }
  }

  // ---- SCE main building: a wing pancakes, the middle section sags, the rest stands (Q13)
  {
    const b = byId(layout.osm.sce) || map.buildingAt(A.sce.x, A.sce.z, 40)
    if (b) {
      const s = splitBuilding(root, b, 'office', [0.36, 0.56])
      const [wing, sag, stand] = s.parts
      // a low heap along the wing, not a hill: the crushed floors must stay visible
      const outDir = new THREE.Vector3().subVectors(wing.center, s.cuts[0]).setY(0).normalize()
      const mound = new THREE.Mesh(rubbleGeometry(Math.sqrt(Math.abs(polyArea(wing.pts))) * 0.36, 2.6, 11), M.rubble)
      mound.position.copy(wing.center).addScaledVector(outDir, 6)
      mound.rotation.y = -Math.atan2(s.axis.z, s.axis.x)
      mound.scale.setScalar(0.001)
      mound.castShadow = mound.receiveShadow = true
      root.add(mound)
      // where the students run to: open campus ground away from the collapsed wing
      const campus = map.areas.find((a) => /סמי שמעון/.test(a.name || '')) || null
      let gather = null, best = -1
      if (campus) {
        for (let x = campus.x0; x < campus.x1; x += 7) for (let z = campus.z0; z < campus.z1; z += 7) {
          if (!pointInPoly(x, z, campus.pts) || map.insideBuilding(x, z, 6) || roadIdx.clearance(x, z) < 2) continue
          const d = Math.hypot(x - wing.center.x, z - wing.center.z)
          const score = d < 45 ? -1 : 200 - Math.abs(d - 95)
          if (score > best) { best = score; gather = { x, z } }
        }
      }
      if (!gather) gather = freeSpot(map, roadIdx, stand.center.x, stand.center.z + 70, 6)
      // exits: corners of the standing parts
      const exits = [...stand.pts, ...sag.pts].filter((p, i) => i % 2 === 0).map((p) => {
        const d = new V2(p.x - b.cx, p.y - b.cz).normalize()
        return { x: p.x + d.x * 3, z: p.y + d.y * 3 }
      })
      out.sce = { building: b, split: s, wing, sag, stand, mound, gather, exits, campus, center: new THREE.Vector3(b.cx, 0, b.cz) }
      out.labels.push({ text: 'מכללת סמי שמעון', pos: new THREE.Vector3(b.cx, b.h + 34, b.cz), kind: 'landmark major sce' })
    }
  }

  // ---- old city: the building with the gas leak and the fire (Q5/Q6)
  {
    const b = byId(layout.osm.fire) || map.buildingAt(A.fire.x, A.fire.z, 40)
    if (b) {
      const mesh = buildingMesh(root, b, 'stone', { power: 1 })
      // the wall that faces the nearest street gets the flames
      const road = net.project(b.cx, b.cz)
      const toward = road ? new V2(road.x - b.cx, road.z - b.cz).normalize() : new V2(0, 1)
      let bestEdge = null, bd = -2
      for (let i = 0; i < b.pts.length; i++) {
        const p = b.pts[i], q = b.pts[(i + 1) % b.pts.length]
        const len = p.distanceTo(q)
        if (len < 4) continue
        const n = new V2(q.y - p.y, -(q.x - p.x)).normalize()
        const score = n.dot(toward) + len / 200
        if (score > bd) { bd = score; bestEdge = { p, q, n, len } }
      }
      const flames = []
      if (bestEdge) {
        const { p, q, n } = bestEdge
        for (const [t, hf] of [[0.25, 0.3], [0.7, 0.55], [0.45, 0.78], [0.15, 0.6], [0.85, 0.3]]) {
          flames.push(new THREE.Vector3(p.x + (q.x - p.x) * t + n.x * 0.9, b.h * hf, p.y + (q.y - p.y) * t + n.y * 0.9))
        }
      }
      flames.push(new THREE.Vector3(b.cx, b.h + 0.5, b.cz))
      const leak = bestEdge ? new THREE.Vector3((bestEdge.p.x + bestEdge.q.x) / 2 + bestEdge.n.x * 2, 0.6, (bestEdge.p.y + bestEdge.q.y) / 2 + bestEdge.n.y * 2) : new THREE.Vector3(b.cx, 0.6, b.cz)
      out.fire = { building: mesh, flames, roof: new THREE.Vector3(b.cx, b.h, b.cz), center: new THREE.Vector3(b.cx, 0, b.cz), baseColor: mesh.material.color.clone() }
      out.gas = { leak, center: leak.clone().setY(0) }
      out.labels.push({ text: b.name || 'בית הסראייה', pos: new THREE.Vector3(b.cx, b.h + 16, b.cz), kind: 'landmark' })
    }
  }

  // ---- בי״ס מצפה: cracks on the main wall, students in the yard (Q12)
  {
    const b = byId(layout.osm.school)
    const area = map.areas.find((a) => pointInPoly(A.school.x, A.school.z, a.pts)) || null
    if (b) {
      buildingMesh(root, b, 'office', { power: 1 })
      let wall = null
      for (let i = 0; i < b.pts.length; i++) {
        const p = b.pts[i], q = b.pts[(i + 1) % b.pts.length]
        const len = p.distanceTo(q)
        if (!wall || len > wall.len) wall = { p, q, len, n: new V2(q.y - p.y, -(q.x - p.x)).normalize() }
      }
      const cracks = []
      const ct = crackTexture(5)
      if (wall) {
        for (const [t, y, w] of [[0.25, 2.4, 9], [0.55, 5.2, 11], [0.8, 1.8, 8]]) {
          const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 2), new THREE.MeshBasicMaterial({ map: ct, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }))
          m.position.set(wall.p.x + (wall.q.x - wall.p.x) * t + wall.n.x * 0.12, Math.min(y + w / 4, b.h - 1), wall.p.y + (wall.q.y - wall.p.y) * t + wall.n.y * 0.12)
          m.rotation.y = Math.atan2(wall.n.x, wall.n.y)
          root.add(m)
          cracks.push(m)
        }
      }
      // yard: open ground inside the school grounds
      let yard = null
      if (area) {
        const pts = []
        for (let x = area.x0; x < area.x1; x += 4) for (let z = area.z0; z < area.z1; z += 4) {
          if (pointInPoly(x, z, area.pts) && !map.insideBuilding(x, z, 3) && roadIdx.clearance(x, z) > 2) pts.push({ x, z })
        }
        if (pts.length) {
          const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cz = pts.reduce((s, p) => s + p.z, 0) / pts.length
          const mid = pts.reduce((m, p) => (Math.hypot(p.x - cx, p.z - cz) < Math.hypot(m.x - cx, m.z - cz) ? p : m), pts[0])
          yard = { x: mid.x, z: mid.z, pts }
        }
      }
      if (!yard) { const f = freeSpot(map, roadIdx, b.cx, b.cz + 40, 5); yard = { x: f.x, z: f.z, pts: [f] } }
      const door = b.pts.reduce((m, p) => (Math.hypot(p.x - yard.x, p.y - yard.z) < Math.hypot(m.x - yard.x, m.y - yard.z) ? p : m), b.pts[0])
      out.school = { building: b, cracks, yard, door: new THREE.Vector3(door.x, 0, door.y), center: new THREE.Vector3(b.cx, 0, b.cz) }
      out.labels.push({ text: 'בי״ס מצפה', pos: new THREE.Vector3(b.cx, b.h + 14, b.cz), kind: 'landmark major' })
    }
  }

  // ---- Soroka: helipad and a red cross on the tallest hospital building
  {
    const area = map.areas.find((a) => a.kind === 'hospital' && /סורוקה/.test(a.name || ''))
    const inside = map.buildings.filter((b) => (area ? pointInPoly(b.cx, b.cz, area.pts) : Math.hypot(b.cx - A.soroka.x, b.cz - A.soroka.z) < 250))
    const tall = inside.filter((b) => b.area > 500).sort((p, q) => q.h - p.h)[0]
    if (tall) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(10, 10, 0.4, 32), new THREE.MeshStandardMaterial({ map: helipadTexture(), roughness: 0.8 }))
      const spot = { x: tall.cx, z: tall.cz }
      pad.position.set(spot.x, tall.h + 0.25, spot.z)
      pad.receiveShadow = true
      root.add(pad)
      const lights = emissiveMat(0x6dff9a, 3)
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; box(root, lights, 0.5, 0.25, 0.5, spot.x + Math.cos(a) * 10.6, tall.h + 0.3, spot.z + Math.sin(a) * 10.6, 0, { cast: false }) }
      const cg = new THREE.Group()
      box(cg, M.white, 7.5, 7.5, 0.3, 0, 0, 0, 0, { cast: false })
      box(cg, M.redSign, 6, 1.8, 0.45, 0, 2.85, 0, 0, { cast: false })
      box(cg, M.redSign, 1.8, 6, 0.45, 0, 0.75, 0, 0, { cast: false })
      cg.position.set(spot.x + 14, tall.h, spot.z + 6)
      cg.rotation.y = -0.6
      root.add(cg)
      out.soroka = { center: new THREE.Vector3(A.soroka.x, 0, A.soroka.z), helipad: pad.position.clone(), area }
    } else out.soroka = { center: new THREE.Vector3(A.soroka.x, 0, A.soroka.z), area }
  }

  // ---- תה״ר באר שבע substation (Q7)
  {
    const sub = map.places.find((p) => p.kind === 'substation' && p.pts && Math.hypot(p.x - A.substation.x, p.z - A.substation.z) < 200)
    const g = new THREE.Group(); root.add(g)
    const C = sub ? new V2(sub.x, sub.z) : new V2(A.substation.x, A.substation.z)
    let poly = sub?.pts
    if (!poly) { poly = [new V2(C.x - 45, C.y - 35), new V2(C.x + 45, C.y - 35), new V2(C.x + 45, C.y + 35), new V2(C.x - 45, C.y + 35)] }
    if (polyArea(poly) < 0) poly = poly.slice().reverse()
    groundPoly(g, poly, flatMat(0x9e988c, 4))
    fenceAlong(g, poly, 2.6)
    const axis = principalAxis(poly)
    const n = new V2(-axis.y, axis.x)
    const tops = []
    const spots = []
    for (let u = -40; u <= 40; u += 6) for (let v = -25; v <= 25; v += 6) {
      const x = C.x + axis.x * u + n.x * v, z = C.y + axis.y * u + n.y * v
      if (pointInPoly(x, z, poly) && distToPoly(x, z, poly) > 6 && !map.insideBuilding(x, z, 5)) spots.push({ x, z, u, v })
    }
    spots.sort((p, q) => Math.abs(p.v) - Math.abs(q.v))
    const placed = []
    for (const s of spots) {
      if (placed.length >= 3) break
      if (placed.some((p) => Math.hypot(p.x - s.x, p.z - s.z) < 14)) continue
      placed.push(s)
    }
    const yaw = -Math.atan2(axis.y, axis.x)
    for (const s of placed) {
      const tg = new THREE.Group()
      tg.position.set(s.x, 0, s.z)
      tg.rotation.y = yaw
      box(tg, M.concreteDark, 9, 0.8, 7, 0, 0, 0)
      box(tg, M.transformer, 6.5, 4.6, 4.4, 0, 0.8, 0)
      for (let f = -2; f <= 2; f++) box(tg, M.transformer, 0.25, 3.8, 5.6, f * 1.2, 1.1, 0)
      for (const bx of [-1.8, 0, 1.8]) cyl(tg, M.insulator, 0.24, 2.4, bx, 5.4, -1, 10)
      box(tg, M.metal, 0.35, 11, 0.35, -4, 0, -7)
      box(tg, M.metal, 0.35, 11, 0.35, 4, 0, -7)
      box(tg, M.metal, 8.4, 0.4, 0.4, 0, 10.6, -7)
      g.add(tg)
      tg.updateMatrixWorld(true)
      for (const bx of [-1.8, 0, 1.8]) tops.push(new THREE.Vector3(bx, 7.9, -1).applyMatrix4(tg.matrixWorld))
    }
    // pylons carrying lines out of the yard
    const pyl = lattice(34, 6, 1.6, [[29, 14], [33, 10]])
    const pylPos = []
    for (const [u, v] of [[-70, 0], [70, 0], [-260, 30], [270, -20]]) {
      const f = freeSpot(map, roadIdx, C.x + axis.x * u + n.x * v, C.y + axis.y * u + n.y * v, 5, 40)
      pylPos.push([f.x, f.z])
    }
    const pm = new THREE.InstancedMesh(pyl, M.metal, pylPos.length)
    const mt = new THREE.Matrix4()
    pylPos.forEach(([x, z], i) => pm.setMatrixAt(i, mt.makeRotationY(yaw).setPosition(x, 0, z)))
    pm.castShadow = true
    g.add(pm)
    const wire = new THREE.LineBasicMaterial({ color: 0x2b2f33 })
    const span = (a, b) => {
      for (const off of [-6, -3, 3, 6]) {
        const pts = []
        for (let k = 0; k <= 16; k++) {
          const t = k / 16
          pts.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t + n.x * off, 29 - Math.sin(t * Math.PI) * 4, a[1] + (b[1] - a[1]) * t + n.y * off))
        }
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wire))
      }
    }
    span(pylPos[0], pylPos[2]); span(pylPos[1], pylPos[3])
    out.substation = { center: new THREE.Vector3(C.x, 0, C.y), sparkPoints: tops.length ? tops : [new THREE.Vector3(C.x, 8, C.y)] }
    out.labels.push({ text: 'תה״ר באר שבע', pos: new THREE.Vector3(C.x, 34, C.y), kind: 'landmark' })
  }

  // ---- pumping station and water tower in רמות
  {
    const g = new THREE.Group(); root.add(g)
    const P = freeSpot(map, roadIdx, A.pump.x, A.pump.z, 22, 80)
    groundPoly(g, [new V2(P.x - 30, P.z - 22), new V2(P.x + 30, P.z - 22), new V2(P.x + 30, P.z + 22), new V2(P.x - 30, P.z + 22)], flatMat(0xa9a294, 4))
    fenceAlong(g, [new V2(P.x - 30, P.z - 22), new V2(P.x + 30, P.z - 22), new V2(P.x + 30, P.z + 22), new V2(P.x - 30, P.z + 22)], 2.2)
    cyl(g, M.tank, 9, 8.5, P.x - 12, 0, P.z - 4, 40)
    cyl(g, M.tank, 6.5, 7.5, P.x + 9, 0, P.z - 8, 36)
    const roofA = new THREE.Mesh(new THREE.ConeGeometry(9.2, 1.5, 40), M.concrete)
    roofA.position.set(P.x - 12, 9.25, P.z - 4); g.add(roofA)
    const house = { id: 9001, h: 6, cx: P.x + 16, cz: P.z + 12, pts: [new V2(P.x + 7, P.z + 7), new V2(P.x + 25, P.z + 7), new V2(P.x + 25, P.z + 17), new V2(P.x + 7, P.z + 17)] }
    buildingMesh(g, house, 'office', { power: 1, color: new THREE.Color('#d6d0c2') })
    const fan = new THREE.Group()
    fan.position.set(P.x + 16, 6.4, P.z + 12)
    for (let k = 0; k < 4; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.12, 0.55), M.darkMetal); b.rotation.y = (k * Math.PI) / 4; fan.add(b) }
    g.add(fan)
    const pumpLight = emissiveMat(0x9be7ff, 2.2)
    for (let k = 0; k < 5; k++) box(g, pumpLight, 1.6, 0.9, 0.2, P.x + 9 + k * 3.4, 3.4, P.z + 17.1, 0, { cast: false })
    out.pump = { center: new THREE.Vector3(P.x, 0, P.z), fan, light: pumpLight }
    out.labels.push({ text: 'תחנת שאיבה — רמות', pos: new THREE.Vector3(P.x, 22, P.z), kind: 'landmark' })

    const W = freeSpot(map, roadIdx, A.water.x, A.water.z, 6, 80)
    const wg = new THREE.Group(); root.add(wg)
    cyl(wg, M.concrete, 2.6, 26, W.x, 0, W.z, 20)
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(9, 4, 6, 28), M.concrete)
    tank.position.set(W.x, 29, W.z); tank.castShadow = true; wg.add(tank)
    cyl(wg, M.white, 9, 6, W.x, 32, W.z, 28)
    out.water = { center: new THREE.Vector3(W.x, 0, W.z) }
    out.labels.push({ text: 'מגדל מים — רמות', pos: new THREE.Vector3(W.x, 48, W.z), kind: 'landmark' })
  }

  // ---- city hall / 106 hotline: label, and an antenna on the nearest tall building
  {
    const H = A.hotline
    const near = map.buildings.filter((b) => b.h > 15 && Math.hypot(b.cx - H.x, b.cz - H.z) < 140).sort((p, q) => Math.hypot(p.cx - H.x, p.cz - H.z) - Math.hypot(q.cx - H.x, q.cz - H.z))[0]
    const top = near ? near.h : 30
    const base = near ? { x: near.cx, z: near.cz } : { x: H.x, z: H.z }
    const g = new THREE.Group(); root.add(g)
    cyl(g, M.metal, 0.35, 20, base.x, top, base.z, 8)
    for (const y of [7, 13, 18]) box(g, M.white, 0.5, 2, 0.9, base.x + 0.6, top + y, base.z, 0)
    const beacon = emissiveMat(0xff2a2a, 6)
    const bm = new THREE.Mesh(new THREE.SphereGeometry(0.6, 12, 8), beacon)
    bm.position.set(base.x, top + 20.4, base.z)
    g.add(bm)
    out.municipality = { center: new THREE.Vector3(H.x, 0, H.z), beacon }
    out.labels.push({ text: 'עירייה · מוקד 106', pos: new THREE.Vector3(H.x, 46, H.z), kind: 'landmark major' })
  }

  // ---- cell towers spread over the city, one near the centre (Q8)
  {
    const geo = lattice(32, 4.5, 1.3, [[28, 5]])
    out.towers = []
    const want = [[180, -120], [-900, 450], [-700, -900], [1400, -300], [2300, -1500], [600, 1300], [-1500, -600], [1700, 600]]
    for (const [x, z] of want) {
      const f = freeSpot(map, roadIdx, x, z, 5, 160)
      const g = new THREE.Group(); root.add(g)
      const m = new THREE.Mesh(geo, M.metal); m.position.set(f.x, 0, f.z); m.castShadow = true; g.add(m)
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2
        box(g, M.white, 0.7, 2.6, 0.35, f.x + Math.cos(a) * 1.4, 27.6, f.z + Math.sin(a) * 1.4, -a, { cast: false })
      }
      const mat = emissiveMat(0xff3030, 4)
      const bc = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), mat)
      bc.position.set(f.x, 32.6, f.z)
      g.add(bc)
      out.towers.push({ pos: new THREE.Vector3(f.x, 29, f.z), beacon: mat })
    }
  }

  // ---- Rager Blvd: an old wall next to the road falls across it (Q10)
  {
    const Rp = A.rager
    const near = net.directionAt(Rp.x, Rp.z, ['primary']) || net.directionAt(Rp.x, Rp.z)
    const pr = near ? new V2(near.x, near.z) : new V2(Rp.x, Rp.z)
    const dir = near ? near.dir : new V2(0, 1)
    const nrm = new V2(-dir.y, dir.x)
    // the other carriageway lies on the median side; the wall stands on the outer side
    const probe = (s) => { const p = net.project(pr.x + nrm.x * 13 * s, pr.y + nrm.y * 13 * s, ['primary']); return p && p.e !== near?.e ? p.d : Infinity }
    const outer = probe(1) < probe(-1) ? -1 : 1
    const out2 = nrm.clone().multiplyScalar(outer)
    const roadHalf = 5.25
    const base = pr.clone().addScaledVector(out2, roadHalf + 3.2)
    const wallH = 10, wallL = 24
    const g = new THREE.Group(); root.add(g)
    // a small old stone building behind the wall, if the plot is empty
    const behind = base.clone().addScaledVector(out2, 7.5)
    const yaw = Math.atan2(dir.x, dir.y)
    if (!map.insideBuilding(behind.x, behind.y, 6)) {
      const hw = wallL / 2, hd = 6.5
      const corner = (u, v) => new V2(behind.x + dir.x * u + out2.x * v, behind.y + dir.y * u + out2.y * v)
      let pts = [corner(-hw, -hd), corner(hw, -hd), corner(hw, hd), corner(-hw, hd)]
      if (polyArea(pts) < 0) pts = pts.reverse()
      buildingMesh(g, { id: 9002, h: wallH, cx: behind.x, cz: behind.y, pts }, 'stone', { power: 1 })
    }
    const pivot = new THREE.Group()
    pivot.position.set(base.x, 0, base.y)
    pivot.rotation.y = yaw
    // the wall runs along the road: local z is the road direction, it tips over about local z
    buildingMesh(pivot, { id: 9003, h: wallH, cx: 0, cz: 0, pts: [new V2(-0.35, -wallL / 2), new V2(0.35, -wallL / 2), new V2(0.35, wallL / 2), new V2(-0.35, wallL / 2)] }, 'stone', { power: 1 })
    g.add(pivot)
    // the wall's local +z axis points along dir rotated; find the sign that tips it onto the road
    const fallSign = (() => {
      pivot.rotation.set(0, yaw, 0); pivot.rotateOnAxis(new THREE.Vector3(0, 0, 1), 0.3); pivot.updateMatrixWorld(true)
      const top = new THREE.Vector3(0, wallH, 0).applyMatrix4(pivot.matrixWorld)
      pivot.rotation.set(0, yaw, 0)
      return (top.x - base.x) * out2.x + (top.z - base.y) * out2.y < 0 ? 1 : -1
    })()
    const roadMid = pr.clone().addScaledVector(out2, -1)
    const mound = new THREE.Mesh(rubbleGeometry(11, 2.2, 9), M.rubble)
    mound.position.set(roadMid.x, 0, roadMid.y)
    mound.rotation.y = yaw
    mound.scale.setScalar(0.001)
    mound.castShadow = true
    g.add(mound)
    out.rager = { pivot, yaw, fallSign, mound, wallHeight: wallH, center: new THREE.Vector3(pr.x, 0, pr.y), building: new THREE.Vector3(behind.x, 0, behind.y), outward: new THREE.Vector3(out2.x, 0, out2.y), dir: new THREE.Vector3(dir.x, 0, dir.y) }
  }

  // ---- epicentre marker at the eastern edge (the quake centre is ~15 km east)
  {
    const g = new THREE.Group(); root.add(g)
    const E = new THREE.Vector3(map.extent.x1 + 450, 0, -250)
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff5a2a).multiplyScalar(2.2), transparent: true, opacity: 0.9, depthWrite: false })
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(260, 30).rotateX(-Math.PI / 2), mat)
    shaft.position.set(E.x + 130, 1.2, E.z)
    const head = new THREE.Mesh(new THREE.CircleGeometry(60, 3).rotateX(-Math.PI / 2), mat)
    head.position.set(E.x + 300, 1.2, E.z)
    g.add(shaft, head)
    const el = document.createElement('div')
    el.className = 'zone-label quake'
    el.textContent = 'מוקד הרעידה · כ-15 ק״מ מזרחה'
    const lbl = new CSS2DObject(el)
    lbl.position.set(E.x + 200, 90, E.z)
    g.add(lbl)
    g.visible = false
    out.epicenter = { group: g, pos: E, far: new THREE.Vector3(15000, 0, -250), labelEl: el }
  }

  // ---- outlines of the campuses and the hospital
  {
    const pick = [/בן גוריון בנגב/, /סורוקה/, /סמי שמעון/]
    const names = { 0: 'אוניברסיטת בן-גוריון', 1: 'המרכז הרפואי סורוקה', 2: null }
    pick.forEach((re, i) => {
      const a = map.areas.find((x) => re.test(x.name || ''))
      if (!a) return
      const pts = a.pts.map((p) => new THREE.Vector3(p.x, 1.6, p.y))
      const color = i === 1 ? 0xff6b7d : i === 2 ? 0xffb15a : 0x7dd3fc
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color, dashSize: 9, gapSize: 6, transparent: true, opacity: 0.85 }))
      line.computeLineDistances()
      root.add(line)
      out.outlines.push(line)
      if (names[i]) out.labels.push({ text: names[i], pos: new THREE.Vector3(a.cx, 70, a.cz), kind: 'landmark major area' })
    })
  }

  // ---- neighbourhood names and a few streets
  {
    const fmt = (n) => n.replace(/^(שכונה) ([א-ת])$/, '$1 $2׳')
    for (const p of map.places) {
      if (!p.name || !['suburb', 'neighbourhood', 'quarter'].includes(p.kind)) continue
      out.labels.push({ text: fmt(p.name), pos: new THREE.Vector3(p.x, 95, p.z), kind: 'district' })
    }
    for (const [name, label] of [['שדרות יצחק רגר', 'שד׳ רגר'], ['דרך חברון', 'דרך חברון'], ['שדרות דוד טוביהו', 'שד׳ טוביהו']]) {
      const ways = map.roads.filter((r) => r.name === name)
      if (!ways.length) continue
      const longest = ways.reduce((m, r) => (lenOf(r.pts) > lenOf(m.pts) ? r : m))
      const mid = longest.pts[Math.floor(longest.pts.length / 2)]
      out.labels.push({ text: label, pos: new THREE.Vector3(mid.x, 18, mid.y), kind: 'street' })
    }
  }

  return out
}

const lenOf = (pts) => { let s = 0; for (let i = 1; i < pts.length; i++) s += pts[i].distanceTo(pts[i - 1]); return s }

// irregular low mound of rubble
export function rubbleGeometry(radius, height, seed = 1) {
  const g = new THREE.SphereGeometry(1, 22, 10, 0, Math.PI * 2, 0, Math.PI / 2)
  const p = g.attributes.position
  const r = rng(seed)
  const jit = new Map()
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const k = x.toFixed(2) + ',' + y.toFixed(2) + ',' + z.toFixed(2)
    if (!jit.has(k)) jit.set(k, 0.75 + r() * 0.5)
    const f = jit.get(k)
    p.setXYZ(i, x * radius * (0.85 + 0.3 * f), y * height * f, z * radius * 0.7 * (0.85 + 0.3 * f))
  }
  g.computeVertexNormals()
  return g
}
