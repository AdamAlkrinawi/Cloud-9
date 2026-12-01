// Landmarks at the scenario's places: Soroka, the substation and water system of שכונה ד׳, the
// municipality (106 hotline), cell towers, the school and collapsing building in שכונה ג׳, the old
// city buildings, the wall on Rager Blvd and the emergency stations of every resource.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { Zone, mergeSimple } from './city.js'
import { facadeMaterial, M } from './materials.js'
import { helipadTexture, courtTexture, crackTexture, fenceTexture } from './textures.js'
import { rng } from './geo.js'

export const OLD_ANG = 0.21
const Y = new THREE.Vector3(0, 1, 0)

export function planLandmarks(layout) {
  const { anchors: A, stations } = layout
  const RX = A.rager.x + 5
  const zones = [], access = [], roads = [], extraPalms = [], extraCars = []
  const so = A.soroka
  const C = { x: so.x + 45, z: so.z - 5 }
  zones.push(new Zone(C.x, C.z, 165, 150, 0, 'soroka'))
  const erZ = C.z + 95
  roads.push({ pts: [[RX, erZ], [C.x - 150, erZ]], width: 10, name: 'soroka-er' })
  zones.push(new Zone(A.substation.x, A.substation.z, 48, 36, 0, 'substation'))
  roads.push({ pts: [[A.substation.x, -1180], [A.substation.x, A.substation.z - 40]], width: 9, name: 'substation-gate' })
  zones.push(new Zone(A.pump.x, A.pump.z, 40, 30, 0, 'pump'))
  roads.push({ pts: [[A.pump.x + 30, -1180], [A.pump.x + 30, A.pump.z + 6]], width: 8, name: 'pump-gate' })
  zones.push(new Zone(A.water.x, A.water.z, 22, 22, 0, 'water'))
  access.push({ x: A.water.x, z: A.water.z + 24, name: 'water' })
  zones.push(new Zone(A.hotline.x, A.hotline.z, 46, 36, 0, 'municipality'))
  access.push({ x: A.hotline.x, z: A.hotline.z + 40, name: 'municipality', maxGap: 22 })
  zones.push(new Zone(A.collapse.x, A.collapse.z, 32, 22, 0, 'collapse'))
  access.push({ x: A.collapse.x + 8, z: A.collapse.z + 26, name: 'collapse', maxGap: 10 })
  zones.push(new Zone(A.fire.x, A.fire.z, 10, 9, -OLD_ANG, 'fire'))
  zones.push(new Zone(A.gas.x, A.gas.z, 8, 8, -OLD_ANG, 'gas'))
  access.push({ x: A.fire.x, z: A.fire.z + 12, name: 'fire', maxGap: 32 })
  access.push({ x: A.gas.x, z: A.gas.z + 11, name: 'gas', maxGap: 32 })
  zones.push(new Zone(A.school.x, A.school.z, 62, 50, 0, 'school'))
  access.push({ x: A.school.x + 10, z: A.school.z + 54, name: 'school', maxGap: 12 })
  const wall = { x: RX - 17 - 4.5 - 7, z: A.rager.z }
  zones.push(new Zone(wall.x, wall.z, 8, 13, 0, 'rager-wall'))
  for (const s of stations) {
    zones.push(new Zone(s.x, s.z, 12, 9, 0, 'station:' + s.id))
    access.push({ x: s.x, z: s.z + 11, name: s.id, maxGap: 14 })
  }
  const towers = [[-820, -760], [420, -1020], [1250, 180], [2420, -900], [-1300, 520], [950, 1200], [230, -480]].map(([x, z]) => ({ x, z }))
  for (const t of towers) zones.push(new Zone(t.x, t.z, 6, 6, 0, 'tower'))
  // Soroka gardens and parking
  const R = rng(31)
  for (let k = 0; k < 40; k++) extraPalms.push({ x: C.x + R.range(-150, 150), z: C.z + R.range(115, 145), s: R.range(0.9, 1.2) })
  for (let k = 0; k < 16; k++) extraPalms.push({ x: A.hotline.x + R.range(-40, 40), z: A.hotline.z + R.range(14, 32), s: R.range(0.8, 1.05) })
  for (let row = 0; row < 4; row++) for (let k = 0; k < 16; k++) {
    if (R() < 0.25) continue
    extraCars.push({ x: C.x + 70 + k * 5.2, z: C.z + 60 + row * 13, heading: row % 2 ? 0 : Math.PI })
  }
  return { zones, access, roads, extraPalms, extraCars, towers, soroka: { C, erZ }, wall, RX }
}

