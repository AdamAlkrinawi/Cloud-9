import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useMapData } from '../hooks'
import { VectorCity, vectorShapes } from '../map/vectorCity'
import { LEVEL_HE, LEVEL_RANK, SOURCE, clock, eventLevel, etaText } from '../util'
import { RESOURCE_ICON, serviceIcon, svgIcon } from './icons'

// The city is the screen: the real street map (OpenStreetMap), darkened so that only danger has colour.
// Each report is a pin: red = critical, amber = high, white = the rest. The incident on the decision
// card is in focus: its pins, the building a report names, the unit the decision would send (and its
// way there), and the services the incident hits. Nothing is computed here: it is the state, drawn.

const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
const LOCAL_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)'
const HEX = { critical: '#ff4b4b', high: '#f2a33a', medium: '#c9ccd2', low: '#c9ccd2' }
const CLOSED = new Set(['resolved', 'false_alarm'])

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const km = (a, b) => {
  const k = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180)
  return Math.hypot((a.lng - b.lng) * 111.32 * k, (a.lat - b.lat) * 110.54)
}

// what the floating card and rail cover, so a framed place is never hidden under them
function padding(wide) {
  if (!wide) return { paddingTopLeft: [40, 40], paddingBottomRight: [40, 40] }
  return { paddingTopLeft: [80, 150], paddingBottomRight: [452 + 16 + 80, 150] }
}

function tipFor(e, lvl) {
  return `<div class="tip" dir="rtl"><b>${esc(e.id)} · ${Math.round(e.risk?.score ?? 0)} ${LEVEL_HE[lvl]}</b>`
    + `<div>${esc(e.title)}</div><span>${esc(SOURCE[e.source] || e.source)} · ${clock(e.timestamp)}${e.location?.area ? ` · ${esc(e.location.area)}` : ''}</span></div>`
}

