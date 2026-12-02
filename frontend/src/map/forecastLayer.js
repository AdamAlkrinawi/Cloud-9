import L from 'leaflet'
import { FORECAST_TOP, chainEdges, forecastItems, labelHtml, pillHtml, whenText } from './forecast'

// What the ML expects to be hit next, drawn on the map itself (state.forecast, from the cascade simulation on the
// dependency graph, ml/cascade.py). At each service: when (within_minutes, or "probably already hit"), how sure
// (confidence), and why (its chain: the service that is down, then each service that depends on the one before).
// A dashed arrow runs along that chain on the map. Nothing is computed here but the layout: every number is the
// state's.
//
// By default the soonest FORECAST_TOP services get a small pill (name · when · how sure); hovering it shows the
// why, a click opens the dependency graph. The others get a dashed dot with the same hover, and their arrows on
// hover. Rings, dots and arrows lie under every marker. A pill lies above the markers so it can be read, so it is
// placed where it covers no incident pin: beside its service, or a little farther with a thin leader line; if no
// such place exists it is not drawn (its ring stays, with the same hover).

export { FORECAST_TOP, forecastItems }
const AMBER = '#f59e0b'
// where a label may go, seen from its service: screen directions (x right, y down) and distances in pixels
const DIRS = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]
const DISTS = [12, 34, 64]
const PIN_R = 18                                  // an incident pin, with room around it

function drawEdges(map, group, edges) {
  edges.forEach(({ a, b }) => {
    L.polyline([a, b], { pane: 'fcUnder', color: AMBER, weight: 1.8, opacity: 0.75, dashArray: '6 7', interactive: false, className: 'fc-arrow' })
      .addTo(group)
    // the head, near the end, turned along the line as it looks on screen (the angle does not change with zoom)
    const pa = map.project(a, 15), pb = map.project(b, 15)
    const deg = Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI
    const at = [a[0] + (b[0] - a[0]) * 0.86, a[1] + (b[1] - a[1]) * 0.86]
    L.marker(at, {
      pane: 'fcUnder', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'fc-anchor', iconSize: [0, 0], html: `<i class="fc-head" style="transform: rotate(${deg.toFixed(1)}deg)"></i>` }),
    }).addTo(group)
  })
}

// Where a label of size w x h goes around a point p (container pixels): the place with no incident pin under it,
// then the fewest other things (earlier labels, words already on the map, other markers), then the nearest.
// null: every place covers a pin.
function chooseSpot(p, w, h, obstacles, words, taken, size) {
  let best = null
  DISTS.forEach((d, di) => DIRS.forEach(([sx, sy], order) => {
    const lx = sx < 0 ? -d - w : sx > 0 ? d : -w / 2
    const ly = sy < 0 ? -d - h : sy > 0 ? d : -h / 2
    const r = { x0: p.x + lx, y0: p.y + ly, x1: p.x + lx + w, y1: p.y + ly + h }
    let pins = 0, cost = di * 0.6 + order * 0.02
    obstacles.forEach((o) => {
      if (o.x > r.x0 - o.r && o.x < r.x1 + o.r && o.y > r.y0 - o.r && o.y < r.y1 + o.r) {
        if (o.pin) pins++
        else cost += o.cost
      }
    })
    taken.forEach((t) => { if (t.x0 < r.x1 + 6 && r.x0 < t.x1 + 6 && t.y0 < r.y1 + 6 && r.y0 < t.y1 + 6) cost += 4 })
    words.forEach((t) => { if (t.x0 < r.x1 + 3 && r.x0 < t.x1 + 3 && t.y0 < r.y1 + 3 && r.y0 < t.y1 + 3) cost += 6 })
    if (r.x0 < 4 || r.y0 < 4 || r.x1 > size.x - 4 || r.y1 > size.y - 4) cost += 2.5
    if (pins) return
    if (!best || cost < best.cost) best = { lx, ly, d, cost, r }
  }))
  if (best) taken.push(best.r)
  return best
}

// The layer. update() redraws when the forecast changes; place() lays the labels out again (after a zoom, or when
// pins come and go).
export class ForecastLayer {
  constructor(map, { onOpen } = {}) {
    this.map = map
    this.onOpen = onOpen
    map.createPane('fcUnder').style.zIndex = 420       // rings, dots, arrows: over the site zones, under every marker
    const top = map.createPane('fcLabels')
    top.style.zIndex = 640                            // labels: over the markers (to be read), under tooltips and popups
    this.under = L.layerGroup().addTo(map)
    this.hover = L.layerGroup().addTo(map)
    this.labels = L.layerGroup().addTo(map)
    this.key = null
    this.placed = []
    this.obstacles = () => []
    this.onZoom = () => this.place()
    map.on('zoomend', this.onZoom)
  }