// --- helpers ---------------------------------------------------------------------------------

const unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)

function box(parent, mat, w, h, d, x, y, z, yaw = 0, { cast = true, receive = true } = {}) {
  const m = new THREE.Mesh(unit, mat)
  m.scale.set(w, h, d)
  m.position.set(x, y, z)
  m.rotation.y = yaw
  m.castShadow = cast
  m.receiveShadow = receive
  parent.add(m)
  return m
}

const facadeMats = new Map()
function facade(style, color, floorRow = 0) {
  const k = style + color + ':' + floorRow
  if (!facadeMats.has(k)) {
    const m = facadeMaterial(style, { color })
    m.userData.u.uUvOff.value.set(0.125 * ((floorRow * 3) % 8), 0.125 * (floorRow % 8))
    facadeMats.set(k, m)
  }
  return facadeMats.get(k)
}

function facadeBox(parent, style, color, w, h, d, x, z, yaw = 0, y = 0) {
  return box(parent, facade(style, color), w, h, d, x, y, z, yaw)
}

function cyl(parent, mat, r, h, x, y, z, seg = 16, { cast = true } = {}) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat)
  m.position.set(x, y + h / 2, z)
  m.castShadow = cast
  m.receiveShadow = true
  parent.add(m)
  return m
}

function lattice(height, baseW, topW, arms = []) {
  const parts = []
  const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  for (const [sx, sz] of legs) {
    const b = new THREE.Vector3((sx * baseW) / 2, 0, (sz * baseW) / 2)
    const t = new THREE.Vector3((sx * topW) / 2, height, (sz * topW) / 2)
    parts.push(beam(b, t, 0.28))
  }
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

function beam(a, b, t) {
  const len = a.distanceTo(b)
  const g = new THREE.BoxGeometry(t, len, t)
  g.translate(0, len / 2, 0)
  const q = new THREE.Quaternion().setFromUnitVectors(Y, new THREE.Vector3().subVectors(b, a).normalize())
  g.applyQuaternion(q)
  g.translate(a.x, a.y, a.z)
  return g
}

function fence(parent, cx, cz, hw, hd, h = 2.4, gap = null) {
  const tex = fenceTexture()
  const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.6 })
  const side = (x, z, len, rot) => {
    const g = new THREE.PlaneGeometry(len, h)
    const t = tex.clone()
    t.repeat.set(len / 4, 1)
    t.needsUpdate = true
    const m = new THREE.Mesh(g, mat.clone())
    m.material.map = t
    m.position.set(x, h / 2, z)
    m.rotation.y = rot
    m.castShadow = true
    parent.add(m)
  }
  side(cx, cz - hd, hw * 2, 0)
  if (gap) { side(cx - hw / 2 - gap / 4, cz + hd, hw - gap / 2, 0); side(cx + hw / 2 + gap / 4, cz + hd, hw - gap / 2, 0) } else side(cx, cz + hd, hw * 2, 0)
  side(cx - hw, cz, hd * 2, Math.PI / 2)
  side(cx + hw, cz, hd * 2, Math.PI / 2)
}

function heaters(parent, x, y, z, n, span) {
  for (let i = 0; i < n; i++) {
    const px = x - span / 2 + ((i + 0.5) / n) * span
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 1.7, 10).rotateZ(Math.PI / 2), M.heaterTank)
    t.position.set(px, y + 0.55, z)
    parent.add(t)
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.06, 1.15).rotateX(0.6), M.solar)
    p.position.set(px, y + 0.45, z + 1.2)
    parent.add(p)
  }
}

function emissiveMat(color, intensity = 1) {
  return new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: intensity, roughness: 0.5 })
}

// --- build ---------------------------------------------------------------------------------

