import { useEffect, useRef, useState } from 'react'
import { get } from './api'

// ------------------------------------------------------------------ toasts (critical report arrived, ...)
export function useToasts() {
  const [toasts, setToasts] = useState([])
  const ref = useRef(0)
  const dismiss = (id) => setToasts((t) => t.filter((x) => x.id !== id))
  const toast = (text, tone = 'info') => {
    const id = ++ref.current
    setToasts((t) => [...t.slice(-2), { id, text, tone }])
    setTimeout(() => dismiss(id), 6500)
  }
  return [toasts, toast, dismiss]
}

// ------------------------------------------------------------------ GET /briefing
// Read again whenever the picture changes, and when the local model finished writing (/live reason
// "briefing" bumps `tick`). One fetch, shared by the status strip and the briefing column.
export function useBriefing(state, tick) {
  const [briefing, setBriefing] = useState(null)
  const [error, setError] = useState(null)
  const has = !!state?.events?.length
  const key = state
    ? `${state.scenario_id}|${state.generated_at}|${state.timeline.length}|${state.tasks.map((t) => t.id + t.status + (t.resource_id || '')).join()}|${tick}`
    : ''
  useEffect(() => {
    if (!has) { setBriefing(null); setError(null); return undefined }
    let alive = true
    const t = setTimeout(() => get('/briefing')
      .then((r) => { if (alive) { setBriefing(r); setError(null) } })
      .catch((e) => { if (alive) setError(e.message) }), 250)
    return () => { alive = false; clearTimeout(t) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return { briefing: has ? briefing : null, error: has ? error : null }
}

// ------------------------------------------------------------------ GET /incidents/{id}/advice
// What the local AI says to do about one incident. Asked again when that incident's facts change
// (`key`); while the new answer is written, the last one for the same incident stays on screen.
const NO_ADVICE = { id: null, advice: null, error: null, loading: false }

export function useAdvice(incidentId, key) {
  const [s, setS] = useState(NO_ADVICE)
  useEffect(() => {
    if (!incidentId) { setS(NO_ADVICE); return undefined }
    let alive = true
    setS((cur) => (cur.id === incidentId ? { ...cur, loading: true, error: null } : { ...NO_ADVICE, id: incidentId, loading: true }))
    const t = setTimeout(() => get(`/incidents/${encodeURIComponent(incidentId)}/advice`)
      .then((r) => { if (alive) setS({ id: incidentId, advice: r, error: null, loading: false }) })
      .catch((e) => { if (alive) setS((cur) => ({ ...cur, error: e.message, loading: false })) }), 350)
    return () => { alive = false; clearTimeout(t) }
  }, [incidentId, key])
  return s.id === incidentId ? s : { ...NO_ADVICE, id: incidentId, loading: !!incidentId }
}

// ------------------------------------------------------------------ seconds since `active` became true
export function useElapsed(active) {
  const [s, setS] = useState(0)
  useEffect(() => {
    setS(0)
    if (!active) return undefined
    const t0 = Date.now()
    const i = setInterval(() => setS(Math.floor((Date.now() - t0) / 1000)), 1000)
    return () => clearInterval(i)
  }, [active])
  return s
}

// ------------------------------------------------------------------ the city from OpenStreetMap
// frontend/public/maps/beersheva.json (data/maps/fetch_beersheva.py): shapes in decimetres east (x) and
// north (y) of map.center. Loaded once, from this page's own server, so it works without internet.
const mapCache = {}

function prepareMap(raw) {
  const lat0 = raw.center.lat, lng0 = raw.center.lng, k = Math.cos((lat0 * Math.PI) / 180)
  const toLatLng = (x, y) => [lat0 + y / 10 / 110540, lng0 + x / 10 / (111320 * k)]
  const ring = (flat) => {
    const out = []
    for (let i = 0; i < flat.length; i += 2) out.push(toLatLng(flat[i], flat[i + 1]))
    return out
  }
  const byId = new Map(raw.buildings.map((b) => [b[0], b]))
  return {
    raw,
    toLatLng,
    ring,
    attribution: raw.attribution || '© OpenStreetMap contributors',
    building: (id) => (byId.has(id) ? ring(byId.get(id)[3]) : null),
    buildingName: (id) => byId.get(id)?.[4] || '',
  }
}

export function useMapData(path) {
  const [data, setData] = useState(() => (path && mapCache[path]?.data) || null)
  useEffect(() => {
    if (!path) { setData(null); return undefined }
    if (mapCache[path]?.data) { setData(mapCache[path].data); return undefined }
    let alive = true
    if (!mapCache[path]) {
      mapCache[path] = {
        promise: fetch(`${import.meta.env.BASE_URL}${path}`)
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`map ${r.status}`))))
          .then(prepareMap),
      }
    }
    mapCache[path].promise
      .then((d) => { mapCache[path].data = d; if (alive) setData(d) })
      .catch(() => { delete mapCache[path] })
    return () => { alive = false }
  }, [path])
  return data
}
