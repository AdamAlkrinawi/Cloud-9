import { useMemo, useState } from 'react'
import { STATUS, fmtEta, pct } from '../util'

const AFFECTED = new Set(['stressed', 'degraded', 'down', 'compromised'])
const KIND_COLOR = { power: '#f5c542', network: '#a78bfa', control: '#38bdf8', routing: '#7dd3fc', coordination: '#7dd3fc', water: '#22d3ee', comms: '#a78bfa' }

function graphLayout(city) {
  const depth = {}
  const incoming = {}
  city.assets.forEach((a) => { incoming[a.id] = [] })
  city.edges.forEach((e) => incoming[e.to].push(e.from))
  const d = (id, seen = new Set()) => {
    if (depth[id] != null) return depth[id]
    if (seen.has(id)) return 0
    seen.add(id)
    depth[id] = incoming[id].length ? 1 + Math.max(...incoming[id].map((p) => d(p, seen))) : 0
    return depth[id]
  }
  city.assets.forEach((a) => d(a.id))
  const layers = {}
  city.assets.forEach((a) => { (layers[depth[a.id]] ||= []).push(a.id) })
  const pos = {}
  const nL = Object.keys(layers).length
  Object.entries(layers).forEach(([L, ids]) => {
    ids.sort()
    ids.forEach((id, i) => {
      pos[id] = { x: 900 - (Number(L) * 800) / Math.max(nL - 1, 1), y: 90 + ((i + 0.5) * 480) / ids.length }
    })
  })
  return pos
}

function curve(a, b, bend = 0.12) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
  const dx = b.x - a.x, dy = b.y - a.y
  return `M${a.x},${a.y} Q${mx - dy * bend},${my + dx * bend} ${b.x},${b.y}`
}

