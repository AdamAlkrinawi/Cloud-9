// Offline street map: when the OpenStreetMap tile server cannot be reached (no internet at the
// venue), the city is drawn from frontend/public/maps/beersheva.json instead, as canvas tiles.
// Same data, same attribution: © OpenStreetMap contributors (ODbL).
import L from 'leaflet'

// lat/lng -> Web-Mercator pixels at zoom 0 (a 256 px world), the space Leaflet tiles live in
function mercator(lat, lng) {
  const s = Math.sin((lat * Math.PI) / 180)
  return [256 * (0.5 + lng / 360), 256 * (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI))]
}

function project(flat, toLatLng) {
  const pts = new Float64Array(flat.length)
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < flat.length; i += 2) {
    const [lat, lng] = toLatLng(flat[i], flat[i + 1])
    const [x, y] = mercator(lat, lng)
    pts[i] = x; pts[i + 1] = y
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  return { pts, bb: [x0, y0, x1, y1] }
}

const vectorCache = new WeakMap()
export function vectorShapes(mapData) {
  if (vectorCache.has(mapData)) return vectorCache.get(mapData)
  const { raw, toLatLng } = mapData
  const shapes = {
    green: raw.green.map(([, flat]) => project(flat, toLatLng)),
    areas: raw.areas.filter((a) => a.kind !== 'school').map((a) => project(a.poly, toLatLng)),
    buildings: raw.buildings.map((b) => project(b[3], toLatLng)),
    roads: [0, 1, 2, 3].map((cls) => raw.roads.filter((r) => r[0] === cls).map((r) => project(r[2], toLatLng))),
  }
  vectorCache.set(mapData, shapes)
  return shapes
}

// road width in px at zoom z (class 0 = service lanes ... 3 = main roads)
const ROAD = [
  { from: 15, w: 1.6 }, { from: 13, w: 2.6 }, { from: 12, w: 3.6 }, { from: 0, w: 5 },
]
const roadWidth = (cls, z) => ROAD[cls].w * Math.pow(2, Math.max(-1.5, Math.min(2.5, (z - 14) * 0.7)))

export const VectorCity = L.GridLayer.extend({
  options: { className: 'tiles-local', updateWhenZooming: false, keepBuffer: 2, maxZoom: 20 },

  setShapes(shapes) {
    this._shapes = shapes
    if (this._map) this.redraw()
    return this
  },

  createTile(c) {
    const size = this.getTileSize()
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const tile = document.createElement('canvas')
    tile.width = size.x * dpr
    tile.height = size.y * dpr
    const ctx = tile.getContext('2d')
    ctx.scale(dpr, dpr)
    ctx.fillStyle = '#eceef1'   // light palette, matching the muted street map (src/map-mode.css)
    ctx.fillRect(0, 0, size.x, size.y)
    const v = this._shapes
    if (!v) return tile

    const s = Math.pow(2, c.z), ox = c.x * size.x, oy = c.y * size.y
    const pad = 12 / s
    const tb = [ox / s - pad, oy / s - pad, (ox + size.x) / s + pad, (oy + size.y) / s + pad]
    const hit = (bb) => bb[2] >= tb[0] && bb[0] <= tb[2] && bb[3] >= tb[1] && bb[1] <= tb[3]
    const trace = (pts, close) => {
      ctx.moveTo(pts[0] * s - ox, pts[1] * s - oy)
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i] * s - ox, pts[i + 1] * s - oy)
      if (close) ctx.closePath()
    }
    const fillAll = (list, fill, stroke, lw) => {
      ctx.beginPath()
      for (const f of list) if (hit(f.bb)) trace(f.pts, true)
      ctx.fillStyle = fill
      ctx.fill()
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke() }
    }

    fillAll(v.green, '#dde7da')
    fillAll(v.areas, 'rgba(15, 23, 42, .025)', '#d9dce1', 1)

    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const classes = [0, 1, 2, 3].filter((cls) => c.z >= ROAD[cls].from)
    for (const pass of ['casing', 'fill']) {
      for (const cls of classes) {
        const w = roadWidth(cls, c.z)
        ctx.beginPath()
        for (const r of v.roads[cls]) if (hit(r.bb)) trace(r.pts, false)
        ctx.strokeStyle = pass === 'casing' ? '#c8ccd2' : cls === 3 ? '#ffffff' : '#fafafb'
        ctx.lineWidth = pass === 'casing' ? w + 2 : w
        ctx.stroke()
      }
    }

    if (c.z >= 14) fillAll(v.buildings, '#e0e2e6', c.z >= 16 ? '#cfd2d8' : null, 0.8)
    else if (c.z >= 13) fillAll(v.buildings, '#e3e5e9')
    return tile
  },
})
