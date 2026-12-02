import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { serviceIcon, svgIcon } from './icons'

// One future of the city on a map, at minute t of the next hour (POST /plan, futures.without or futures.with):
// a neighbourhood that has lost a service by then is dark and says what it lost; a critical site is red while it is
// down and gets a green ring once a unit keeps it running; a unit drives to its site and arrives at its minute.
// Both maps of the futures view move together (sync). Nothing is computed here: it is the plan, drawn.
const OSM_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTRIBUTION = (import.meta.env.VITE_TILE_URL && import.meta.env.VITE_TILE_ATTRIBUTION)
  || '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

// what a neighbourhood lost, in one word
export function lostWord(id, name) {
  const words = [['water', 'מים'], ['power', 'חשמל'], ['hotline', '106'], ['cellular', 'סלולר'], ['public-alerts', 'התרעות'],
    ['soroka', 'סורוקה'], ['road', 'כביש'], ['traffic', 'רמזורים'], ['comms', 'תקשורת'], ['cameras', 'מצלמות'], ['telephony', 'טלפוניה']]
  const hit = words.find(([k]) => id.includes(k))
  return hit ? hit[1] : String(name || id).split(/[ —-]/)[0]
}

// what is lost where at minute t, in one future: neighbourhoods (by name) and the whole city
export function lostAt(timeline, t, restored = {}) {
  const areas = new Map(), city = new Map()
  for (const i of timeline || []) {
    if (i.restored_by || i.minute > t) continue
    const back = restored[i.service_id]
    if (back != null && t >= back) continue
    const word = lostWord(i.service_id, i.name)
    if ((i.areas || []).includes('כל העיר')) city.set(i.service_id, { word, name: i.name, residents: i.residents })
    else (i.areas || []).forEach((a) => { if (!areas.has(a)) areas.set(a, new Set()); areas.get(a).add(word) })
  }
  return { areas, city }
}

export default function FutureMap({ state, future, t, assignments = [], sync, label }) {
  const elRef = useRef(null)
  const mapRef = useRef(null)
  const layers = useRef(null)

  // ---- the map, once; it moves with the other future's map
  useEffect(() => {
    const map = L.map(elRef.current, { zoomControl: false, attributionControl: true, zoomSnap: 0.25, minZoom: 11, maxZoom: 18 })
    map.attributionControl.setPrefix(false)
    L.tileLayer(OSM_URL, { maxZoom: 19, attribution: OSM_ATTRIBUTION, className: 'tiles-osm' }).addTo(map)
    layers.current = { areas: L.layerGroup().addTo(map), sites: L.layerGroup().addTo(map), units: L.layerGroup().addTo(map) }
    const pts = [...(state.city?.areas || []), ...(state.services || []).map((s) => s.location).filter(Boolean)]
      .filter((p) => p.lat != null).map((p) => [p.lat, p.lng])
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [24, 24] })
    else if (state.city?.center) map.setView([state.city.center.lat, state.city.center.lng], 13)
    mapRef.current = map
    const follow = () => {
      if (!sync || sync.busy) return
      sync.busy = true
      for (const other of sync.maps) if (other !== map) other.setView(map.getCenter(), map.getZoom(), { animate: false })
      sync.busy = false
    }
    sync?.maps.add(map)
    map.on('move zoom', follow)
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(elRef.current)
    return () => { ro.disconnect(); sync?.maps.delete(map); map.remove(); mapRef.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- minute t of this future
  useEffect(() => {
    const g = layers.current
    if (!g || !future) return
    const restored = future.restored || {}
    const { areas } = lostAt(future.timeline, t, restored)
    g.areas.clearLayers()
    for (const a of state.city?.areas || []) {
      const lost = areas.get(a.name)
      if (!lost) continue
      const r = 380 + Math.min(420, (a.population || 0) / 60)
      L.circle([a.lat, a.lng], { radius: r, stroke: false, fill: true, fillColor: '#060a12', fillOpacity: 0.55, interactive: false }).addTo(g.areas)
      L.marker([a.lat, a.lng], {
        interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="fut-area" dir="rtl"><b>${esc(a.name)}</b><span>אין ${esc([...lost].join(', '))}</span></div>` }),
      }).addTo(g.areas)
    }

    // the critical sites: down (red), kept running by a unit (green ring), or fine
    const down = new Set(), back = new Set()
    for (const i of future.timeline || []) {
      if (i.restored_by) { if (t >= i.minute) back.add(i.service_id); continue }
      if (i.minute <= t) down.add(i.service_id)
    }
    g.sites.clearLayers()
    for (const s of state.services || []) {
      if (!s.location) continue
      const kept = back.has(s.id) || (restored[s.id] != null && t >= restored[s.id])
      const cls = kept ? 'is-kept' : down.has(s.id) ? 'is-down' : ''
      L.marker([s.location.lat, s.location.lng], {
        keyboard: false, title: s.name,
        icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="fut-site ${cls}"><span>${svgIcon(serviceIcon(s.id), 12)}</span></div>` }),
      }).bindTooltip(`<div class="tip" dir="rtl"><b>${esc(s.name)}</b><div>${kept ? 'פועל: יחידת גיבוי במקום' : down.has(s.id) ? 'מושבת' : 'פועל'}</div></div>`,
        { direction: 'top', offset: [0, -12], className: 'map-tip', opacity: 1 }).addTo(g.sites)
    }

    // each unit of the plan on its way: it arrives at its minute
    g.units.clearLayers()
    for (const a of assignments) {
      const unit = (state.resources || []).find((r) => r.id === a.unit_id)
      const site = (state.services || []).find((s) => s.id === a.service_id)?.location
      const from = unit?.position || unit?.location
      if (!site) continue
      const k = from ? Math.min(1, t / Math.max(1, a.eta_minutes)) : 1
      const at = from ? [from.lat + (site.lat - from.lat) * k, from.lng + (site.lng - from.lng) * k] : [site.lat, site.lng]
      if (from) L.polyline([[from.lat, from.lng], [site.lat, site.lng]], { color: '#1d4ed8', weight: 2.5, dashArray: '6 6', opacity: 0.75, interactive: false }).addTo(g.units)
      const there = k >= 1
      L.marker(at, {
        interactive: false, keyboard: false, zIndexOffset: 900,
        icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="fut-unit${there ? ' is-there' : ''}" dir="rtl"><i></i><span>${esc(a.unit_name)}${there ? '' : ` · ${Math.max(0, a.eta_minutes - t)} דק׳`}</span></div>` }),
      }).addTo(g.units)
    }
  }, [future, t, assignments, state.services, state.resources, state.city]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fut-map">
      <div ref={elRef} className="fut-map__canvas" dir="ltr" aria-label={label} />
    </div>
  )
}