  update(state, on, obstacles) {
    this.obstacles = obstacles
    const items = on ? forecastItems(state) : []
    const key = JSON.stringify([on, items.map((f) => [f.service_id, f.within_minutes, f.already_likely, f.confidence, f.chain])])
    if (key === this.key) return
    this.key = key
    this.byId = Object.fromEntries((state.services || []).map((s) => [s.id, s]))
    this.names = Object.fromEntries((state.services || []).map((s) => [s.id, s.name]))
    this.under.clearLayers(); this.hover.clearLayers(); this.labels.clearLayers()
    this.placed = []
    const top = items.slice(0, FORECAST_TOP), rest = items.slice(FORECAST_TOP)
    drawEdges(this.map, this.under, chainEdges(top, this.byId))
    top.forEach((f) => {
      const s = this.byId[f.service_id]
      const at = [s.location.lat, s.location.lng]
      // the ring at the service, under every marker; hover on it shows the label too (when it could not be placed)
      const ring = L.marker(at, {
        pane: 'fcUnder', keyboard: false,
        icon: L.divIcon({ className: 'fc-anchor', iconSize: [0, 0], html: `<i class="fc-ring${f.already_likely ? ' is-now' : ''}"></i>` }),
      }).addTo(this.under)
      ring.bindTooltip(labelHtml(f, this.names, true), { direction: 'top', offset: [0, -16], className: 'map-tip fc-tip', opacity: 1 })
      ring.on('click', () => this.onOpen?.())
      // the pill, above the markers, with a leader line from the service; hover: the why
      const m = L.marker(at, {
        pane: 'fcLabels', keyboard: true, alt: `${f.service_name}: ${whenText(f)}`,
        icon: L.divIcon({ className: 'fc-anchor', iconSize: [0, 0], html: `<svg class="fc-leader" width="1" height="1"><line x1="0" y1="0" x2="0" y2="0"/></svg>${pillHtml(f, this.names)}` }),
      })
      m.bindTooltip(labelHtml(f, this.names, true), { sticky: true, direction: 'top', offset: [0, -14], className: 'map-tip fc-tip', opacity: 1 })
      m.on('click', () => this.onOpen?.())
      m.addTo(this.labels)
      this.placed.push({ f, m })
    })
    rest.forEach((f) => {
      const s = this.byId[f.service_id]
      const m = L.marker([s.location.lat, s.location.lng], {
        pane: 'fcUnder', keyboard: false,
        icon: L.divIcon({ className: 'fc-anchor', iconSize: [0, 0], html: `<i class="fc-dot${f.already_likely ? ' is-now' : ''}"></i>` }),
      })
      m.bindTooltip(labelHtml(f, this.names, true), { direction: 'top', offset: [0, -10], className: 'map-tip fc-tip', opacity: 1 })
      m.on('mouseover', () => drawEdges(this.map, this.hover, chainEdges([f], this.byId)))
      m.on('mouseout', () => this.hover.clearLayers())
      m.on('click', () => this.onOpen?.())
      m.addTo(this.under)
    })
    this.place()
  }

  place() {
    if (!this.placed.length) return
    const map = this.map
    const size = map.getSize()
    const obstacles = this.obstacles().map((o) => {
      const p = map.latLngToContainerPoint(o.at)
      return { x: p.x, y: p.y, r: o.r ?? PIN_R, pin: !!o.pin, cost: o.cost ?? 1 }
    })
    // words already on the map (the names of the focused incident's services, a pin's tag): not to be covered
    const frame = map.getContainer().getBoundingClientRect()
    const words = [...map.getContainer().querySelectorAll('.svc__name, .pin__tag')]
      .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ x0: r.left - frame.left, y0: r.top - frame.top, x1: r.right - frame.left, y1: r.bottom - frame.top }))
    const taken = []
    this.placed.forEach(({ m }) => {
      const root = m.getElement()
      const box = root?.querySelector('.fc-pill')
      const line = root?.querySelector('.fc-leader line')
      if (!box) return
      const p = map.latLngToContainerPoint(m.getLatLng())
      const spot = chooseSpot(p, box.offsetWidth || 190, box.offsetHeight || 24, obstacles, words, taken, size)
      root.classList.toggle('is-hidden', !spot)
      if (!spot) return
      box.style.left = `${spot.lx}px`
      box.style.top = `${spot.ly}px`
      // the leader: from the ring's edge to the nearest point of the label
      const tx = Math.max(spot.lx, Math.min(0, spot.lx + box.offsetWidth)), ty = Math.max(spot.ly, Math.min(0, spot.ly + box.offsetHeight))
      const len = Math.hypot(tx, ty)
      const k = len > 16 ? 13 / len : 0
      if (line) {
        line.setAttribute('x1', String(tx * k)); line.setAttribute('y1', String(ty * k))
        line.setAttribute('x2', String(tx)); line.setAttribute('y2', String(ty))
        line.parentNode.classList.toggle('is-short', len <= 16)
      }
    })
  }

  remove() {
    this.map.off('zoomend', this.onZoom)
    this.under.remove(); this.hover.remove(); this.labels.remove()
  }
}
