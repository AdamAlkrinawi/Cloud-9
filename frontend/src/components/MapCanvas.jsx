import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { API } from '../api'
import { useMapData } from '../hooks'
import { FORECAST_TOP, ForecastLayer, forecastItems } from '../map/forecastLayer'
import { shortName } from '../map/forecast'
import { spotsOf } from '../map/spots'
import { Glider, ahead } from '../map/smooth'
import { VectorCity, vectorShapes } from '../map/vectorCity'
import {
  FLAG, KIND, LEVEL_HE, LEVEL_RANK, PHASE, RESOURCE_STATUS, RESOURCE_TYPE, SCOPE, SOURCE, STALE_AFTER_S, clock, eventLevel, etaText,
  incidentTitle, isFree, positionAge, shortUnit, taskOfUnit, thousands,
} from '../util'
import { Icon, RESOURCE_ICON, categoryIcon, serviceIcon, svgIcon } from './icons'
import '../map-fx.css'

// The city is the screen: the real street map (OpenStreetMap) in a muted light style, so that only danger
// has strong colour. Each report is a pin with its category picture and risk score: red = critical,
// orange = high, grey = the rest. Every unit is on the map too, in blue: at its base, on its way (moving
// along the streets of its route, minutes left), reported there (waiting for the commander), or at the scene
// working. The incident on the decision card is in focus: its pins, the building a report names, the services
// it hits. What the ML expects to be hit next is on the map too: when, how sure, and why (map/forecastLayer.js).
// Nothing is computed here: it is the state, drawn. A unit moves smoothly between the positions its tracker
// reported, never past the newest one (map/smooth.js).

// A light basemap with a key (e.g. CARTO Positron, Stadia) can be plugged in without code changes:
//   VITE_TILE_URL=https://.../{z}/{x}/{y}.png  VITE_TILE_ATTRIBUTION='© ...'
// Without it: the OpenStreetMap tiles (Hebrew street names), muted to a light grey look in console.css.
const CUSTOM_TILES = import.meta.env.VITE_TILE_URL
const OSM_URL = CUSTOM_TILES || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTRIBUTION = (CUSTOM_TILES && import.meta.env.VITE_TILE_ATTRIBUTION)
  || '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
const LOCAL_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)'
const HEX = { critical: '#dc2626', high: '#ea7a0c', medium: '#64748b', low: '#94a3b8' }
const UNIT_BLUE = '#1d4ed8'
const CLOSED = new Set(['resolved', 'false_alarm'])
export const LEVELS = ['critical', 'high', 'medium', 'low']
const TOP_LABELS = 3            // only the most critical incidents carry a name on the map (and the open one)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const km = (a, b) => {
  const k = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180)
  return Math.hypot((a.lng - b.lng) * 111.32 * k, (a.lat - b.lat) * 110.54)
}

// what the floating card and rail cover, so a framed place is never hidden under them
function padding(wide, fullMap) {
  // full map mode: the compact list floats on the right (RTL start); keep framed places clear of it
  if (fullMap) return { paddingTopLeft: [80, 70], paddingBottomRight: [wide ? 330 : 60, 70] }
  // the open incident is in the side column now, beside the map (not over it): only keep the place off the edges
  return wide ? { paddingTopLeft: [70, 90], paddingBottomRight: [70, 70] } : { paddingTopLeft: [40, 40], paddingBottomRight: [40, 40] }
}

const short = (t, n = 34) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t)

// A pin in words: what was reported, how dangerous the ML scores it, any doubt the checks raised, where it came from
function tipFor(e, lvl) {
  const doubt = (e.confidence?.flags || []).map((f) => FLAG[f]?.he).filter(Boolean)
  return `<div class="tip" dir="rtl"><b>${esc(e.title)}</b>`
    + `<div>${LEVEL_HE[lvl]} · ציון סיכון <b class="num">${Math.round(e.risk?.score ?? 0)}</b>/100</div>`
    + (doubt.length ? `<div class="tip__doubt">? ${esc(doubt.join(' · '))}</div>` : '')
    + `<span>${e.raw?.manual ? 'דיווח ידני · ' : ''}${esc(SOURCE[e.source] || e.source)} · ${clock(e.timestamp)}${e.location?.area ? ` · ${esc(e.location.area)}` : ''} · ${esc(e.id)}</span>`
    + (e.incident_id ? '<small>לחיצה: פתיחת האירוע</small>' : '') + '</div>'
}

// A marker that stands for several reports of one incident at one place: the incident, how dangerous, and the reports
function spotTip(state, spot, lvl) {
  const e = spot.lead
  if (spot.events.length === 1) return tipFor(e, lvl)
  const inc = (state.incidents || []).find((i) => i.id === e.incident_id)
  const list = spot.events.slice(0, 4).map((x) => `<li>${esc(x.title)}<span> · ${esc(SOURCE[x.source] || x.source)} ${clock(x.timestamp)}</span></li>`).join('')
  return `<div class="tip" dir="rtl"><b>${esc(inc ? incidentTitle(state, inc) : e.title)}</b>`
    + `<div>${LEVEL_HE[lvl]} · ציון סיכון <b class="num">${Math.round(e.risk?.score ?? 0)}</b>/100</div>`
    + `<div class="tip__many">${spot.events.length} דיווחים על אותו אירוע באותו מקום: ה-ML חיבר אותם לאירוע אחד</div>`
    + `<ul class="tip__list">${list}</ul>${spot.events.length > 4 ? `<span>ועוד ${spot.events.length - 4} דיווחים</span>` : ''}`
    + '<small>לחיצה: פתיחת האירוע</small></div>'
}

// A unit in words: what it is doing now, where to, and for which task
function unitTip(r, task) {
  const f = task?.field?.unit_id === r.id ? task.field : null
  const to = f?.to?.name ? ` אל ${esc(f.to.name)}` : ''
  const base = typeof r.base === 'string' ? r.base : r.base?.name
  const doing = !f ? (task ? 'שויכה למשימה, עוד לא יצאה' : isFree(r) ? `פנויה${base ? `, בבסיס ${esc(base)}` : ''}` : esc(RESOURCE_STATUS[r.status]?.he || r.status))
    : f.phase === 'dispatched' ? `נשלחה${to}, עוד לא אישרה בקשר`
      : f.phase === 'en_route' ? `בדרך${to}${f.eta_left_minutes != null ? ` · עוד כ-${f.eta_left_minutes} דק׳` : ''}`
        : f.phase === 'arrived' ? `דיווחה שהגיעה${to} · מחכה לאישור שלך`
          : f.phase === 'on_scene' ? `במקום${to}, עובדת` : esc(PHASE[f.phase]?.he || f.phase)
  return `<div class="tip" dir="rtl"><b>${esc(shortUnit(r.name))}</b><div>${doing}</div>`
    + `<span>${esc(RESOURCE_TYPE[r.type] || r.type)}${task ? ` · ${esc(task.title)}` : ''}</span>`
    + (task?.event_ids?.length ? '<small>לחיצה: פתיחת האירוע</small>' : '') + '</div>'
}

