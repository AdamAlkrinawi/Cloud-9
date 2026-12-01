import { useEffect, useMemo, useRef, useState } from 'react'
import { CATEGORY, RESOURCE_STATUS, SERVICE_STATUS, level, minutes, num, pct } from '../util'

// Real map under the picture, when the scenario names one (state.city.map, e.g. the earthquake in
// Beer Sheva): OpenStreetMap streets, building footprints, parks, campuses. Loaded once from this
// page's own server (frontend/public/maps/...), so it works offline. Data: data/maps/fetch_beersheva.py
const mapCache = {}
function useRealMap(path) {
  const [data, setData] = useState(path ? mapCache[path] || null : null)
  useEffect(() => {
    if (!path) { setData(null); return }
    if (mapCache[path]) { setData(mapCache[path]); return }
    let alive = true
    fetch(`${import.meta.env.BASE_URL}${path}`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d && alive) { mapCache[path] = d; setData(d) } }).catch(() => {})
    return () => { alive = false }
  }, [path])
  return data
}

// short labels for the sites people know by a shorter name
const SHORT = [[/סמי שמעון/, 'מכללת סמי שמעון (SCE)'], [/ברגמן/, 'בן-גוריון · קמפוס ברגמן'],
  [/אוניברסיטת בן גוריון בנגב/, 'אוניברסיטת בן-גוריון'], [/טוביהו/, 'קריית טוביהו'], [/סורוקה/, 'בית החולים סורוקה']]
const shortName = (name) => (SHORT.find(([re]) => re.test(name)) || [null, name.length > 24 ? name.slice(0, 23) + '…' : name])[1]

function realMapPaths(map, project) {
  const lat0 = map.center.lat, lng0 = map.center.lng, k = Math.cos((lat0 * Math.PI) / 180)
  const pt = (x, y) => project({ lat: lat0 + y / 10 / 110540, lng: lng0 + x / 10 / (111320 * k) })
  const poly = (flat, close) => {
    let d = ''
    for (let i = 0; i < flat.length; i += 2) {
      const p = pt(flat[i], flat[i + 1])
      d += `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`
    }
    return close ? d + 'Z' : d
  }
  const roads = ['', '', '', '']
  map.roads.forEach(([cls, , flat]) => { roads[cls] += poly(flat, false) })
  const byId = {}
  map.buildings.forEach((b) => { byId[b[0]] = b })
  return {
    buildings: map.buildings.map((b) => poly(b[3], true)).join(''),
    green: map.green.map(([, flat]) => poly(flat, true)).join(''),
    roads,
    sites: map.areas.filter((a) => a.kind !== 'school' && a.name).map((a) => {
      let sx = 0, sy = 0
      for (let i = 0; i < a.poly.length; i += 2) { const p = pt(a.poly[i], a.poly[i + 1]); sx += p.x; sy += p.y }
      const n = a.poly.length / 2
      return { id: a.id, name: a.name, label: shortName(a.name), d: poly(a.poly, true), x: sx / n, y: sy / n }
    }),
    places: map.places.filter((p) => (p.kind === 'suburb' || p.kind === 'neighbourhood') && p.name)
      .map((p) => ({ name: p.name, ...pt(p.x, p.y) })),
    building: (id) => (byId[id] ? poly(byId[id][3], true) : null),
  }
}

// Offline map: lat/lng from the state are projected onto an SVG canvas (no tile server needed).
// "Graph" mode re-lays the same services by dependency depth.
const W = 1000, H = 640
const MAP = { x0: 70, x1: 930, y0: 130, y1: 600 }