export default function MapCanvas({ state, incident, unitId, fresh, wide, onPick }) {
  const elRef = useRef(null)
  const mapRef = useRef(null)
  const layers = useRef(null)
  const pins = useRef(new Map())
  const pick = useRef(onPick)
  pick.current = onPick
  const framed = useRef(null)
  const lastFresh = useRef(null)
  const [ready, setReady] = useState(false)
  const [tilesFailed, setTilesFailed] = useState(false)

  const events = state.events || []
  const mapData = useMapData(state.city?.map || (tilesFailed || events.some((e) => e.raw?.osm_building) ? 'maps/beersheva.json' : null))

  // ---------------------------------------------------------------- the map, once
  useEffect(() => {
    const c = state.city?.center || { lat: 31.2518, lng: 34.7913 }
    const map = L.map(elRef.current, { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 110, minZoom: 10, maxZoom: 19 })
      .setView([c.lat, c.lng], 14)
    map.attributionControl.setPrefix(false)
    map.attributionControl.setPosition('bottomleft')
    const osm = L.tileLayer(OSM_URL, { maxZoom: 19, attribution: OSM_ATTRIBUTION, className: 'tiles-osm' }).addTo(map)
    let loaded = 0, failed = 0
    osm.on('tileload', () => { loaded++ })
    osm.on('tileerror', () => { failed++; if (!loaded && failed >= 3) setTilesFailed(true) })
    const timer = setTimeout(() => { if (!loaded) setTilesFailed(true) }, 9000)
    if (navigator.onLine === false) setTilesFailed(true)
    layers.current = {
      osm,
      local: new VectorCity({ attribution: LOCAL_ATTRIBUTION }),
      footprints: L.layerGroup().addTo(map),
      route: L.layerGroup().addTo(map),
      services: L.layerGroup().addTo(map),
      unit: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map),
    }
    mapRef.current = map
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(elRef.current)
    setReady(true)
    return () => { clearTimeout(timer); ro.disconnect(); map.remove(); mapRef.current = null; layers.current = null; pins.current = new Map() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- no internet: the city from the local file
  useEffect(() => {
    const map = mapRef.current, g = layers.current
    if (!map || !g || !tilesFailed) return
    map.removeLayer(g.osm)
    g.local.addTo(map)
    if (mapData) g.local.setShapes(vectorShapes(mapData))
  }, [tilesFailed, mapData, ready])

  // ---------------------------------------------------------------- frame the whole city when the scenario changes
  const fitCity = () => {
    const map = mapRef.current
    if (!map) return
    const pts = [...(state.services || []), ...(state.resources || []), ...events].filter((x) => x.location).map((x) => [x.location.lat, x.location.lng])
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { ...padding(wide), maxZoom: 15, animate: false })
    else if (state.city?.center) map.setView([state.city.center.lat, state.city.center.lng], 14, { animate: false })
  }
  useEffect(() => {
    if (!mapRef.current || framed.current === state.scenario_id) return
    framed.current = state.scenario_id
    fitCity()
  }, [state.scenario_id, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- draw
  useEffect(() => {
    const map = mapRef.current, g = layers.current
    if (!map || !g) return
    const byId = Object.fromEntries(events.map((e) => [e.id, e]))
    const focus = incident ? new Set(incident.event_ids) : null
    const lead = incident ? byId[incident.lead_event_id] : null

    // ---- pins
    const seen = new Set()
    const located = events.filter((e) => e.location)
    located.forEach((e) => {
      seen.add(e.id)
      const lvl = eventLevel(e)
      let pin = pins.current.get(e.id)
      if (!pin) {
        const icon = L.divIcon({ className: 'pin-anchor', iconSize: [0, 0], html: '<div class="pin"><i class="pin__ring"></i><b class="pin__dot"></b><span class="pin__tag" dir="rtl"></span></div>' })
        const m = L.marker([e.location.lat, e.location.lng], { icon, riseOnHover: true, keyboard: true })
        m.bindTooltip('', { direction: 'top', offset: [0, -14], className: 'map-tip', opacity: 1 })
        m.on('click', () => pick.current?.(e.id))
        m.addTo(g.pins)
        pin = { m, tip: null, lat: e.location.lat, lng: e.location.lng }
        pins.current.set(e.id, pin)
      }
      const root = pin.m.getElement()?.firstChild
      if (root) {
        Object.keys(LEVEL_HE).forEach((k) => root.classList.toggle(`pin--${k}`, k === lvl))
        root.classList.toggle('is-focus', !!focus?.has(e.id))
        root.classList.toggle('is-dim', (!!focus && !focus.has(e.id)) || CLOSED.has(e.status))
        root.classList.toggle('is-lead', !!lead && lead.id === e.id)
        root.classList.toggle('is-unverified', (e.confidence?.flags || []).length > 0)
        if (lead && lead.id === e.id) root.querySelector('.pin__tag').textContent = `${e.id} · ${Math.round(e.risk?.score ?? 0)}`
      }
      const z = (focus?.has(e.id) ? 4000 : 0) + LEVEL_RANK[lvl] * 1000 + Math.round(e.risk?.score || 0)
      pin.m.setZIndexOffset(z)
      const tip = tipFor(e, lvl)
      if (pin.tip !== tip) { pin.m.setTooltipContent(tip); pin.tip = tip }
      if (pin.lat !== e.location.lat || pin.lng !== e.location.lng) {
        pin.m.setLatLng([e.location.lat, e.location.lng]); pin.lat = e.location.lat; pin.lng = e.location.lng
      }
    })
    for (const [id, pin] of pins.current) if (!seen.has(id)) { g.pins.removeLayer(pin.m); pins.current.delete(id) }

    // ---- a report just arrived: it bursts
    if (fresh && fresh.key !== lastFresh.current) {
      lastFresh.current = fresh.key
      if (!reducedMotion()) {
        fresh.ids.forEach((id) => {
          const root = pins.current.get(id)?.m.getElement()?.firstChild
          if (!root) return
          root.classList.remove('is-new'); void root.offsetWidth; root.classList.add('is-new')
          setTimeout(() => root.classList.remove('is-new'), 3700)
        })
      }
    }

    // ---- the buildings reports name (raw.osm_building): the worst report's colour; the focus stays bright
    g.footprints.clearLayers()
    if (mapData) {
      const best = new Map()
      events.forEach((e) => {
        const id = e.raw?.osm_building
        if (!id || CLOSED.has(e.status)) return
        const prev = best.get(id)
        if (!prev || LEVEL_RANK[eventLevel(e)] > LEVEL_RANK[eventLevel(prev)]) best.set(id, e)
      })
      best.forEach((e, id) => {
        const ring = mapData.building(id)
        if (!ring) return
        const lvl = eventLevel(e)
        const dim = !!focus && !focus.has(e.id)
        L.polygon(ring, { color: HEX[lvl], weight: 2, fillColor: HEX[lvl], fillOpacity: dim ? 0.15 : 0.42, opacity: dim ? 0.3 : 0.95 })
          .bindTooltip(`<div class="tip" dir="rtl"><b>${esc(mapData.buildingName(id) || e.raw?.site || 'הבניין מהדיווח')}</b><span>${esc(e.id)}: ${esc(e.title)}</span></div>`, { sticky: true, className: 'map-tip', opacity: 1 })
          .on('click', () => pick.current?.(e.id))
          .addTo(g.footprints)
      })
    }

    // ---- the unit the decision sends, and its way to the incident
    g.unit.clearLayers(); g.route.clearLayers()
    const unit = unitId ? (state.resources || []).find((r) => r.id === unitId) : null
    if (unit?.location) {
      L.marker([unit.location.lat, unit.location.lng], {
        interactive: false, keyboard: false, zIndexOffset: 9000,
        icon: L.divIcon({ className: 'unit-anchor', iconSize: [0, 0], html: `<div class="unit"><span class="unit__box">${svgIcon(RESOURCE_ICON[unit.type] || 'dot', 16)}</span><span class="unit__name" dir="rtl">${esc(unit.name)}</span></div>` }),
      }).addTo(g.unit)
      if (lead?.location) {
        const ll = [[unit.location.lat, unit.location.lng], [lead.location.lat, lead.location.lng]]
        L.polyline(ll, { color: '#0d0e10', weight: 7, opacity: 0.6, interactive: false }).addTo(g.route)
        L.polyline(ll, { color: '#f3f4f6', weight: 2.5, dashArray: '6 6', interactive: false, className: 'route' }).addTo(g.route)
      }
    }

    // ---- the services this incident hits now, or is expected to hit
    g.services.clearLayers()
    if (focus) {
      const fc = Object.fromEntries((state.forecast || []).filter((f) => f.event_ids.some((x) => focus.has(x))).map((f) => [f.service_id, f]))
      ;(state.services || []).filter((s) => s.location && ((s.event_ids || []).some((x) => focus.has(x)) || fc[s.id])).forEach((s) => {
        const f = fc[s.id]
        const when = (s.event_ids || []).some((x) => focus.has(x)) ? 'נפגע' : etaText(f)
        L.marker([s.location.lat, s.location.lng], {
          interactive: false, keyboard: false, zIndexOffset: 8000,
          icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="svc"><span class="svc__box">${svgIcon(serviceIcon(s.id), 14)}</span><span class="svc__name" dir="rtl">${esc(s.name)} · <b>${esc(when)}</b></span></div>` }),
        }).addTo(g.services)
      })
    }
  }, [state, incident, unitId, fresh, mapData, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- fly to the incident on the card
  useEffect(() => {
    const map = mapRef.current
    if (!map || !incident) return undefined
    const pts = incident.event_ids.map((id) => events.find((e) => e.id === id)).filter((e) => e?.location).map((e) => e.location)
    if (!pts.length) { fitCity(); return undefined }      // a city-wide report (the quake itself, a network): the whole city
    const unit = unitId ? (state.resources || []).find((r) => r.id === unitId) : null
    if (unit?.location && km(unit.location, pts[0]) < 4) pts.push(unit.location)
    const t = setTimeout(() => {
      map.invalidateSize()
      const b = L.latLngBounds(pts.map((p) => [p.lat, p.lng]))
      const opts = { ...padding(wide), maxZoom: 16.25 }
      if (reducedMotion()) map.fitBounds(b, { ...opts, animate: false })
      else map.flyToBounds(b, { ...opts, duration: 0.9 })
    }, 80)
    return () => clearTimeout(t)
  }, [incident?.id, unitId, wide]) // eslint-disable-line react-hooks/exhaustive-deps

  const unplaced = events.filter((e) => !e.location)
  return (
    <div className="map">
      <div ref={elRef} style={{ position: 'absolute', inset: 0 }} dir="ltr" />
      <div className="map__chips">
        <div className="legend glass" aria-label="מקרא">
          <span><i className="dot dot--critical" /> קריטי</span>
          <span><i className="dot dot--high" /> גבוה</span>
          <span><i className="dot" /> אחר</span>
        </div>
        <button type="button" className="mapchip glass" onClick={fitCity}>כל העיר</button>
        {unplaced.length > 0 && (
          <div className="mapchip glass">
            {unplaced.length === 1 ? 'דיווח אחד' : `${unplaced.length} דיווחים`} בלי מיקום:
            {unplaced.slice(0, 4).map((e) => <button type="button" key={e.id} onClick={() => onPick(e.id)}>{e.id}</button>)}
          </div>
        )}
        {tilesFailed && <div className="mapchip glass">אין חיבור לשרת המפות: מפה מקומית</div>}
      </div>
    </div>
  )
}