// A unit is drawn where it last reported its position (resources[].position), or at its base if it never did.
// Between two fixes the marker moves along its route to the newer one (map/smooth.js): display smoothing that
// never goes past the newest fix.
function placeUnit(u, offset) {
  const { r, field } = u
  const phase = field?.phase || 'idle'
  u.route = (phase === 'dispatched' || phase === 'en_route') && field?.route?.length > 1 ? field.route : null
  if (r.position) {
    // a new fix from the tracker: move to it (only a new fix moves the marker)
    if (u.fixMs !== r.position.ms) {
      u.fixMs = r.position.ms
      u.at = null
      u.glider.to({ lat: r.position.lat, lng: r.position.lng, ms: r.position.ms }, u.route, reducedMotion())
    }
  } else {
    // never reported a position: at its base (or, for a unit with no base, at its destination)
    const at = r.location ? [r.location.lat, r.location.lng] : field?.to ? [field.to.lat, field.to.lng] : null
    if (!at) return
    const key = at.join(',')
    if (u.at !== key || u.fixMs != null) { u.glider.place(at); u.at = key; u.fixMs = null }
  }
  if (!u.glider.raf) {                    // standing still: the route ahead from where it stands (moving: every frame)
    const here = u.glider.shown()
    u.line.setLatLngs(u.route && here ? ahead(u.route, here) : [])
  }
  const small = u.m.getElement()?.querySelector('.unit__tag small')
  if (small) {
    const age = positionAge(r, offset)
    const old = (phase === 'en_route' || phase === 'dispatched') && age != null && age > STALE_AFTER_S ? ` · מיקום מלפני ${Math.round(age)} ש׳` : ''
    small.textContent = (phase === 'en_route'
      ? (field.eta_left_minutes != null ? `בדרך · ~${field.eta_left_minutes} דק׳` : 'בדרך')
      : PHASE[phase]?.short || '') + old
  }
}