export default function CityMap({ city, state, preview, mode, selected, onSelectIncident }) {
  const [hover, setHover] = useState(null)
  const glayout = useMemo(() => graphLayout(city), [city])
  const pos = useMemo(() => {
    const p = {}
    city.assets.forEach((a) => { p[a.id] = mode === 'graph' ? glayout[a.id] : { x: a.x, y: a.y } })
    return p
  }, [city, mode, glayout])

  const statuses = { ...state.statuses, ...(preview?.effects?.set_status || {}) }
  const cut = new Set([...(state.cut_edges || []), ...(preview?.effects?.cut_edges || [])])
  const preds = preview ? preview.after.predictions : state.predictions
  const savedSet = new Set((preview?.services_saved || []).map((p) => p.asset))
  const predBy = {}
  preds.forEach((p) => { if (!predBy[p.asset] || p.prob > predBy[p.asset].prob) predBy[p.asset] = p })
  const cascadeEdges = new Set()
  preds.forEach((p) => { for (let i = 1; i < p.path.length; i++) cascadeEdges.add(`${p.path[i - 1]}>${p.path[i]}`) })
  const selInc = state.incidents.find((i) => i.id === selected)
  const focus = selInc ? new Set([...selInc.assets, ...selInc.predictions.map((p) => p.asset)]) : null
  const incOfAsset = {}
  state.incidents.forEach((i) => i.assets.forEach((a) => { incOfAsset[a] ||= i.id }))
  const heat = state.incidents.some((i) => i.title.includes('חום'))
  const now = state.sim.t
  const recent = state.events.filter((e) => now - e.t <= 100 && now - e.t >= 0).slice(-12)

  return (
    <div className="map-wrap" onMouseLeave={() => setHover(null)}>
      <svg viewBox="0 0 1000 640" preserveAspectRatio="xMidYMid meet">
        <defs>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" fill="none" stroke="#0f1724" strokeWidth="1" />
          </pattern>
          <radialGradient id="heat" cx="64%" cy="85%" r="70%">
            <stop offset="0%" stopColor="#ff8a3d" stopOpacity=".22" />
            <stop offset="100%" stopColor="#ff8a3d" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="glow"><stop offset="0%" stopColor="#fff" stopOpacity=".25" /><stop offset="100%" stopColor="#fff" stopOpacity="0" /></radialGradient>
          <filter id="soft"><feGaussianBlur stdDeviation="2.2" /></filter>
        </defs>
        <rect width="1000" height="640" fill="url(#grid)" />
        <g style={{ opacity: mode === 'graph' ? 0 : 1, transition: 'opacity .6s' }}>
          {city.districts.map((d) => (
            <g key={d.id}>
              <rect x={d.x} y={d.y} width={d.w} height={d.h} rx="22" fill="#0b1320" stroke="#172234" strokeDasharray="3 5" />
              <text x={d.x + d.w - 14} y={d.y + 22} fill="#3a4a62" fontSize="13" fontWeight="600" textAnchor="start" direction="rtl">{d.name}</text>
            </g>
          ))}
          <path d="M0,330 C200,300 380,380 560,320 S860,250 1000,300" stroke="#0f2236" strokeWidth="16" fill="none" />
          <path d="M520,0 C500,160 560,300 520,640" stroke="#121c2a" strokeWidth="7" fill="none" />
          <path d="M0,470 C260,450 520,520 1000,470" stroke="#121c2a" strokeWidth="6" fill="none" />
          <path d="M230,0 C260,200 300,420 340,640" stroke="#121c2a" strokeWidth="5" fill="none" />
          {heat && <rect width="1000" height="640" fill="url(#heat)"><animate attributeName="opacity" values=".6;1;.6" dur="4s" repeatCount="indefinite" /></rect>}
        </g>
        {mode === 'graph' && <text x="500" y="34" textAnchor="middle" fill="#3a4a62" fontSize="13">גרף תלויות · זרימת השפעה מימין לשמאל</text>}

        {/* edges */}
        {city.edges.map((e) => {
          const a = pos[e.from], b = pos[e.to]
          const isCut = cut.has(e.key)
          const isCas = cascadeEdges.has(e.key) && !isCut
          const dim = focus && !(focus.has(e.from) && focus.has(e.to))
          const col = isCas ? '#ff3b5c' : isCut ? '#5b6b82' : KIND_COLOR[e.kind] || '#38bdf8'
          const d = curve(a, b)
          return (
            <g key={e.key} style={{ opacity: dim ? 0.15 : 1, transition: 'opacity .4s' }}>
              {isCas && <path d={d} stroke="#ff3b5c" strokeWidth="6" fill="none" opacity=".25" filter="url(#soft)" />}
              <path className={`edge ${isCas ? 'cascade' : ''} ${isCut ? 'cut' : ''}`} d={d} stroke={col}
                strokeWidth={isCas ? 2.4 : 1.3} fill="none" opacity={isCas ? 1 : isCut ? 0.7 : 0.32} />
              {isCut && (() => {
                const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
                return <g><circle cx={mx} cy={my} r="9" fill="#0a0f18" stroke="#5b6b82" /><text x={mx} y={my + 4} textAnchor="middle" fontSize="11" fill="#cbd5e1">✂</text></g>
              })()}
            </g>
          )
        })}

        {/* event ripples */}
        {recent.map((e) => {
          const p = e.asset ? pos[e.asset] : e.location
          if (!p || (mode === 'graph' && !e.asset)) return null
          const col = e.status === 'accepted' ? (e.severity >= 4 ? '#ff3b5c' : e.severity >= 3 ? '#ff8a3d' : '#f5c542') : '#8a9ab0'
          return <circle key={e.id} className="ripple" cx={p.x} cy={p.y} r={e.location?.citywide ? 30 : 12} fill="none" stroke={col} strokeWidth="2" />
        })}

        {/* nodes */}
        {city.assets.map((a) => {
          const p = pos[a.id]
          const st = statuses[a.id] || 'ok'
          const aff = AFFECTED.has(st)
          const pred = predBy[a.id]
          const saved = savedSet.has(a.id)
          const col = STATUS[st]?.color || 'var(--ok)'
          const dim = focus && !focus.has(a.id)
          const sec = city.sectors[a.sector]
          return (
            <g key={a.id} className="node" style={{ transform: `translate(${p.x}px, ${p.y}px)`, opacity: dim ? 0.3 : 1 }}
              onMouseEnter={(ev) => setHover({ a, st, pred, x: ev.clientX, y: ev.clientY })}
              onMouseMove={(ev) => setHover((h) => h && { ...h, x: ev.clientX, y: ev.clientY })}
              onMouseLeave={() => setHover(null)}
              onClick={() => incOfAsset[a.id] && onSelectIncident(incOfAsset[a.id])}>
              {aff && <><circle className="pulse" r="15" fill="none" stroke={col} strokeWidth="2" /><circle className="pulse2" r="15" fill="none" stroke={col} strokeWidth="1.5" /></>}
              {aff && <circle r="34" fill={col} opacity=".10" />}
              {saved && <circle r="22" fill="none" stroke="var(--ok)" strokeWidth="2.5"><animate attributeName="r" values="19;24;19" dur="1.6s" repeatCount="indefinite" /></circle>}
              {pred && !saved && (
                <circle r="21" fill="none" stroke={pred.eta_min <= 15 ? '#ff3b5c' : '#ff8a3d'} strokeWidth="2" strokeDasharray="4 4">
                  <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="6s" repeatCount="indefinite" />
                </circle>
              )}
              <circle r="15" fill="#0b1220" stroke={col} strokeWidth="2.5" />
              <text y="5" textAnchor="middle" fontSize="13">{sec?.icon}</text>
              <text y="33" textAnchor="middle" fontSize="11" fill={aff ? '#e6edf5' : '#8a9ab0'} fontWeight={aff ? 600 : 400}>{a.name.length > 22 ? a.name.slice(0, 21) + '…' : a.name}</text>
              {pred && !saved && (
                <g className="eta-badge" transform="translate(0,-32)">
                  <rect x="-30" y="-11" width="60" height="19" rx="9.5" fill={pred.eta_min <= 15 ? '#ff3b5c' : '#ff8a3d'} />
                  <text y="3" textAnchor="middle" fontSize="11" fontWeight="700" fill="#140306" fontFamily="ui-monospace,monospace">{pred.eta_min <= 1 ? 'כעת' : `${Math.round(pred.eta_min)}′ · ${pct(pred.prob)}`}</text>
                </g>
              )}
              {saved && (
                <g transform="translate(0,-32)"><rect x="-26" y="-11" width="52" height="19" rx="9.5" fill="var(--ok)" /><text y="3" textAnchor="middle" fontSize="11" fontWeight="700" fill="#03140c">נחסך ✓</text></g>
              )}
            </g>
          )
        })}
      </svg>
      {hover && (
        <div className="tooltip" style={{ top: hover.y + 14, left: hover.x - 270 }}>
          <b>{hover.a.name}</b>
          <div className="dim">{city.sectors[hover.a.sector]?.name} · {STATUS[hover.st]?.he}</div>
          {hover.pred && <div style={{ marginTop: 6 }}>צפוי להיפגע בעוד <b className="num">{fmtEta(hover.pred.eta_min)}</b> (סבירות {pct(hover.pred.prob)})<br /><span className="dim">דרך: {hover.pred.path.map((x) => city.assets.find((a) => a.id === x)?.name).join(' ← ')}</span></div>}
          <div className="dim" style={{ marginTop: 6 }}>תושבים תלויים: {hover.a.population.toLocaleString('he-IL')}</div>
        </div>
      )}
    </div>
  )
}
