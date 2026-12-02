// Geography + small shared helpers for the 3D simulator.
// Local metres around the city centre: x = east, z = south (north = -z), y = up.
import * as THREE from 'three'

let LAT0 = 31.2518
let LNG0 = 34.7913
let KX = 111320 * Math.cos((LAT0 * Math.PI) / 180)
const KZ = 110540

export function setCenter(c) {
  if (!c || typeof c.lat !== 'number') return
  LAT0 = c.lat
  LNG0 = c.lng
  KX = 111320 * Math.cos((LAT0 * Math.PI) / 180)
}

export const toLocal = (p) => ({ x: (p.lng - LNG0) * KX, z: -(p.lat - LAT0) * KZ })
export const toLatLng = (x, z) => ({ lat: LAT0 - z / KZ, lng: LNG0 + x / KX })
export const vec3 = (p, y = 0) => {
  const { x, z } = toLocal(p)
  return new THREE.Vector3(x, y, z)
}

// The 3D world needs fixed anchors to place what the scenes act on (the collapsing buildings, the
// substation, the pumping station ...). They are read from the scenario served by
// GET /scenarios/scenario-quake. The defaults below mirror data/scenarios/scenario-quake.json and are
// used only to lay out the 3D world when the server cannot be reached; reports are never sent from them.
const DEFAULT_ANCHORS = {
  hotline: { lat: 31.24976, lng: 34.79982 },
  soroka: { lat: 31.25822, lng: 34.80207 },
  rager: { lat: 31.25251, lng: 34.79878 },
  substation: { lat: 31.25904, lng: 34.81286 },
  pump: { lat: 31.2626, lng: 34.8112 },
  water: { lat: 31.26527, lng: 34.80832 },
  collapse: { lat: 31.25751, lng: 34.78661 },
  gas: { lat: 31.24062, lng: 34.78785 },
  fire: { lat: 31.2407, lng: 34.78791 },
  school: { lat: 31.26375, lng: 34.78873 },
  sce: { lat: 31.24996, lng: 34.78942 },
}
// OpenStreetMap buildings the scenes act on (raw.osm_building of Q2-Q4, Q5/Q6, Q13)
const DEFAULT_OSM = { collapse: 370381370, fire: 369921886, sce: 148601457 }

const DEFAULT_STATIONS = {
  'res-rescue-hfc': { type: 'search_rescue', location: { lat: 31.238, lng: 34.776 } },
  'res-fire-1': { type: 'fire_team', location: { lat: 31.247, lng: 34.796 } },
  'res-fire-2': { type: 'fire_team', location: { lat: 31.264, lng: 34.792 } },
  'res-mda-1': { type: 'ambulance', location: { lat: 31.24866, lng: 34.792 } },
  'res-mda-2': { type: 'ambulance', location: { lat: 31.2566, lng: 34.8008 } },
  'res-police-1': { type: 'security_patrol', location: { lat: 31.24447, lng: 34.79988 } },
  'res-field-1': { type: 'field_team', location: { lat: 31.25, lng: 34.785 } },
  'res-generator-d': { type: 'generator', location: { lat: 31.255, lng: 34.8 } },
}

// anchors in local metres, OSM ids, and the resources that have a location (stations)
export function buildLayout(scenario) {
  const a = { ...DEFAULT_ANCHORS }
  const svc = Object.fromEntries((scenario?.services || []).filter((s) => s.location).map((s) => [s.id, s.location]))
  const evs = Object.fromEntries((scenario?.events || []).map((e) => [e.id, e]))
  const ev = Object.fromEntries((scenario?.events || []).filter((e) => e.location).map((e) => [e.id, e.location]))
  const pick = (key, loc) => { if (loc) a[key] = loc }
  pick('hotline', svc['svc-hotline'])
  pick('soroka', svc['svc-soroka'])
  pick('rager', svc['svc-road-soroka'] || ev.Q10)
  pick('substation', svc['svc-power-sub-d'])
  pick('pump', svc['svc-water-pump-d'])
  pick('water', svc['svc-water-supply-d'])
  const avg = (ids) => {
    const pts = ids.map((i) => ev[i]).filter(Boolean)
    if (!pts.length) return null
    return { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length }
  }
  pick('collapse', avg(['Q2', 'Q3', 'Q4']))
  pick('gas', ev.Q5)
  pick('fire', ev.Q6)
  pick('school', ev.Q12)
  pick('sce', ev.Q13)
  const osmOf = (...ids) => ids.map((i) => evs[i]?.raw?.osm_building).find(Boolean)
  const osm = {
    collapse: osmOf('Q2', 'Q3', 'Q4') || DEFAULT_OSM.collapse,
    fire: osmOf('Q6', 'Q5') || DEFAULT_OSM.fire,
    sce: osmOf('Q13') || DEFAULT_OSM.sce,
  }

  const anchors = Object.fromEntries(Object.entries(a).map(([k, p]) => [k, toLocal(p)]))
  let stations = Object.entries(DEFAULT_STATIONS).map(([id, r]) => ({ id, type: r.type, ...toLocal(r.location) }))
  if (scenario?.resources?.length) {
    stations = scenario.resources.filter((r) => r.location).map((r) => ({ id: r.id, type: r.type, name: r.name, ...toLocal(r.location) }))
  }
  return { anchors, stations, osm }
}

// --- random + noise ------------------------------------------------------------------------

export function rng(seed) {
  let s = seed >>> 0
  const f = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  f.range = (a, b) => a + (b - a) * f()
  f.int = (a, b) => Math.floor(a + (b - a + 1) * f())
  f.pick = (arr) => arr[Math.floor(f() * arr.length)]
  f.chance = (p) => f() < p
  return f
}

// smooth value noise in [0,1]
export function makeNoise(seed = 1) {
  const r = rng(seed)
  const P = 256
  const vals = new Float32Array(P * P).map(() => r())
  const at = (i, j) => vals[(((j % P) + P) % P) * P + (((i % P) + P) % P)]
  const n = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const fx = x - xi, fy = y - yi
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }
  n.fbm = (x, y, oct = 4) => {
    let s = 0, amp = 0.5, f = 1, norm = 0
    for (let i = 0; i < oct; i++) { s += amp * n(x * f, y * f); norm += amp; amp *= 0.5; f *= 2.03 }
    return s / norm
  }
  return n
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
export const lerp = (a, b, t) => a + (b - a) * t
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

// Shared, quantised hash for per-object variation
export const hash = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s) }