export function buildLandmarks(plan, lmPlan, layout, scene) {
  const { anchors: A, stations } = layout
  const root = new THREE.Group()
  root.name = 'landmarks'
  scene.add(root)
  const out = { labels: [] }

  // ---- Soroka medical centre
  {
    const g = new THREE.Group(); root.add(g)
    const { C, erZ } = lmPlan.soroka
    const pave = box(g, M.concrete, 320, 0.12, 290, C.x, 0.02, C.z, 0, { cast: false })
    pave.material = new THREE.MeshStandardMaterial({ color: 0xa39d8f, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 })
    const lawnMat = new THREE.MeshStandardMaterial({ color: 0x748a4a, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    for (const [dx, dz, w, d] of [[-60, -95, 70, 34], [95, -10, 60, 30], [-20, 60, 110, 22], [-125, -40, 30, 90], [110, 125, 120, 14]]) {
      box(g, lawnMat, w, 0.1, d, C.x + dx, 0.05, C.z + dz, 0, { cast: false })
    }
    facadeBox(g, 'modern', '#f1eee8', 150, 7 * 3.25 + 1.2, 24, C.x + 20, C.z - 55)
    facadeBox(g, 'modern', '#ece8e0', 150, 6 * 3.25 + 1.2, 24, C.x + 20, C.z + 22)
    facadeBox(g, 'tower', '#dfe4e8', 34, 9 * 3.7 + 1.2, 54, C.x + 20, C.z - 16)
    facadeBox(g, 'office', '#e9e5dc', 60, 4 * 3.8 + 1.2, 40, C.x + 120, C.z - 95)
    facadeBox(g, 'modern', '#f3f0ea', 46, 3 * 3.25 + 1.2, 28, C.x - 118, erZ - 2)
    // ER canopy toward Rager
    box(g, M.white, 16, 0.5, 26, C.x - 150, 4.6, erZ - 2)
    for (const dz of [-11, 11]) box(g, M.metal, 0.4, 4.6, 0.4, C.x - 157, 0, erZ - 2 + dz)
    // red cross signs
    const cross = (x, y, z, s, yaw) => {
      const cg = new THREE.Group()
      box(cg, M.white, s * 1.25, s * 1.25, 0.3, 0, -s * 0.62, 0, 0, { cast: false })
      box(cg, M.redSign, s, s * 0.3, 0.45, 0, -s * 0.15, 0, 0, { cast: false })
      box(cg, M.redSign, s * 0.3, s, 0.45, 0, -s * 0.5, 0, 0, { cast: false })
      cg.position.set(x, y, z)
      cg.rotation.y = yaw
      g.add(cg)
    }
    cross(C.x - 141.5, 9.5, erZ - 2, 4.5, Math.PI / 2)
    cross(C.x - 55.5, 20, C.z - 55, 6, Math.PI / 2)
    // helipad on the tower roof
    const roofY = 9 * 3.7 + 1.2
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 0.4, 32), new THREE.MeshStandardMaterial({ map: helipadTexture(), roughness: 0.8 }))
    pad.position.set(C.x + 20, roofY + 0.2, C.z - 16)
    pad.receiveShadow = true
    g.add(pad)
    const padLights = emissiveMat(0x6dff9a, 3)
    for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; box(g, padLights, 0.5, 0.25, 0.5, C.x + 20 + Math.cos(a) * 11.6, roofY + 0.3, C.z - 16 + Math.sin(a) * 11.6, 0, { cast: false }) }
    // parking lot surface
    const lot = box(g, M.asphalt, 92, 0.1, 58, C.x + 110, 0.04, C.z + 80, 0, { cast: false })
    lot.material = new THREE.MeshStandardMaterial({ color: 0x55565a, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    out.soroka = {
      center: new THREE.Vector3(C.x, 0, C.z),
      er: new THREE.Vector3(C.x - 150, 0, erZ),
      erRoadStart: new THREE.Vector3(lmPlan.RX, 0, erZ),
      helipad: new THREE.Vector3(C.x + 20, roofY, C.z - 16),
    }
    out.labels.push({ text: 'המרכז הרפואי סורוקה', pos: new THREE.Vector3(C.x + 20, roofY + 14, C.z - 16), kind: 'landmark major' })
  }

  // ---- power substation (שכונה ד׳)
  {
    const g = new THREE.Group(); root.add(g)
    const T = A.substation
    const yard = box(g, M.gravel, 96, 0.15, 72, T.x, 0.02, T.z, 0, { cast: false })
    yard.material = new THREE.MeshStandardMaterial({ color: 0x9e988c, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    fence(g, T.x, T.z, 48, 36, 2.6)
    const tops = []
    for (const dx of [-26, 0, 26]) {
      const x = T.x + dx, z = T.z + 6
      box(g, M.concreteDark, 9, 0.8, 7, x, 0, z)
      box(g, M.transformer, 6.5, 4.6, 4.4, x, 0.8, z)
      for (let f = -2; f <= 2; f++) box(g, M.transformer, 0.25, 3.8, 5.6, x + f * 1.2, 1.1, z, 0)
      for (const bx of [-1.8, 0, 1.8]) {
        cyl(g, M.insulator, 0.24, 2.4, x + bx, 5.4, z - 1, 10)
        tops.push(new THREE.Vector3(x + bx, 7.9, z - 1))
      }
      // gantry
      box(g, M.metal, 0.35, 11, 0.35, x - 4, 0, z - 9)
      box(g, M.metal, 0.35, 11, 0.35, x + 4, 0, z - 9)
      box(g, M.metal, 8.4, 0.4, 0.4, x, 10.6, z - 9)
    }
    facadeBox(g, 'office', '#d9d4c8', 18, 5, 10, T.x + 32, T.z + 24)
    // pylons with lines leaving the yard
    const pyl = lattice(36, 6, 1.6, [[30, 14], [35, 10]])
    const pylPos = [[T.x - 40, T.z - 28], [T.x + 40, T.z - 28], [T.x - 230, T.z - 70], [T.x + 240, T.z - 40], [T.x - 430, T.z - 110]]
    const pylMesh = new THREE.InstancedMesh(pyl, M.metal, pylPos.length)
    const mt = new THREE.Matrix4()
    pylPos.forEach(([x, z], i) => pylMesh.setMatrixAt(i, mt.makeTranslation(x, 0, z)))
    pylMesh.castShadow = true
    g.add(pylMesh)
    const wire = new THREE.LineBasicMaterial({ color: 0x2b2f33 })
    const span = (a, b, y) => {
      for (const off of [-7, -3.5, 3.5, 7]) {
        const pts = []
        for (let k = 0; k <= 16; k++) {
          const t = k / 16
          pts.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t + off, y - Math.sin(t * Math.PI) * 4, a[1] + (b[1] - a[1]) * t))
        }
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wire))
      }
    }
    span(pylPos[0], pylPos[2], 30); span(pylPos[2], pylPos[4], 30); span(pylPos[1], pylPos[3], 30)
    out.substation = { center: new THREE.Vector3(T.x, 0, T.z), sparkPoints: tops }
    out.labels.push({ text: 'תחנת משנה — שכונה ד׳', pos: new THREE.Vector3(T.x, 30, T.z), kind: 'landmark' })
  }

  // ---- pumping station + water tower
  {
    const g = new THREE.Group(); root.add(g)
    const P = A.pump
    const yard = box(g, M.gravel, 80, 0.12, 60, P.x, 0.02, P.z, 0, { cast: false })
    yard.material = new THREE.MeshStandardMaterial({ color: 0xa9a294, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    fence(g, P.x, P.z, 40, 30, 2.2)
    cyl(g, M.tank, 10, 9, P.x - 16, 0, P.z - 6, 40)
    cyl(g, M.tank, 7.5, 8, P.x + 9, 0, P.z - 12, 36)
    const roofA = new THREE.Mesh(new THREE.ConeGeometry(10.2, 1.6, 40), M.concrete); roofA.position.set(P.x - 16, 9.8, P.z - 6); g.add(roofA)
    facadeBox(g, 'office', '#d6d0c2', 18, 6, 10, P.x + 20, P.z + 14)
    const pipeMat = M.metal
    for (const [x0, z0, x1, z1] of [[P.x - 6, P.z - 2, P.x + 11, P.z + 12], [P.x + 9, P.z - 4, P.x + 18, P.z + 9]]) {
      const len = Math.hypot(x1 - x0, z1 - z0)
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, len, 10), pipeMat)
      p.rotation.z = Math.PI / 2
      p.rotation.y = -Math.atan2(z1 - z0, x1 - x0)
      p.position.set((x0 + x1) / 2, 1.2, (z0 + z1) / 2)
      g.add(p)
    }
    // ventilation fan on the pump house: spins while there is power
    const fan = new THREE.Group()
    fan.position.set(P.x + 20, 6.4, P.z + 14)
    for (let k = 0; k < 4; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.12, 0.55), M.darkMetal); b.rotation.y = (k * Math.PI) / 4; fan.add(b) }
    g.add(fan)
    const pumpLight = emissiveMat(0x9be7ff, 2.2)
    for (let k = 0; k < 5; k++) box(g, pumpLight, 1.6, 0.9, 0.2, P.x + 13 + k * 3.4, 3.4, P.z + 19.1, 0, { cast: false })
    out.pump = { center: new THREE.Vector3(P.x, 0, P.z), fan, light: pumpLight }
    out.labels.push({ text: 'תחנת שאיבה', pos: new THREE.Vector3(P.x, 22, P.z), kind: 'landmark' })

    const W = A.water
    const wg = new THREE.Group(); root.add(wg)
    cyl(wg, M.concrete, 2.6, 26, W.x, 0, W.z, 20)
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(9, 4, 6, 28), M.concrete)
    tank.position.set(W.x, 29, W.z); tank.castShadow = true; wg.add(tank)
    cyl(wg, M.white, 9, 6, W.x, 32, W.z, 28)
    out.water = { center: new THREE.Vector3(W.x, 0, W.z) }
    out.labels.push({ text: 'מגדל מים — שכונה ד׳', pos: new THREE.Vector3(W.x, 48, W.z), kind: 'landmark' })
  }

  // ---- municipality / 106 hotline
  {
    const g = new THREE.Group(); root.add(g)
    const H = A.hotline
    const plaza = box(g, M.concrete, 92, 0.1, 72, H.x, 0.03, H.z, 0, { cast: false })
    plaza.material = new THREE.MeshStandardMaterial({ color: 0xd8d0c0, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    facadeBox(g, 'tower', '#e3ded4', 44, 10 * 3.7 + 1.2, 24, H.x, H.z - 10)
    const top = 10 * 3.7 + 1.2
    cyl(g, M.metal, 0.35, 22, H.x + 12, top, H.z - 10, 8)
    for (const y of [8, 14, 19]) box(g, M.white, 0.5, 2, 0.9, H.x + 12.6, top + y, H.z - 10, 0)
    const beacon = emissiveMat(0xff2a2a, 6)
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.6, 12, 8), beacon)
    b.position.set(H.x + 12, top + 22.4, H.z - 10)
    g.add(b)
    out.municipality = { center: new THREE.Vector3(H.x, 0, H.z), beacon, antennaTop: new THREE.Vector3(H.x + 12, top + 22, H.z - 10) }
    out.labels.push({ text: 'עירייה · מוקד 106', pos: new THREE.Vector3(H.x, top + 32, H.z - 10), kind: 'landmark major' })
  }

  // ---- cell towers
  {
    const geo = lattice(32, 4.5, 1.3, [[28, 5]])
    out.towers = []
    for (const t of lmPlan.towers) {
      const g = new THREE.Group(); root.add(g)
      const m = new THREE.Mesh(geo, M.metal); m.position.set(t.x, 0, t.z); m.castShadow = true; g.add(m)
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2
        const p = box(g, M.white, 0.7, 2.6, 0.35, t.x + Math.cos(a) * 1.4, 27.6, t.z + Math.sin(a) * 1.4, -a)
        p.castShadow = false
      }
      const mat = emissiveMat(0xff3030, 4)
      const bc = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), mat)
      bc.position.set(t.x, 32.6, t.z)
      g.add(bc)
      out.towers.push({ pos: new THREE.Vector3(t.x, 29, t.z), beacon: mat })
    }
  }

  // ---- the apartment building that partially collapses (Q2-Q4)
  {
    const g = new THREE.Group(); root.add(g)
    const K = A.collapse
    g.position.set(K.x, 0, K.z)
    const halves = { west: [], east: [] }
    const FL = 3.2, N = 4
    for (const [side, cx] of [['west', -9], ['east', 9]]) {
      for (let f = 0; f < N; f++) {
        const part = new THREE.Group()
        part.position.set(cx, f * FL, 0)
        box(part, facade('shikun', '#e6d6b8', f + 1), 18, FL, 12, 0, 0, 0)
        box(part, M.concrete, 18.3, 0.32, 12.3, 0, FL - 0.16, 0)
        g.add(part)
        halves[side].push({ part, home: part.position.clone(), rot: new THREE.Euler() })
      }
      const roof = new THREE.Group()
      roof.position.set(cx, N * FL, 0)
      box(roof, M.concrete, 18.2, 1.0, 12.2, 0, 0, 0)
      heaters(roof, 0, 1, 3.6, 4, 14)
      g.add(roof)
      halves[side].push({ part: roof, home: roof.position.clone(), rot: new THREE.Euler() })
    }
    // rubble mound that grows when the east half pancakes
    const mound = new THREE.Mesh(rubbleGeometry(16, 4.2, 5), M.rubble)
    mound.position.set(10, 0, 0)
    mound.scale.setScalar(0.001)
    mound.castShadow = true; mound.receiveShadow = true
    g.add(mound)
    out.collapse = { group: g, halves, mound, center: new THREE.Vector3(K.x, 0, K.z), east: new THREE.Vector3(K.x + 9, 0, K.z), FL }
    out.labels.push({ text: 'שכונה ג׳', pos: new THREE.Vector3(K.x - 120, 60, K.z - 160), kind: 'district' })
  }

  // ---- old city: gas leak and fire buildings
  {
    const g = new THREE.Group(); root.add(g)
    const F = A.fire, G = A.gas
    const fireB = facadeBox(g, 'stone', '#d8bf95', 16, 3 * 3.6 + 1.2, 14, F.x, F.z, -OLD_ANG)
    fireB.material = facadeMaterial('stone', { color: '#d8bf95' })
    const gasB = facadeBox(g, 'stone', '#e0cca8', 14, 2 * 3.6 + 1.2, 12, G.x, G.z, -OLD_ANG)
    // restaurant awning on the gas building
    const aw = box(g, new THREE.MeshStandardMaterial({ color: 0xb8322e, roughness: 0.8 }), 12, 0.25, 2.4, 0, 3.4, 0, -OLD_ANG)
    const dir = new THREE.Vector3(Math.sin(-OLD_ANG), 0, Math.cos(-OLD_ANG))
    aw.position.set(G.x + dir.x * 7, 3.4, G.z + dir.z * 7)
    const c = Math.cos(-OLD_ANG), s = Math.sin(-OLD_ANG)
    const local = (P, lx, y, lz) => new THREE.Vector3(P.x + lx * c + lz * s, y, P.z - lx * s + lz * c)
    out.fire = {
      building: fireB,
      flames: [local(F, -4, 4.5, 7.4), local(F, 3.5, 8.2, 7.4), local(F, -1, 11.6, 0), local(F, 5, 11.6, -3), local(F, -6, 8.2, 7.4)],
      roof: local(F, 0, 12.2, 0),
      center: new THREE.Vector3(F.x, 0, F.z),
    }
    out.gas = { building: gasB, leak: local(G, -3, 0.6, 6.4), center: new THREE.Vector3(G.x, 0, G.z) }
    out.labels.push({ text: 'העיר העתיקה', pos: new THREE.Vector3(F.x + 60, 40, F.z - 40), kind: 'district' })
  }

  // ---- school in שכונה ג׳ (Q12)
  {
    const g = new THREE.Group(); root.add(g)
    const S = A.school
    const lot = box(g, M.concrete, 122, 0.1, 98, S.x, 0.03, S.z, 0, { cast: false })
    lot.material = new THREE.MeshStandardMaterial({ color: 0xcfc6b4, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
    const wingA = facadeBox(g, 'modern', '#efe2c8', 70, 3 * 3.25 + 1.2, 15, S.x - 10, S.z - 34)
    facadeBox(g, 'modern', '#efe2c8', 15, 3 * 3.25 + 1.2, 46, S.x - 52, S.z + 4)
    const court = new THREE.Mesh(new THREE.PlaneGeometry(44, 22), new THREE.MeshStandardMaterial({ map: courtTexture(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }))
    court.rotation.x = -Math.PI / 2
    court.position.set(S.x + 22, 0.06, S.z + 22)
    court.receiveShadow = true
    g.add(court)
    fence(g, S.x, S.z, 61, 49, 2, 10)
    // cracks (hidden until Q12)
    const cracks = []
    const ct = crackTexture(5)
    for (const [dx, y, w] of [[-28, 3.4, 16], [-2, 6.2, 18], [18, 2.2, 14]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 2), new THREE.MeshBasicMaterial({ map: ct, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }))
      m.position.set(S.x - 10 + dx, y + w / 4, S.z - 34 + 7.56)
      g.add(m)
      cracks.push(m)
    }
    for (let k = 0; k < 8; k++) extraTree(g, S.x + 58 - k * 14, S.z + 44)
    out.school = {
      center: new THREE.Vector3(S.x, 0, S.z),
      door: new THREE.Vector3(S.x - 10, 0, S.z - 25),
      yard: { x: S.x + 16, z: S.z + 18, hw: 34, hd: 20 },
      cracks, wingA,
    }
    out.labels.push({ text: 'בית ספר', pos: new THREE.Vector3(S.x, 26, S.z - 34), kind: 'landmark major' })
  }

  // ---- old building on Rager Blvd whose wall falls onto the road (Q10)
  {
    const g = new THREE.Group(); root.add(g)
    const Wp = lmPlan.wall
    const h = 3 * 3.6 + 1.2
    facadeBox(g, 'stone', '#cdb28a', 13, h, 24, Wp.x - 0.5, Wp.z)
    const pivot = new THREE.Group()
    pivot.position.set(Wp.x + 6.2, 0, Wp.z)
    const wallMesh = box(pivot, facade('stone', '#c9ab80', 3), 0.7, h, 24, 0.35, 0, 0)
    wallMesh.material = facadeMaterial('stone', { color: '#c9ab80' })
    g.add(pivot)
    const mound = new THREE.Mesh(rubbleGeometry(13, 2.1, 9), M.rubble)
    mound.position.set(lmPlan.RX + 6, 0, Wp.z + 2)
    mound.scale.setScalar(0.001)
    mound.castShadow = true
    g.add(mound)
    out.rager = { pivot, mound, wallHeight: h, center: new THREE.Vector3(lmPlan.RX, 0, Wp.z), building: new THREE.Vector3(Wp.x, 0, Wp.z) }
    out.labels.push({ text: 'שד׳ רגר', pos: new THREE.Vector3(lmPlan.RX, 24, Wp.z + 320), kind: 'district' })
  }

  // ---- emergency stations (resources with a location)
  {
    out.stations = {}
    const STYLE = {
      fire_team: { wall: '#e3d4b8', door: 0xb3261e, label: 'כבאות' },
      ambulance: { wall: '#f4f2ee', door: 0xd32f2f, label: 'מד״א' },
      security_patrol: { wall: '#e8ecf0', door: 0x1f4e9c, label: 'משטרה' },
      search_rescue: { wall: '#b8b48f', door: 0xd9822b, label: 'פיקוד העורף' },
      field_team: { wall: '#d8d2c2', door: 0xd6a21e, label: 'תשתיות' },
      generator: { wall: '#d4cfc2', door: 0xd6a21e, label: 'גנרטורים' },
    }
    for (const s of stations) {
      const st = STYLE[s.type] || STYLE.field_team
      const g = new THREE.Group(); root.add(g)
      facadeBox(g, 'office', st.wall, 22, 7.5, 15, s.x, s.z)
      const doorMat = new THREE.MeshStandardMaterial({ color: st.door, roughness: 0.6 })
      for (let k = -1; k <= 1; k++) box(g, doorMat, 5, 4.2, 0.3, s.x + k * 6.6, 0, s.z + 7.55, 0, { cast: false })
      const ap = box(g, M.asphalt, 24, 0.08, 9, s.x, 0.03, s.z + 12, 0, { cast: false })
      ap.material = new THREE.MeshStandardMaterial({ color: 0x5a5a5c, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
      out.stations[s.id] = { pos: new THREE.Vector3(s.x, 0, s.z), type: s.type, label: st.label }
    }
  }

  // ---- epicentre marker at the eastern edge (the quake centre is ~15 km east)
  {
    const g = new THREE.Group(); root.add(g)
    const E = new THREE.Vector3(3900, 0, -250)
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

  // district labels
  out.labels.push({ text: 'שכונה ד׳', pos: new THREE.Vector3(A.substation.x + 260, 70, A.substation.z - 120), kind: 'district' })
  out.labels.push({ text: 'מרכז העיר', pos: new THREE.Vector3(60, 80, 160), kind: 'district' })
  return out
}

let schoolTreeMat
function extraTree(parent, x, z) {
  const t = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 3, 6).translate(0, 1.5, 0), M.trunk)
  t.position.set(x, 0, z); parent.add(t)
  if (!schoolTreeMat) { schoolTreeMat = M.tree.clone(); schoolTreeMat.color.set(0x5b7a3a) }
  const c = new THREE.Mesh(new THREE.IcosahedronGeometry(2.8, 1), schoolTreeMat)
  c.position.set(x, 4.6, z); c.scale.y = 0.8; c.castShadow = true; parent.add(c)
}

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