function projector(points) {
  if (!points.length) return () => ({ x: W / 2, y: (MAP.y0 + MAP.y1) / 2 })
  const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng)
  let [la0, la1, ln0, ln1] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)]
  const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180)
  let spanX = (ln1 - ln0) * k || 0.01, spanY = la1 - la0 || 0.01
  const s = Math.min((MAP.x1 - MAP.x0) / spanX, (MAP.y1 - MAP.y0) / spanY) * 0.9
  const cx = (ln0 + ln1) / 2, cy = (la0 + la1) / 2
  return ({ lat, lng }) => ({ x: W / 2 - (lng - cx) * k * s * -1, y: (MAP.y0 + MAP.y1) / 2 - (lat - cy) * s })
}

function curve(a, b, bend = 0.14) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y
  return `M${a.x},${a.y} Q${mx - dy * bend},${my + dx * bend} ${b.x},${b.y}`
}

function graphLayout(services) {
  const by = Object.fromEntries(services.map((s) => [s.id, s]))
  const depth = {}
  const d = (id, seen = new Set()) => {
    if (depth[id] != null) return depth[id]
    if (seen.has(id)) return 0
    seen.add(id)
    const deps = (by[id]?.depends_on || []).filter((x) => by[x])
    depth[id] = deps.length ? 1 + Math.max(...deps.map((x) => d(x, seen))) : 0
    return depth[id]
  }
  services.forEach((s) => d(s.id))
  const layers = {}
  services.forEach((s) => (layers[depth[s.id]] ||= []).push(s.id))
  const n = Object.keys(layers).length
  const pos = {}
  Object.entries(layers).forEach(([L, ids]) => ids.forEach((id, i) => {
    pos[id] = { x: 880 - (Number(L) * 760) / Math.max(n - 1, 1), y: 110 + ((i + 0.5) * 480) / ids.length }
  }))
  return pos
}

// Zoom and pan like a map: the city layer is scaled, markers keep their size and only move apart.
// Wheel = zoom at the cursor, drag = move, double-click or the button = the whole city.
function useZoom(svgRef, key, enabled) {
  const [z, setZ] = useState({ s: 1, tx: 0, ty: 0 })
  const drag = useRef(null)
  useEffect(() => setZ({ s: 1, tx: 0, ty: 0 }), [key])
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || !enabled) return undefined
    const wheel = (e) => {
      e.preventDefault()
      const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY
      const c = p.matrixTransform(svg.getScreenCTM().inverse())
      setZ((cur) => {
        const s = Math.min(10, Math.max(1, cur.s * (e.deltaY > 0 ? 1 / 1.2 : 1.2)))
        if (s === 1) return { s: 1, tx: 0, ty: 0 }
        const k = s / cur.s
        return { s, tx: c.x - (c.x - cur.tx) * k, ty: c.y - (c.y - cur.ty) * k }
      })
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [svgRef, enabled])
  const handlers = enabled ? {
    onPointerDown: (e) => { if (z.s > 1) drag.current = { x: e.clientX, y: e.clientY, z } },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d) return
      const rect = svgRef.current.getBoundingClientRect()
      const k = Math.max(W / rect.width, H / rect.height)
      setZ({ ...d.z, tx: d.z.tx + (e.clientX - d.x) * k, ty: d.z.ty + (e.clientY - d.y) * k })
    },
    onPointerUp: () => { drag.current = null },
    onPointerLeave: () => { drag.current = null },
    onDoubleClick: () => setZ({ s: 1, tx: 0, ty: 0 }),
  } : {}
  return { ...z, zoomed: z.s > 1, handlers, reset: () => setZ({ s: 1, tx: 0, ty: 0 }),
           apply: (pt) => ({ x: pt.x * z.s + z.tx, y: pt.y * z.s + z.ty }) }
}