export default function MapCanvas({
  state, incident, unitId, fresh, wide, onPick, clockOffset = 0,
  fullMap = false, onToggleFull, levels = LEVELS, onToggleLevel, flyKey = 0, drawerOpen = false,
  pickMode = false, onMapPick, draftLocation = null, graphOpen = false, onGraph = null, unitFocus = null, serviceFocus = null,
  domain = 'map', onDomain = null, cyberCount = 0, autoPick = false,
}) {
  // manual report: while picking, a click on the map sets the place (a temporary marker, not a report yet)
  const mapPick = useRef(null)
  mapPick.current = pickMode ? onMapPick : null
  const draft = useRef(null)
  const elRef = useRef(null)
  const mapRef = useRef(null)
  const layers = useRef(null)
  const pins = useRef(new Map())
  const units = useRef(new Map())
  const offset = useRef(clockOffset)
  offset.current = clockOffset
  const pick = useRef(onPick)
  pick.current = onPick
  const framed = useRef(null)
  const lastFresh = useRef(null)
  const forecast = useRef(null)
  const openGraph = useRef(null)
  openGraph.current = () => { if (!graphOpen) onGraph?.() }      // a forecast label opens the dependency graph
  const [ready, setReady] = useState(false)
  const [tilesFailed, setTilesFailed] = useState(false)
  const [forecastOn, setForecastOn] = useState(true)
  const [keyOpen, setKeyOpen] = useState(false)          // "מה רואים במפה": what every mark on the map means
  // the simulated 3D world ("תלת-ממד"): the simulator itself, inside the map; once opened it stays, so the world goes
  // on while the 2D map is in front. It looks where the dashboard looks, and a report clicked in 3D opens here.
  const world3d = domain === 'world'
  // the open incident's card: closable (it comes back for the next incident, or from its chip); in 3D it starts closed
  const [cardClosedFor, setCardClosedFor] = useState(null)
  const [card3d, setCard3d] = useState(false)
  const [worldOn, setWorldOn] = useState(world3d)
  const [worldUp, setWorldUp] = useState(false)
  useEffect(() => { if (world3d) setWorldOn(true) }, [world3d])
  const frame = useRef(null)
  const worldReady = useRef(false)
  const worldSrc = useMemo(() => {
    const q = new URLSearchParams({ embed: '1' })
    // the same server as the dashboard (the simulator's default is this host's port 8000)
    if (API !== `http://${location.hostname || 'localhost'}:8000`) q.set('api', API)
    return `/simulator.html?${q}`
  }, [])
  // auto: the card moved to a new most-urgent incident by itself (no click); the world then leaves a camera the user drives
  const lookAt = (p, auto = false) => {
    if (p && frame.current?.contentWindow && worldReady.current) {
      frame.current.contentWindow.postMessage({ source: 'cloud9-console', type: 'focus', lat: p.lat, lng: p.lng, auto }, location.origin)
    }
  }
  const focusPoint = () => {
    if (!incident) return null
    const at = incident.event_ids.map((id) => events.find((e) => e.id === id)).find((e) => e?.location)
    return at?.location || null
  }
  useEffect(() => {
    const k = (e) => {
      if (e.origin !== location.origin || e.data?.source !== 'cloud9-sim') return
      if (e.data.type === 'ready') { worldReady.current = true; setWorldUp(true); lookAt(focusPoint(), true) }
      if (e.data.type === 'pick' && e.data.eventId) pick.current?.(e.data.eventId)
    }
    window.addEventListener('message', k)
    return () => window.removeEventListener('message', k)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const flown = useRef({ flyKey, world3d })
  useEffect(() => {
    const explicit = flown.current.flyKey !== flyKey || !flown.current.world3d
    flown.current = { flyKey, world3d }
    if (world3d) lookAt(focusPoint(), !explicit && autoPick)
  }, [incident?.id, flyKey, world3d]) // eslint-disable-line react-hooks/exhaustive-deps
  // a unit picked from the list of field teams: in 3D the camera follows it
  useEffect(() => {
    if (!world3d || !unitFocus?.id || !worldUp || !frame.current?.contentWindow) return
    frame.current.contentWindow.postMessage({ source: 'cloud9-console', type: 'follow', unitId: unitFocus.id }, location.origin)
  }, [unitFocus?.key]) // eslint-disable-line react-hooks/exhaustive-deps
  // the incident on the card and the unit its decision would send: bright in the 3D world too, as on this map
  useEffect(() => {
    if (!worldUp || !frame.current?.contentWindow) return
    frame.current.contentWindow.postMessage({ source: 'cloud9-console', type: 'select', incidentId: incident?.id || null, unitId: unitId || null }, location.origin)
  }, [incident?.id, unitId, worldUp])
  const [mlFeed, setMlFeed] = useState([])               // what the ML just did, newest first (from the state as it arrives)
  const feedKey = useRef(0)
  const timers = useRef([])
  const calls = useRef([])                               // the ML callouts on the map now: two at most, oldest gives way
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const say = (items) => setMlFeed((f) => [...items.map((x) => ({ ...x, key: ++feedKey.current })), ...f].slice(0, 4))
  useEffect(() => {
    if (!keyOpen) return undefined
    const k = (e) => { if (e.key === 'Escape') setKeyOpen(false) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [keyOpen])

  const events = state.events || []
  const mapData = useMapData(state.city?.map || (tilesFailed || events.some((e) => e.raw?.osm_building) ? 'maps/beersheva.json' : null))

  // ---------------------------------------------------------------- the map, once
  useEffect(() => {
    const c = state.city?.center || { lat: 31.2518, lng: 34.7913 }
    const map = L.map(elRef.current, { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 110, minZoom: 10, maxZoom: 19 })
      .setView([c.lat, c.lng], 14)
    map.attributionControl.setPrefix(false)
    map.attributionControl.setPosition('bottomleft')
    L.control.zoom({ position: 'topleft', zoomInTitle: 'התקרבות', zoomOutTitle: 'התרחקות' }).addTo(map)
    map.on('click', (e) => mapPick.current?.({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }))
    const osm = L.tileLayer(OSM_URL, { maxZoom: 19, attribution: OSM_ATTRIBUTION, className: CUSTOM_TILES ? 'tiles-custom' : 'tiles-osm' }).addTo(map)
    let loaded = 0, failed = 0
    osm.on('tileload', () => { loaded++; setTilesFailed(false) })        // slow, not gone: back to the street map
    osm.on('tileerror', () => { failed++; if (!loaded && failed >= 3) setTilesFailed(true) })
    const timer = setTimeout(() => { if (!loaded) setTilesFailed(true) }, 9000)
    if (navigator.onLine === false) setTilesFailed(true)
    layers.current = {
      osm,
      local: new VectorCity({ attribution: LOCAL_ATTRIBUTION }),
      footprints: L.layerGroup().addTo(map),
      sites: L.layerGroup().addTo(map),      // critical sites and their dashed sensitive zones, always
      dark: L.layerGroup().addTo(map),       // the neighbourhoods a site's failure would reach, while its card is open
      near: L.layerGroup().addTo(map),       // a report close to a critical site: a dashed line and the distance
      links: L.layerGroup().addTo(map),
      route: L.layerGroup().addTo(map),
      routes: L.layerGroup().addTo(map),
      services: L.layerGroup().addTo(map),
      units: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map),
      ml: L.layerGroup().addTo(map),         // what the ML just did with a new report: a callout, and the link it drew
    }
    forecast.current = new ForecastLayer(map, { onOpen: () => openGraph.current?.() })
    mapRef.current = map
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(elRef.current)
    setReady(true)
    // only to age the "position from N seconds ago" note; positions themselves come with the state
    const tick = setInterval(() => { for (const u of units.current.values()) if (u.field) placeUnit(u, offset.current) }, 5000)
    return () => {
      clearTimeout(timer); clearInterval(tick); ro.disconnect()
      for (const u of units.current.values()) u.glider?.stop()
      forecast.current?.remove(); map.remove()
      mapRef.current = null; layers.current = null; forecast.current = null; pins.current = new Map(); units.current = new Map()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- the map changed size (mode switch)
  // Same map instance in both modes, so zoom, position and markers stay; only its box changes.
  // The ResizeObserver catches most of it; these make sure no tile is left half-drawn after the grid moves.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return undefined
    // pan: true keeps the centre where it was (pan: false would keep the top-left corner and shift the view)
    const timers = [0, 120, 320].map((ms) => setTimeout(() => map.invalidateSize({ pan: true }), ms))
    return () => timers.forEach(clearTimeout)
  }, [fullMap, ready])

  // ---------------------------------------------------------------- the place picked for a manual report (temporary)
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!draftLocation) {
      if (draft.current) { map.removeLayer(draft.current); draft.current = null }
      return
    }
    const ll = [draftLocation.lat, draftLocation.lng]
    if (!draft.current) {
      draft.current = L.marker(ll, {
        interactive: false, keyboard: false, zIndexOffset: 9000,
        icon: L.divIcon({ className: 'draft-anchor', iconSize: [0, 0], html: '<div class="draftpin"><i></i><b></b><span dir="rtl">מיקום הדיווח החדש</span></div>' }),
      }).addTo(map)
    } else draft.current.setLatLng(ll)
    if (!map.getBounds().pad(-0.1).contains(ll)) map.panTo(ll)
  }, [draftLocation?.lat, draftLocation?.lng, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- no internet: the city from the local file
  useEffect(() => {
    const map = mapRef.current, g = layers.current
    if (!map || !g) return
    // the local map goes on top while the street tiles fail; the tile layer stays, so it can recover
    if (tilesFailed) {
      g.local.addTo(map)
      if (mapData) g.local.setShapes(vectorShapes(mapData))
    } else if (map.hasLayer(g.local)) map.removeLayer(g.local)
  }, [tilesFailed, mapData, ready])

  // ---------------------------------------------------------------- frame the whole city when the scenario changes
  const fitCity = () => {
    const map = mapRef.current
    if (!map) return
    const pts = [...(state.services || []), ...(state.resources || []), ...events].filter((x) => x.location).map((x) => [x.location.lat, x.location.lng])
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { ...padding(wide, fullMap), maxZoom: 15, animate: false })
    else if (state.city?.center) map.setView([state.city.center.lat, state.city.center.lng], 14, { animate: false })
  }
  // the "סייבר" tab draws only the cyber domain: frame what it touches (or the city), and again when going back
  const firstDomain = useRef(true)
  useEffect(() => {
    if (firstDomain.current) { firstDomain.current = false; return }
    if (domain !== 'world') fitCity()
  }, [domain]) // eslint-disable-line react-hooks/exhaustive-deps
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
    // reports whose incident has a unit at the scene, working: "בביצוע" on the map
    const handled = new Set((state.tasks || []).filter((t) => t.status === 'in_progress' && t.field?.phase === 'on_scene')
      .flatMap((t) => (state.incidents.find((i) => i.event_ids.some((x) => t.event_ids.includes(x)))?.event_ids || t.event_ids)))
    const lead = incident ? byId[incident.lead_event_id] : null
    // the most critical open incidents carry their name on the map, on their most dangerous report with a place
    const named = new Map()
    ;(state.incidents || [])
      .filter((i) => (i.score || 0) >= 75 && i.event_ids.some((id) => byId[id] && !CLOSED.has(byId[id].status)))
      .sort((a, b) => b.score - a.score).slice(0, TOP_LABELS)
      .concat(incident ? [incident] : [])
      .forEach((i) => {
        const at = i.event_ids.map((id) => byId[id]).filter((e) => e?.location && !CLOSED.has(e.status))
          .sort((a, b) => (b.risk?.score || 0) - (a.risk?.score || 0))[0]
        if (at && ![...named.values()].includes(i)) named.set(at.id, i)
      })

    // ---- one marker per incident and place: reports the ML joined into one incident, within MERGE_M of each other,
    // are one pin (the most dangerous report's) with ×N for how many reports it stands for. Closed reports leave the map.
    const { spots, spotOf } = spotsOf(events.filter((x) => !CLOSED.has(x.status)))     // the same grouping as the 3D world
    const namedSpot = new Map([...named].map(([id, inc]) => [spotOf.get(id)?.key, inc]))

    // ---- pins: important reports big with their risk ring, the rest small dots
    const seen = new Set()
    spots.forEach((spot) => {
      const e = spot.lead
      const lvl = eventLevel(e)
      seen.add(spot.key)
      let pin = pins.current.get(spot.key)
      if (!pin) {
        const icon = L.divIcon({
          className: 'pin-anchor', iconSize: [0, 0],
          html: `<div class="pin"><i class="pin__ring"></i>`
            + '<svg class="pin__gauge" viewBox="0 0 40 40" aria-hidden="true"><circle class="pin__track" cx="20" cy="20" r="17"/>'
            + '<circle class="pin__arc" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="0 100"/></svg>'
            + `<b class="pin__dot">${svgIcon(categoryIcon(e.category), 13)}</b>`
            + '<span class="pin__count num" dir="ltr"></span><span class="pin__score num"></span><span class="pin__tag" dir="rtl"></span></div>',
        })
        const m = L.marker([e.location.lat, e.location.lng], { icon, riseOnHover: true, keyboard: true })
        m.bindTooltip('', { direction: 'top', offset: [0, -14], className: 'map-tip', opacity: 1 })
        const made = { m, tip: null, lat: e.location.lat, lng: e.location.lng, lead: e.id, cat: e.category }
        m.on('click', () => pick.current?.(made.lead))
        m.addTo(g.pins)
        pin = made
        pins.current.set(spot.key, pin)
      }
      pin.lead = e.id
      const root = pin.m.getElement()?.firstChild
      const inFocus = !!focus && spot.events.some((x) => focus.has(x.id))
      if (root) {
        if (pin.cat !== e.category) { root.querySelector('.pin__dot').innerHTML = svgIcon(categoryIcon(e.category), 13); pin.cat = e.category }
        Object.keys(LEVEL_HE).forEach((k) => root.classList.toggle(`pin--${k}`, k === lvl))
        root.classList.toggle('is-focus', inFocus)
        root.classList.toggle('is-dim', !!focus && !inFocus)
        root.classList.toggle('is-lead', !!lead && spot.events.some((x) => x.id === lead.id))
        root.classList.toggle('is-unverified', spot.events.every((x) => (x.confidence?.flags || []).length > 0))
        root.classList.toggle('is-handled', spot.events.some((x) => handled.has(x.id)))
        root.classList.toggle('is-filtered', !levels.includes(lvl))
        const tier = namedSpot.has(spot.key) ? 1 : lvl === 'critical' || lvl === 'high' || inFocus ? 2 : 3
        ;[1, 2, 3].forEach((t) => root.classList.toggle(`pin--t${t}`, t === tier))
        const score = Math.round(e.risk?.score ?? 0)
        const arc = root.querySelector('.pin__arc')
        if (arc && arc.getAttribute('stroke-dasharray') !== `${score} 100`) arc.setAttribute('stroke-dasharray', `${score} 100`)
        const count = spot.events.length > 1 ? `×${spot.events.length}` : ''
        const countEl = root.querySelector('.pin__count')
        if (countEl.textContent !== count) countEl.textContent = count
        const inc = namedSpot.get(spot.key)
        const tag = inc ? `${short(incidentTitle(state, inc), 28)}${incident && inc.id === incident.id ? ` · סיכון ${score}/100` : ''}` : ''
        const tagEl = root.querySelector('.pin__tag')
        if (tagEl.textContent !== tag) tagEl.textContent = tag
      }
      const z = (namedSpot.has(spot.key) ? 6000 : 0) + (inFocus ? 4000 : 0) + LEVEL_RANK[lvl] * 1000 + Math.round(e.risk?.score || 0)
      pin.m.setZIndexOffset(z)
      const tip = spotTip(state, spot, lvl)
      if (pin.tip !== tip) { pin.m.setTooltipContent(tip); pin.tip = tip }
      if (pin.lat !== e.location.lat || pin.lng !== e.location.lng) {
        pin.m.setLatLng([e.location.lat, e.location.lng]); pin.lat = e.location.lat; pin.lng = e.location.lng
      }
    })
    for (const [key, pin] of pins.current) if (!seen.has(key)) { g.pins.removeLayer(pin.m); pins.current.delete(key) }

    // ---- a report just arrived: its marker drops in, the ML says what it did with it, and a link draws itself
    if (fresh && fresh.key !== lastFresh.current) {
      lastFresh.current = fresh.key
      const arrived = fresh.ids.map((id) => byId[id]).filter(Boolean)
      if (arrived.length > 4) {
        // a whole scenario at once: one line in the feed, no callouts
        const incidents = new Set(arrived.map((e) => e.incident_id))
        say([{ time: clock(arrived[arrived.length - 1].timestamp), text: `${arrived.length} דיווחים נקלטו · ה-ML חיבר אותם ל-${incidents.size} אירועים` }])
      } else {
        const lines = []
        arrived.forEach((e) => {
          const inc = (state.incidents || []).find((i) => i.id === e.incident_id)
          const links = (inc?.links || []).filter((l) => l.a === e.id || l.b === e.id).sort((a, b) => b.score - a.score)
          const joined = inc && inc.event_ids.length > 1 && links.length > 0
          const pct = joined ? Math.round(links[0].score * 100) : null
          const lvl = eventLevel(e)
          const score = Math.round(e.risk?.score ?? 0)
          const title = inc ? short(incidentTitle(state, inc), 34) : ''
          lines.push({ time: clock(e.timestamp), lvl, text: `דיווח חדש מ${SOURCE[e.source] || e.source}: סיכון ${score} · ${joined ? `חובר ל"${title}" (${pct}%)` : 'אירוע חדש'}` })
          const spot = spotOf.get(e.id)
          const root = pins.current.get(spot?.key)?.m.getElement()?.firstChild
          if (root && !reducedMotion()) {
            root.classList.remove('is-new'); void root.offsetWidth; root.classList.add('is-new')
            timers.current.push(setTimeout(() => root.classList.remove('is-new'), 3700))
          }
          if (!spot) return                                   // no place on the map (a cyber alert): the feed says it
          if (!joined && lvl !== 'critical' && lvl !== 'high') return   // a minor new report: the drop and the feed say it
          // the callout: the ML's reading of the report, next to it, for a few seconds; two at most at a time
          while (calls.current.length >= 2) calls.current.shift().forEach((x) => g.ml.removeLayer(x))
          const mine = []
          calls.current.push(mine)
          const call = L.marker([spot.at.lat, spot.at.lng], {
            interactive: false, keyboard: false, zIndexOffset: 9500,
            icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="mlcall mlcall--${lvl}" dir="rtl"><i>ML</i>`
              + `<span><b>סיכון ${score}/100</b> · ${esc(LEVEL_HE[lvl])}</span>`
              + `<span>${joined ? `חובר ל"${esc(title)}" · ${pct}%` : 'אירוע חדש'}${spot.events.length > 1 ? ` · ×${spot.events.length}` : ''}</span></div>` }),
          }).addTo(g.ml)
          mine.push(call)
          timers.current.push(setTimeout(() => { mine.forEach((x) => g.ml.removeLayer(x)); calls.current = calls.current.filter((c) => c !== mine) }, 5000))
          // the link the ML drew: from the new report to the strongest report it was joined to, if that is elsewhere
          const other = joined ? spotOf.get(links[0].a === e.id ? links[0].b : links[0].a) : null
          if (other && other !== spot && !reducedMotion()) {
            const line = L.polyline([[spot.at.lat, spot.at.lng], [other.at.lat, other.at.lng]],
              { color: '#0f172a', weight: 2.5, opacity: 0.85, dashArray: '6 6', interactive: false, className: 'mldraw' }).addTo(g.ml)
            mine.push(line)
          }
        })
        if (lines.length) say(lines.reverse())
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
        if (!levels.includes(lvl)) return
        const dim = !!focus && !focus.has(e.id)
        L.polygon(ring, { color: HEX[lvl], weight: 2, fillColor: HEX[lvl], fillOpacity: dim ? 0.12 : 0.35, opacity: dim ? 0.3 : 0.95 })
          .bindTooltip(`<div class="tip" dir="rtl"><b>${esc(mapData.buildingName(id) || e.raw?.site || 'הבניין מהדיווח')}</b><div>הבניין שהדיווח מציין</div><span>${esc(e.title)}</span></div>`, { sticky: true, className: 'map-tip', opacity: 1 })
          .on('click', () => pick.current?.(e.id))
          .addTo(g.footprints)
      })
    }

    // ---- every unit: at its base, on its way along the streets, at the scene
    const seenUnits = new Set()
    ;(state.resources || []).forEach((r) => {
      const task = taskOfUnit(state, r.id)
      const field = task?.field?.unit_id === r.id ? task.field : null
      if (!r.location && !field?.to) return                  // nowhere to draw it (the spokesperson, a phone line)
      seenUnits.add(r.id)
      let u = units.current.get(r.id)
      if (!u) {
        const html = `<div class="unit"><span class="unit__box">${svgIcon(RESOURCE_ICON[r.type] || 'dot', 15)}</span>`
          + `<span class="unit__tag" dir="rtl"><b>${esc(shortUnit(r.name))}</b><small></small></span></div>`
        const m = L.marker([0, 0], { icon: L.divIcon({ className: 'unit-anchor', iconSize: [0, 0], html }), keyboard: false, zIndexOffset: 6000 })
        m.bindTooltip('', { direction: 'top', offset: [0, -16], className: 'map-tip', opacity: 1 })
        m.on('click', () => { const id = units.current.get(r.id)?.task?.event_ids?.[0]; if (id) pick.current?.(id) })
        m.addTo(g.units)
        const line = L.polyline([], { color: UNIT_BLUE, weight: 3, dashArray: '7 7', opacity: 0.9, interactive: false, className: 'route' }).addTo(g.routes)
        const unit = { m, line }
        // every frame of a move: the dashed route ahead starts where the marker is drawn
        unit.glider = new Glider(m, (p) => line.setLatLngs(unit.route ? ahead(unit.route, p) : []))
        u = unit
        units.current.set(r.id, u)
      }
      Object.assign(u, { r, task, field })
      const phase = field?.phase || 'idle'
      const root = u.m.getElement()?.firstChild
      if (root) {
        const picked = unitId === r.id || unitFocus?.id === r.id
        const mine = !!focus && !!task && task.event_ids.some((x) => focus.has(x))
        root.className = `unit unit--${phase}${picked ? ' is-focus' : ''}${mine ? ' is-mine' : ''}${focus && task && !mine && !picked ? ' is-dim' : ''}`
      }
      u.m.setZIndexOffset(phase === 'idle' ? 5000 : 7000)
      u.line.setStyle({ opacity: phase === 'dispatched' ? 0.35 : 0.9 })
      u.m.setTooltipContent(unitTip(r, task))
      placeUnit(u, offset.current)
    })
    for (const [id, u] of units.current) {
      if (!seenUnits.has(id)) { u.glider?.stop(); g.units.removeLayer(u.m); g.routes.removeLayer(u.line); units.current.delete(id) }
    }

    // ---- critical sites (power, water, health, communications): a dashed zone around each high-priority target,
    // the radius inside which a physical report counts the site (ML: services[].zone_m, near_sites). A click shows
    // what fails if the site is hit (services[].if_down: the whole city, half of it, some neighbourhoods).
    const areaAt = Object.fromEntries((state.city?.areas || []).map((a) => [a.name, a]))
    // a site's zone is drawn only where it matters: the site is hit, or a report of the open incident is near it
    const nearFocus = new Set(focus ? events.filter((e) => focus.has(e.id)).flatMap((e) => (e.near_sites || []).map((n) => n.service_id)) : [])
    const siteKey = (state.services || []).map((s) => `${s.id}:${s.status}`).join('|') + `#${[...nearFocus].join(',')}`
    if (g.sites.__key !== siteKey) {
      g.sites.__key = siteKey
      g.sites.clearLayers()
      g.siteMarkers = {}
      ;(state.services || []).filter((s) => s.if_down && s.location).forEach((s) => {
        const w = s.if_down
        const tone = s.status === 'down' ? HEX.critical : s.status === 'degraded' || s.status === 'at_risk' ? HEX.high : '#9fb4d9'
        const big = w.scope === 'city' || w.scope === 'half'
        const quiet = s.status === 'ok' && !nearFocus.has(s.id)
        if (!quiet) {
          L.circle([s.location.lat, s.location.lng], {
            radius: s.zone_m || 400, color: tone, weight: big ? 1.4 : 1, opacity: big ? 0.6 : 0.4, dashArray: '8 6 2 6',
            fill: true, fillColor: tone, fillOpacity: big ? 0.04 : 0.025, interactive: false, className: 'site-zone',
          }).addTo(g.sites)
        }
        const chain = w.services.filter((h) => h.service_id !== s.id).slice(0, 6)
          .map((h) => `<li>${esc(h.name)} · ${h.within_minutes ? `בעוד ${h.within_minutes} דק׳` : 'מיד'}${h.level < 0.8 ? ' (חלקית)' : ''}</li>`).join('')
        const where = w.areas.includes('כל העיר') ? 'כל העיר' : w.areas.slice(0, 7).join(', ')
        const html = `<div class="tip site-tip" dir="rtl"><b>${esc(s.name)}</b>`
          + `<div>${esc(KIND[s.kind] || '')} · ${s.status === 'ok' ? 'תקין' : s.status === 'down' ? 'מושבת' : s.status === 'degraded' ? 'פגוע' : 'צפוי להיפגע'}</div>`
          + `<p class="site-tip__q">אם האתר נפגע: <b>${esc(SCOPE[w.scope] || w.scope)}</b>${w.residents ? ` · ${thousands(w.residents)} תושבים` : ''}</p>`
          + (where ? `<span>${esc(where)}</span>` : '')
          + (chain ? `<ul>${chain}</ul>` : '')
          + `<small>הדמיה על גרף התלויות, בלי AI. אזור מקווקו: ${s.zone_m || 400} מ׳ סביב האתר</small></div>`
        const m = L.marker([s.location.lat, s.location.lng], {
          keyboard: true, zIndexOffset: 3000, title: s.name,
          icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="site site--${big ? 'big' : 'small'}${s.status !== 'ok' ? ` site--${s.status}` : ''}${quiet ? ' site--quiet' : ''}"><span class="site__box">${svgIcon(serviceIcon(s.id), 13)}</span></div>` }),
        })
        m.bindPopup(html, { className: 'map-tip site-pop', closeButton: true, autoPanPadding: [40, 40], maxWidth: 320 })
        m.on('popupopen', () => {
          g.dark.clearLayers()
          const names = w.areas.includes('כל העיר') ? Object.keys(areaAt) : w.areas
          names.map((n) => areaAt[n]).filter(Boolean).forEach((a) => {
            L.circle([a.lat, a.lng], { radius: 650, stroke: false, fill: true, fillColor: '#05070c', fillOpacity: 0.45, interactive: false }).addTo(g.dark)
            L.marker([a.lat, a.lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="dark-area" dir="rtl">${esc(a.name)}<small>${thousands(a.population)}</small></div>` }) }).addTo(g.dark)
          })
        })
        m.on('popupclose', () => g.dark.clearLayers())
        m.addTo(g.sites)
        g.siteMarkers[s.id] = m
      })
    }

    // ---- a report in the focused incident close to a critical site: a dashed line to it, and how far
    g.near.clearLayers()
    if (focus) {
      events.filter((e) => focus.has(e.id) && e.location && e.near_sites?.length).forEach((e) => {
        const site = (state.services || []).find((s) => s.id === e.near_sites[0].service_id)
        if (!site?.location) return
        L.polyline([[e.location.lat, e.location.lng], [site.location.lat, site.location.lng]], { color: HEX.high, weight: 2, dashArray: '4 6', opacity: 0.9, interactive: false }).addTo(g.near)
        const mid = [(e.location.lat + site.location.lat) / 2, (e.location.lng + site.location.lng) / 2]
        L.marker(mid, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="near-tag" dir="rtl">${e.near_sites[0].metres} מ׳</div>` }) }).addTo(g.near)
      })
    }

    // ---- what the ML connected in this incident: a line per linked pair of reports, with the model's probability
    g.links.clearLayers()
    const drawn = new Set()
    ;[...(incident?.links || [])].sort((x, y) => y.score - x.score).forEach((l) => {
      const sa = spotOf.get(l.a), sb = spotOf.get(l.b)
      if (!sa || !sb || sa === sb) return                 // merged into one marker: no line
      const pair = [sa.key, sb.key].sort().join('~')
      if (drawn.has(pair)) return                         // one line per pair of markers: the strongest link
      drawn.add(pair)
      const a = sa.at, b = sb.at
      const ev = l.evidence || {}
      const facts = [ev.metres != null ? `${ev.metres < 1000 ? `${ev.metres} מ׳` : `${(ev.metres / 1000).toFixed(1)} ק״מ`}` : null,
        ev.minutes != null ? `הפרש ${Math.round(ev.minutes)} דק׳` : null].filter(Boolean).join(' · ')
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: '#475569', weight: 1 + 2 * l.score, opacity: 0.35 + 0.5 * l.score, className: 'mlink' })
        .bindTooltip(`<div class="tip" dir="rtl"><b>אותו אירוע · ${Math.round(l.score * 100)}%</b><div>מודל הקישור (ML) חיבר את שני הדיווחים</div><span>${esc(facts)}${facts ? ' · ' : ''}${esc(l.a)} ↔ ${esc(l.b)}</span></div>`,
          { sticky: true, className: 'map-tip', opacity: 1 })
        .addTo(g.links)
    })

    // ---- the unit the decision would send, if it is still at its base: a faint straight line to the incident
    g.route.clearLayers()
    const chosen = unitId ? (state.resources || []).find((r) => r.id === unitId) : null
    if (chosen?.location && lead?.location && !taskOfUnit(state, chosen.id)) {
      const ll = [[chosen.location.lat, chosen.location.lng], [lead.location.lat, lead.location.lng]]
      L.polyline(ll, { color: UNIT_BLUE, weight: 2, dashArray: '2 8', opacity: 0.6, interactive: false }).addTo(g.route)
    }

    // ---- the services this incident hits now, or is expected to hit
    g.services.clearLayers()
    if (focus) {
      const fc = Object.fromEntries((state.forecast || []).filter((f) => f.event_ids.some((x) => focus.has(x))).map((f) => [f.service_id, f]))
      const labelled = new Set(forecastOn ? forecastItems(state).slice(0, FORECAST_TOP).map((f) => f.service_id) : [])
      ;(state.services || []).filter((s) => s.location && ((s.event_ids || []).some((x) => focus.has(x)) || fc[s.id])).forEach((s) => {
        const f = fc[s.id]
        const hit = (s.event_ids || []).some((x) => focus.has(x))
        const when = hit ? 'נפגע' : etaText(f)
        L.marker([s.location.lat, s.location.lng], {
          keyboard: false, zIndexOffset: 8000, riseOnHover: true,
          icon: L.divIcon({ className: 'svc-anchor', iconSize: [0, 0], html: `<div class="svc svc--${hit ? 'hit' : 'next'}${labelled.has(s.id) && !hit ? ' svc--fc' : ''}"><span class="svc__box">${svgIcon(serviceIcon(s.id), 14)}</span></div>` }),
        }).bindTooltip(`<div class="tip" dir="rtl"><b>${esc(s.name)}</b><div>${esc(when)}</div><span>${hit ? 'דיווח של האירוע הפתוח פוגע בו' : 'תחזית ה-ML: דרך שרשרת התלויות'}</span></div>`,
          { direction: 'top', offset: [0, -14], className: 'map-tip', opacity: 1 }).addTo(g.services)
      })
    }
  }, [state, incident, unitId, unitFocus?.id, fresh, mapData, ready, levels, forecastOn]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- the ML's forecast changed: the feed says what it now expects
  const lastForecast = useRef(null)
  useEffect(() => {
    const now = new Map((state.forecast || []).map((f) => [f.service_id, f]))
    const before = lastForecast.current
    lastForecast.current = now
    if (!before || !now.size) return
    const added = [...now.values()].filter((f) => !before.has(f.service_id)).slice(0, 2)
    if (added.length) {
      say(added.map((f) => ({ time: clock(state.clock?.latest || f.time || new Date().toISOString()), lvl: 'forecast',
        text: `תחזית: ${shortName(f.service_name)} ${f.already_likely ? 'כנראה כבר נפגע' : `צפוי ליפול ${etaText(f)}`}${f.confidence != null ? ` (ודאות ${Math.round(f.confidence * 100)}%)` : ''}` })))
    }
  }, [state.forecast]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- what the ML expects to be hit next, on the map
  useEffect(() => {
    const layer = forecast.current
    if (!layer) return
    // a label never covers an incident pin; it also keeps off the service and site markers when it can
    const pinsAt = events.filter((e) => e.location && !CLOSED.has(e.status)).map((e) => ({ at: [e.location.lat, e.location.lng], pin: true }))
    const sitesAt = (state.services || []).filter((s) => s.location).map((s) => ({ at: [s.location.lat, s.location.lng], r: 16, cost: 1 }))
    layer.update(state, forecastOn, () => [...pinsAt, ...sitesAt])
    layer.place()
  }, [state, forecastOn, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- a unit picked from the list: go to where it last reported
  useEffect(() => {
    const map = mapRef.current
    const unit = unitFocus?.id ? (state.resources || []).find((r) => r.id === unitFocus.id) : null
    const at = unit?.position || unit?.location
    if (!map || !at) return
    if (reducedMotion()) map.setView([at.lat, at.lng], Math.max(map.getZoom(), 16))
    else map.flyTo([at.lat, at.lng], Math.max(map.getZoom(), 16), { duration: 0.8 })
  }, [unitFocus?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- a service picked from the infrastructure list
  useEffect(() => {
    const map = mapRef.current
    const svc = serviceFocus?.id ? (state.services || []).find((x) => x.id === serviceFocus.id) : null
    if (!map || !svc?.location) return
    const open = () => layers.current?.siteMarkers?.[svc.id]?.openPopup()
    if (reducedMotion()) { map.setView([svc.location.lat, svc.location.lng], Math.max(map.getZoom(), 15)); open(); return }
    map.once('moveend', open)
    map.flyTo([svc.location.lat, svc.location.lng], Math.max(map.getZoom(), 15), { duration: 0.8 })
  }, [serviceFocus?.key]) // eslint-disable-line react-hooks/exhaustive-deps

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
      const opts = { ...padding(wide, fullMap), maxZoom: 16.25 }
      if (reducedMotion()) map.fitBounds(b, { ...opts, animate: false })
      else map.flyToBounds(b, { ...opts, duration: 0.9 })
    }, 80)
    return () => clearTimeout(t)
  }, [incident?.id, unitId, wide, flyKey, drawerOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  const unplaced = events.filter((e) => !e.location)
  const fcCount = forecastItems(state).length
  const counts = Object.fromEntries(LEVELS.map((l) => [l, events.filter((e) => e.location && !CLOSED.has(e.status) && eventLevel(e) === l).length]))
  const legend = (
    <div className="legend glass" role="group" aria-label="מקרא וסינון לפי חומרה">
      <span className="legend__title" title="הנקודות על המפה: דיווחים, לפי החומרה של כל דיווח">דיווחים</span>
      {LEVELS.map((l) => (
        <button type="button" key={l} className={`legend__item${levels.includes(l) ? '' : ' is-off'}`}
          aria-pressed={levels.includes(l)} onClick={() => onToggleLevel?.(l)} disabled={!onToggleLevel}
          title={levels.includes(l) ? `הסתרת דיווחים ברמה ${LEVEL_HE[l]}` : `הצגת דיווחים ברמה ${LEVEL_HE[l]}`}>
          <i className={`dot dot--${l}`} /> {LEVEL_HE[l]}{counts[l] > 0 && <> <span className="num">{counts[l]}</span></>}
        </button>
      ))}
      <span className="legend__sep" aria-hidden="true" />
      <button type="button" className={`legend__item legend__item--fc${forecastOn ? '' : ' is-off'}`} aria-pressed={forecastOn}
        onClick={() => setForecastOn((v) => !v)}
        title={forecastOn ? 'הסתרת התחזית של ה-ML מהמפה' : 'הצגת התחזית של ה-ML על המפה: מה ייפגע הבא, מתי, באיזו ודאות ולמה'}>
        <i className="fc-key" aria-hidden="true" /> תחזית ML{fcCount > 0 && <> <span className="num">{fcCount}</span></>}
      </button>
    </div>
  )
  // the key never hides behind the legend: it has its own button, always in sight
  const keyButton = (
    <button type="button" className={`mapchip mapkeybtn${fullMap ? ' glass' : ''}${keyOpen ? ' is-on' : ''}`} aria-expanded={keyOpen} aria-controls="mapkey"
      onClick={() => setKeyOpen((v) => !v)} title="מה כל סימן על המפה אומר">
      <Icon name="info" size={14} /> מקרא
    </button>
  )
  // the incident on the card is bright on the map; everything else is faded. Say so, so the fading is not a mystery.
  const focusTitle = incident ? incidentTitle(state, incident) : null
  const focusIds = new Set(incident?.event_ids || [])
  const hitNow = (state.services || []).filter((s) => (s.event_ids || []).some((x) => focusIds.has(x)) && s.status !== 'ok')
  const nextUp = (state.forecast || []).filter((f) => f.event_ids.some((x) => focusIds.has(x)) && !hitNow.some((s) => s.id === f.service_id))
    .sort((a, b) => a.within_minutes - b.within_minutes)
  const unplacedChip = false && unplaced.length > 0 && (  // hidden: the reports without a place are in the reports list
    <div className="mapchip glass">
      <span title="דיווחים בלי מיקום על המפה (למשל מתקפת סייבר על מערכת): לחיצה פותחת אותם">{unplaced.length === 1 ? 'דיווח אחד' : `${unplaced.length} דיווחים`} בלי מיקום:</span>
      {unplaced.slice(0, 4).map((e) => <button type="button" key={e.id} onClick={() => onPick(e.id)}>{e.id}</button>)}
    </div>
  )
  // the whole screen, without the browser's bars (for recording); again: back
  const screenButton = (
    <button type="button" className="map__full glass map__screen" aria-label="מסך מלא בלי הדפדפן" title="מסך מלא בלי הדפדפן (F11)"
      onClick={() => { if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {}) }}>
      <Icon name="expand" size={18} />
    </button>
  )
  const fullButton = onToggleFull && (
    // full screen keeps the whole system on screen: the browser goes full screen, the console stays as it is
    // (from the map alone, reached from the side menu, it goes back to the console)
    <button type="button" className={`map__full${fullMap ? ' glass' : ''}`} aria-pressed={fullMap}
      onClick={() => {
        if (fullMap) { onToggleFull(); return }
        if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {})
      }}
      title={fullMap ? 'חזרה למערכת המלאה' : 'מסך מלא, עם כל המערכת (שוב: יציאה)'} aria-label={fullMap ? 'חזרה למערכת המלאה' : 'מסך מלא'}>
      <Icon name={fullMap ? 'collapse' : 'expand'} size={18} />
    </button>
  )
  return (
    <div className={`map${fullMap ? ' is-full' : ''}${pickMode ? ' is-picking' : ''}${world3d ? ' is-world' : ''}`}>
      {/* command center mode: a compact panel header; full map mode: the same controls float on the map */}
      {!fullMap && (
        <header className="maphead">
          {onDomain ? (
            <div className="maptabs" role="tablist" aria-label="מה המפה מציגה">
              <button type="button" role="tab" aria-selected={domain === 'map'} className={`maptab${domain === 'map' ? ' is-on' : ''}`} onClick={() => onDomain('map')}>
                <Icon name="map" size={14} /> מפה
              </button>
              <button type="button" role="tab" aria-selected={domain === 'cyber'} className={`maptab${domain === 'cyber' ? ' is-on' : ''}`} onClick={() => onDomain('cyber')}
                title="רק מה שקשור לסייבר: דיווחי SOC ו-GSOC, מידע כוזב, המערכות שנפגעו ומה הן מפילות">
                <Icon name="monitor" size={14} /> סייבר{cyberCount > 0 && <b className="num">{cyberCount}</b>}
              </button>
              <button type="button" role="tab" aria-selected={domain === 'world'} className={`maptab${domain === 'world' ? ' is-on' : ''}`} onClick={() => onDomain('world')}
                title="העולם המדומה בתלת-ממד: באר שבע האמיתית מ-OpenStreetMap, ומה שקורה בה. הדיווחים ממנו נכנסים למערכת כמו מכל מקור">
                <Icon name="cube" size={14} /> תלת-ממד
              </button>
            </div>
          ) : <span className="maphead__icon" aria-hidden="true"><Icon name="map" size={16} /></span>}
          <h2 className="maphead__title">מפה מבצעית</h2>
          {world3d ? <span className="maphead__world">העולם המדומה: אותה באר שבע, אותן קואורדינטות. מה שהמערכת יודעת עליו מגיע רק מהדיווחים</span> : legend}
          <span className="grow" />
          {unplacedChip}
          {keyButton}
          <button type="button" className="mapchip" onClick={fitCity}>כל העיר</button>
          {fullButton}
        </header>
      )}
      <div className="map__body">
        <div ref={elRef} style={{ position: 'absolute', inset: 0 }} dir="ltr" />
        {world3d && !worldUp && (
          <div className="map__worldwait" role="status"><span className="spinner" aria-hidden="true" />טוען את העולם התלת-ממדי של באר שבע…</div>
        )}
        {worldOn && (
          <iframe ref={frame} src={worldSrc} title="העולם המדומה בתלת-ממד" className={`map__world${world3d ? ' is-on' : ''}`}
            allow="autoplay" tabIndex={world3d ? 0 : -1} aria-hidden={!world3d} />
        )}
        {domain === 'cyber' && !events.length && (
          <div className="map__empty glass" role="status">
            <b>אין דיווח על מתקפת סייבר</b>
            <span>דיווח מ-SOC או מ-GSOC יופיע כאן עם המערכות שנפגעו ומה ה-ML צופה שהן יפילו. שאר האירועים לא מוצגים בלשונית הזאת.</span>
          </div>
        )}
        {fullMap && fullButton}
        {fullMap && screenButton}
        {keyOpen && <MapKey onClose={() => setKeyOpen(false)} />}
        {mlFeed.length > 0 && (
          <section className="mlfeed glass" aria-live="polite" aria-label="מה ה-ML עשה עכשיו">
            <header className="mlfeed__h"><i aria-hidden="true" />ML · מה המודלים עשו עכשיו
              <button type="button" className="iconbtn iconbtn--sm" onClick={() => setMlFeed([])} aria-label="ניקוי" title="ניקוי"><Icon name="close" size={12} /></button>
            </header>
            <ul>
              {mlFeed.map((x) => (
                <li key={x.key} className={`mlfeed__row mlfeed__row--${x.lvl || 'info'}`}>
                  <span className="num">{x.time}</span><span>{x.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="map__chips">
          {focusTitle && (world3d ? card3d : cardClosedFor !== incident?.id) && (
            <div className="mapcard glass" title="הדיווחים, היחידות והשירותים של האירוע הפתוח מודגשים; כל השאר מעומעם">
              <span className="mapcard__k"><i aria-hidden="true" /> האירוע הפתוח
                <button type="button" className="iconbtn iconbtn--sm mapcard__x" aria-label="סגירת הכרטיס" title="סגירה"
                  onClick={() => (world3d ? setCard3d(false) : setCardClosedFor(incident?.id))}><Icon name="close" size={12} /></button>
              </span>
              <b className="mapcard__t">{short(focusTitle, 46)}</b>
              {hitNow.length > 0 && (
                <span className="mapcard__row"><i className="mapcard__dot mapcard__dot--hit" aria-hidden="true" />
                  <span>פוגע עכשיו: {hitNow.slice(0, 3).map((s) => shortName(s.name)).join(' · ')}{hitNow.length > 3 ? ` ועוד ${hitNow.length - 3}` : ''}</span></span>
              )}
              {nextUp.length > 0 && (
                <span className="mapcard__row"><i className="mapcard__dot mapcard__dot--next" aria-hidden="true" />
                  <span>צפוי לפי ה-ML: {nextUp.slice(0, 2).map((f) => `${shortName(f.service_name)} ${etaText(f)}`).join(' · ')}{nextUp.length > 2 ? ` ועוד ${nextUp.length - 2}` : ''}</span></span>
              )}
            </div>
          )}
          <div className="map__chiprow">
          {!world3d && focusTitle && cardClosedFor === incident?.id && (
            <button type="button" className="mapchip glass" onClick={() => (world3d ? setCard3d(true) : setCardClosedFor(null))}
              title="מה האירוע הפתוח פוגע עכשיו ומה ה-ML צופה שייפול בגללו">האירוע הפתוח</button>
          )}
          {fullMap && !world3d && legend}
          {fullMap && !world3d && keyButton}
          {fullMap && !world3d && <button type="button" className="mapchip glass" onClick={fitCity}>כל העיר</button>}
          {onGraph && !(fullMap && world3d) && (
            <button type="button" className={`mapchip glass${graphOpen ? ' is-on' : ''}`} onClick={onGraph} aria-pressed={graphOpen}
              title="מה תלוי במה: השירותים בעיר, מה פגוע, ומה ה-ML צופה שייפגע">גרף תלויות</button>
          )}
          {fullMap && unplacedChip}
          {tilesFailed && <div className="mapchip glass">אין חיבור לשרת המפות: מפה מקומית</div>}
          </div>
        </div>
      </div>
    </div>
  )
}

// What every mark on the map means, drawn with the same shapes as the map. Nothing here is computed: it is the key.
function MapKey({ onClose }) {
  return (
    <section id="mapkey" className="mapkey" role="dialog" aria-label="מה רואים במפה">
      <header className="mapkey__head">
        <b>מה רואים במפה</b>
        <button type="button" className="iconbtn iconbtn--sm" onClick={onClose} aria-label="סגירת המקרא" title="סגירה (Esc)">
          <Icon name="close" size={14} />
        </button>
      </header>
      <h4>דיווחים</h4>
      <ul>
        <li><span className="k"><i className="k-pin k-pin--critical" /><i className="k-pin k-pin--high" /><i className="k-dot" /></span>
          <p>דיווח מהשטח. <b>הצבע</b>: רמת הסכנה (אדום קריטי, כתום גבוה). <b>נקודה קטנה</b>: בינוני או נמוך. דיווח שנסגר יורד מהמפה.</p></li>
        <li><span className="k"><i className="k-pin k-pin--critical"><em className="k-count">×4</em></i></span>
          <p><b>×4</b>: כמה דיווחים על אותו אירוע, באותו מקום. ה-ML חיבר אותם, ולכן הם נעץ אחד. הרשימה: במעבר עכבר.</p></li>
        <li><span className="k"><i className="k-name">שם</i></span>
          <p>שם ליד דיווח: רק שלושת האירועים הקריטיים ביותר והאירוע הפתוח. כל השאר: במעבר עכבר.</p></li>
        <li><span className="k"><i className="k-gauge" style={{ '--v': '82%' }}><i className="k-pin k-pin--critical" /></i><i className="k-gauge" style={{ '--v': '36%' }}><i className="k-pin k-pin--medium" /></i></span>
          <p><b>הטבעת</b> סביב הדיווח: ציון הסיכון שה-ML נתן לו. טבעת מלאה = 100, חצי טבעת = 50. המספר עצמו: במעבר עכבר.</p></li>
        <li><span className="k"><i className="k-pin k-pin--high k-pin--q" /></span><p>הבדיקות סימנו ספק: לא מאומת, חשד למידע כוזב, או ניסיון להטעות את ה-AI.</p></li>
        <li><span className="k"><i className="k-pin k-pin--high k-pin--ok" /></span><p>יש יחידה במקום שעובדת על האירוע.</p></li>
        <li><span className="k"><i className="k-pin k-pin--focus" /><i className="k-pin k-pin--dim" /></span><p>מודגש: האירוע הפתוח בכרטיס. מעומעם: כל השאר, או אירוע שנסגר.</p></li>
        <li><span className="k"><i className="k-line k-line--link" /></span><p>קו בין דיווחים: מודל הקישור (ML) חיבר אותם לאירוע אחד. עבה יותר: בטוח יותר.</p></li>
      </ul>
      <h4>יחידות</h4>
      <ul>
        <li><span className="k"><i className="k-unit k-unit--idle" /><i className="k-unit" /></span><p>יחידת שטח. בהיר: פנויה. כהה: במשימה.</p></li>
        <li><span className="k"><i className="k-line k-line--route" /></span><p>הדרך שנשארה ליחידה שבדרך, לפי המיקום האחרון שדיווחה.</p></li>
        <li><span className="k"><i className="k-unit k-unit--arrived" /><i className="k-unit k-unit--onscene" /></span><p>טבעת כתומה: דיווחה שהגיעה ומחכה לאישור שלך. ירוקה: במקום, עובדת.</p></li>
      </ul>
      <h4>תשתיות ותחזית</h4>
      <ul>
        <li><span className="k"><i className="k-site" /></span><p>אתר קריטי (חשמל, מים, בריאות, תקשורת). אפור: תקין. האזור הרגיש סביבו מופיע רק כשהוא נפגע או קרוב לאירוע הפתוח. לחיצה: מה ייפול אם ייפגע.</p></li>
        <li><span className="k"><i className="k-card">האירוע הפתוח</i></span><p>הכרטיס בפינה: האירוע הפתוח, מה הוא פוגע עכשיו ומה ה-ML צופה שייפול בגללו.</p></li>
        <li><span className="k"><i className="k-fc" /><i className="k-ml">ML</i></span><p>תחזית ה-ML: שירות שצפוי להיפגע, בעוד כמה דקות ובאיזו ודאות. החץ המקווקו: מה מפיל מה.</p></li>
        <li><span className="k"><i className="k-line k-line--near" /></span><p>דיווח באירוע הפתוח קרוב לאתר קריטי, והמרחק אליו.</p></li>
      </ul>
    </section>
  )
}