export default function CityMap({ state, preview, mode, selectedIncident, onSelectEvent, compact }) {
  const [hover, setHover] = useState(null)
  const svgRef = useRef(null)
  const zoom = useZoom(svgRef, `${state.scenario_id}|${mode}`, !compact && mode !== 'graph')
  const services = state.services || []
  const events = state.events || []
  const resources = state.resources || []

  // with a real map the frame is the city (services and units) and stays put while reports arrive,
  // so a zoomed-in view does not drift; without one it also fits the reports, as before
  const fitReports = !state.city?.map
  const baseProject = useMemo(() => projector([
    ...services.filter((s) => s.location).map((s) => s.location),
    ...(fitReports ? events.filter((e) => e.location).map((e) => e.location) : []),
    ...resources.filter((r) => r.location).map((r) => r.location),
  ]), [state.scenario_id, services.length, fitReports ? events.length : -1]) // eslint-disable-line

  const realMap = useRealMap(state.city?.map)
  // the real map is projected once and zoomed as a whole (an SVG transform); markers use `project`
  const real = useMemo(() => (realMap && mode !== 'graph' ? realMapPaths(realMap, baseProject) : null), [realMap, baseProject, mode])
  const project = (loc) => zoom.apply(baseProject(loc))
  // buildings that reports name (raw.osm_building): the collapsed block, the burning building, Sami Shamoon
  const hitBuildings = real ? events.filter((e) => e.raw?.osm_building && !['resolved', 'false_alarm'].includes(e.status))
    .map((e) => ({ id: e.raw.osm_building, d: real.building(e.raw.osm_building), color: level(e.risk?.score || 0).color }))
    .filter((b, i, all) => b.d && all.findIndex((x) => x.id === b.id) === i) : []

  const gpos = useMemo(() => graphLayout(services), [state.scenario_id, services.length]) // eslint-disable-line
  const floating = services.filter((s) => !s.location)
  const svcPos = {}
  services.forEach((s) => {
    if (mode === 'graph') svcPos[s.id] = gpos[s.id]
    else if (s.location) svcPos[s.id] = project(s.location)
    else svcPos[s.id] = { x: 120 + floating.indexOf(s) * 200, y: 62 }
  })

  const protectedNow = new Set(services.filter((s) => s.protected).map((s) => s.id))
  const saved = new Set(preview?.services_protected || [])
  const fc = preview ? preview.forecast_after : state.forecast || []
  const fcBy = Object.fromEntries(fc.map((f) => [f.service_id, f]))
  const cascade = new Set()
  fc.forEach((f) => { for (let i = 1; i < f.chain.length; i++) cascade.add(`${f.chain[i - 1]}>${f.chain[i]}`) })
  const inc = state.incidents?.find((i) => i.id === selectedIncident)
  const focusEvents = inc ? new Set(inc.event_ids) : null
  const focusSvc = inc ? new Set(events.filter((e) => focusEvents.has(e.id)).flatMap((e) => e.affected_services || [])) : null
  fc.forEach((f) => { if (focusEvents && f.event_ids.some((x) => focusEvents.has(x))) f.chain.forEach((s) => focusSvc.add(s)) })
  const lastSeq = state.timeline?.length ? state.timeline[state.timeline.length - 1].seq : 0
  const freshIds = new Set((state.timeline || []).filter((t) => t.type === 'event' && t.seq > lastSeq - 3).flatMap((t) => t.event_ids || []))

  // area labels: centroid of everything in the same area
  const areas = {}
  ;[...services, ...events].forEach((x) => {
    if (x.location?.area) (areas[x.location.area] ||= []).push(project(x.location))
  })

  const evPos = (e) => (e.location ? project(e.location) : null)

  return (
    <div className="map-wrap" onMouseLeave={() => setHover(null)}>
      {zoom.zoomed && <button className="btn sm map-reset" onClick={zoom.reset} title="כל העיר (או לחיצה כפולה על המפה)">⤢ כל העיר</button>}
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" {...zoom.handlers}
        style={{ cursor: zoom.zoomed ? 'grab' : mode === 'graph' || compact ? 'default' : 'zoom-in', touchAction: 'none' }}>
        <defs>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#0f1724" strokeWidth="1" /></pattern>
          <filter id="soft"><feGaussianBlur stdDeviation="2.2" /></filter>
        </defs>
        <rect width={W} height={H} fill="url(#grid)" />
        {real && (
          <g className="realmap" pointerEvents="none" transform={`translate(${zoom.tx} ${zoom.ty}) scale(${zoom.s})`}>
            <path d={real.green} fill="#0d1d17" />
            <path d={real.buildings} fill="#132033" stroke="#1b2b42" strokeWidth=".3" vectorEffect="non-scaling-stroke" />
            <path d={real.roads[0]} stroke="#152236" strokeWidth={0.5 * Math.sqrt(zoom.s)} fill="none" vectorEffect="non-scaling-stroke" />
            <path d={real.roads[1]} stroke="#1c2c43" strokeWidth={0.9 * Math.sqrt(zoom.s)} fill="none" vectorEffect="non-scaling-stroke" />
            <path d={real.roads[2]} stroke="#2a3d58" strokeWidth={1.6 * Math.sqrt(zoom.s)} fill="none" vectorEffect="non-scaling-stroke" />
            <path d={real.roads[3]} stroke="#35506f" strokeWidth={2.4 * Math.sqrt(zoom.s)} fill="none" vectorEffect="non-scaling-stroke" />
            {real.sites.map((s) => <path key={s.id} d={s.d} fill="none" stroke={/שמעון/.test(s.name) ? '#7dd3fc' : '#2f4a6e'} strokeWidth={/שמעון/.test(s.name) ? 1.4 : .9} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />)}
            {hitBuildings.map((b) => <path key={b.id} d={b.d} fill={b.color} fillOpacity=".55" stroke={b.color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />)}
            {real.places.map((p) => <text key={p.name} x={p.x} y={p.y} textAnchor="middle" fill="#3e5574" fontSize={12 / zoom.s} fontWeight="600">{p.name}</text>)}
            {real.sites.map((s) => <text key={'t' + s.id} x={s.x} y={s.y} textAnchor="middle" fill={/שמעון/.test(s.name) ? '#7dd3fc' : '#4a6488'} fontSize={(/שמעון/.test(s.name) ? 12 : 10.5) / zoom.s} fontWeight={/שמעון/.test(s.name) ? 700 : 400}>{s.label}</text>)}
          </g>
        )}
        {real && <text x={W - 10} y={H - 8} textAnchor="end" fill="#4a5f7c" fontSize="10" pointerEvents="none">מפה: © OpenStreetMap contributors (ODbL)</text>}
        {mode !== 'graph' && (
          <g>
            {/* scenario areas as circles only when there is no real map (the real one has its own names) */}
            {!real && Object.entries(areas).map(([name, pts]) => {
              const x = pts.reduce((a, p) => a + p.x, 0) / pts.length, y = pts.reduce((a, p) => a + p.y, 0) / pts.length
              return <g key={name}><circle cx={x} cy={y} r="120" fill="#0b1320" stroke="#172234" strokeDasharray="3 6" /><text x={x} y={y - 100} textAnchor="middle" fill="#3a4a62" fontSize="14" fontWeight="600">{name}</text></g>
            })}
            {floating.length > 0 && <g><rect x="30" y="26" width={floating.length * 200 + 20} height="74" rx="14" fill={real ? 'rgba(10,18,32,.92)' : '#0a1220'} stroke="#1d2a3c" strokeDasharray="4 4" /><text x={floating.length * 200 + 40} y="20" textAnchor="end" fill="#3a4a62" fontSize="12">ללא מיקום פיזי (ענן / מערכת)</text></g>}
          </g>
        )}
        {mode === 'graph' && <text x={W / 2} y="40" textAnchor="middle" fill="#3a4a62" fontSize="13">גרף תלויות בין שירותים · השפעה זורמת מימין לשמאל</text>}

        {/* dependency edges: depends_on -> service */}
        {services.flatMap((s) => (s.depends_on || []).filter((d) => svcPos[d]).map((d) => {
          const key = `${d}>${s.id}`, a = svcPos[d], b = svcPos[s.id]
          const isCas = cascade.has(key)
          const dim = focusSvc && !(focusSvc.has(d) && focusSvc.has(s.id))
          return (
            <g key={key} style={{ opacity: dim ? 0.15 : 1, transition: 'opacity .4s' }}>
              {isCas && <path d={curve(a, b)} stroke="#ff3b5c" strokeWidth="6" fill="none" opacity=".25" filter="url(#soft)" />}
              <path className={`edge ${isCas ? 'cascade' : ''}`} d={curve(a, b)} stroke={isCas ? '#ff3b5c' : '#38bdf8'} strokeWidth={isCas ? 2.4 : 1.3} fill="none" opacity={isCas ? 1 : 0.35} />
            </g>
          )
        }))}

        {/* incident links between events */}
        {mode !== 'graph' && (state.incidents || []).flatMap((i) => (i.links || []).map((l) => {
          const a = events.find((e) => e.id === l.a), b = events.find((e) => e.id === l.b)
          const pa = a && evPos(a), pb = b && evPos(b)
          if (!pa || !pb) return null
          const dim = focusEvents && !focusEvents.has(i.event_ids[0])
          return <line key={`${i.id}-${l.a}-${l.b}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} stroke="var(--violet)" strokeDasharray="3 5" strokeWidth="1.4" opacity={dim ? 0.15 : 0.7} />
        }))}

        {/* services */}
        {services.map((s) => {
          const p = svcPos[s.id]
          if (!p) return null
          const st = SERVICE_STATUS[s.status] || SERVICE_STATUS.ok
          const hit = s.status === 'down' || s.status === 'degraded'
          const f = fcBy[s.id]
          const isSaved = saved.has(s.id) || protectedNow.has(s.id)
          const dim = focusSvc && !focusSvc.has(s.id)
          return (
            <g key={s.id} className="node" style={{ transform: `translate(${p.x}px, ${p.y}px)`, opacity: dim ? 0.3 : 1 }}
              onMouseEnter={(ev) => setHover({ kind: 'svc', s, f, x: ev.clientX, y: ev.clientY })} onMouseLeave={() => setHover(null)}
              onClick={() => s.event_ids?.[0] && onSelectEvent(s.event_ids[0])}>
              {hit && <><circle className="pulse" r="15" fill="none" stroke={st.color} strokeWidth="2" /><circle className="pulse2" r="15" fill="none" stroke={st.color} strokeWidth="1.5" /></>}
              {isSaved && <circle r="22" fill="none" stroke="var(--ok)" strokeWidth="2.5"><animate attributeName="r" values="19;24;19" dur="1.6s" repeatCount="indefinite" /></circle>}
              {f && !isSaved && <circle r="21" fill="none" stroke={f.already_likely || f.within_minutes <= 15 ? '#ff3b5c' : '#ff8a3d'} strokeWidth="2" strokeDasharray="4 4"><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="6s" repeatCount="indefinite" /></circle>}
              <rect x="-15" y="-15" width="30" height="30" rx="8" fill="#0b1220" stroke={st.color} strokeWidth="2.5" />
              <text y="5" textAnchor="middle" fontSize="12" fill={st.color} fontWeight="700">{'★'.repeat(0)}{s.criticality}</text>
              <text y="33" textAnchor="middle" fontSize="11" fill={hit ? '#e6edf5' : '#8a9ab0'} fontWeight={hit ? 600 : 400}>{s.name.length > 24 ? s.name.slice(0, 23) + '…' : s.name}</text>
              {!compact && <text y="46" textAnchor="middle" fontSize="10" fill={st.color}>{st.he}{s.protected ? ' · מוגן' : ''}</text>}
              {f && !isSaved && (
                <g transform="translate(0,-32)"><rect x="-36" y="-11" width="72" height="19" rx="9.5" fill={f.already_likely || f.within_minutes <= 15 ? '#ff3b5c' : '#ff8a3d'} />
                  <text y="3" textAnchor="middle" fontSize="11" fontWeight="700" fill="#140306">{f.already_likely ? 'כבר נפגע?' : `~${Math.round(f.within_minutes)}′ · ${pct(f.confidence)}`}</text></g>
              )}
              {isSaved && <g transform="translate(0,-32)"><rect x="-26" y="-11" width="52" height="19" rx="9.5" fill="var(--ok)" /><text y="3" textAnchor="middle" fontSize="11" fontWeight="700" fill="#03140c">{s.protected ? 'מוגן ✓' : 'נחסך ✓'}</text></g>}
            </g>
          )
        })}

        {/* events */}
        {mode !== 'graph' && events.map((e) => {
          const p = evPos(e)
          if (!p) return null
          const lv = level(e.risk?.score || 0)
          const flagged = (e.confidence?.flags || []).length > 0
          const dim = focusEvents && !focusEvents.has(e.id)
          return (
            <g key={e.id} style={{ cursor: 'pointer', opacity: dim ? 0.25 : 1 }} onClick={() => onSelectEvent(e.id)}
              onMouseEnter={(ev) => setHover({ kind: 'ev', e, x: ev.clientX, y: ev.clientY })} onMouseLeave={() => setHover(null)}>
              {freshIds.has(e.id) && <circle className="ripple" cx={p.x} cy={p.y} r="12" fill="none" stroke={lv.color} strokeWidth="2" />}
              <circle cx={p.x} cy={p.y} r="11" fill={lv.color} opacity=".18" />
              <circle cx={p.x} cy={p.y} r="7" fill={flagged ? '#0b1220' : lv.color} stroke={lv.color} strokeWidth="2" strokeDasharray={flagged ? '3 2' : undefined} />
              <text x={p.x} y={p.y - 14} textAnchor="middle" fontSize="10.5" fill="#cbd5e1" fontWeight="600">{e.id} · {CATEGORY[e.category]?.icon}</text>
            </g>
          )
        })}

        {/* resources */}
        {mode !== 'graph' && !compact && resources.filter((r) => r.location).map((r) => {
          const p = project(r.location), st = RESOURCE_STATUS[r.status] || RESOURCE_STATUS.available
          return (
            <g key={r.id} onMouseEnter={(ev) => setHover({ kind: 'res', r, x: ev.clientX, y: ev.clientY })} onMouseLeave={() => setHover(null)}>
              <rect x={p.x - 5} y={p.y - 5} width="10" height="10" transform={`rotate(45 ${p.x} ${p.y})`} fill={st.color} opacity=".85" />
            </g>
          )
        })}
      </svg>
      {hover && (
        <div className="tooltip" style={{ top: hover.y + 14, left: Math.max(hover.x - 270, 8) }}>
          {hover.kind === 'svc' && <>
            <b>{hover.s.name}</b>
            <div className="dim">{SERVICE_STATUS[hover.s.status]?.he} · קריטיות {hover.s.criticality}/5 · {num(hover.s.population_served)} תושבים</div>
            {hover.s.protected && <div style={{ color: 'var(--ok)' }}>מוגן אחרי פעולה שהושלמה</div>}
            {hover.f && <div style={{ marginTop: 6 }}>{minutes(hover.f.within_minutes, hover.f.already_likely)} · ודאות {pct(hover.f.confidence)}</div>}
          </>}
          {hover.kind === 'ev' && <>
            <b>{hover.e.id} · {hover.e.title}</b>
            <div className="dim">ציון {Math.round(hover.e.risk?.score)} ({level(hover.e.risk?.score).he}) · {hover.e.location?.area || ''}</div>
            <div style={{ marginTop: 6 }}>{hover.e.risk?.explanation}</div>
          </>}
          {hover.kind === 'res' && <><b>{hover.r.name}</b><div className="dim">{RESOURCE_STATUS[hover.r.status]?.he || hover.r.status}</div></>}
        </div>
      )}
    </div>
  )
}
