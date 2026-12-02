import { useEffect } from 'react'
import { Circle, CircleMarker, MapContainer, Polyline, Popup, Rectangle, TileLayer, Tooltip, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { Map as MapIcon } from 'lucide-react'
import type { State } from '../types'
import { BAND_LABEL, BEER_SHEVA, CATEGORY_LABEL, label, LEVEL_COLOR, RESOURCE_STATUS, RESOURCE_TYPE_LABEL, scoreBand, SERVICE_STATUS } from '../utils'
import { Panel } from './ui'

function FlyTo({ target }: { target: [number, number] | null }) {
  const map = useMap()
  useEffect(() => { if (target) map.flyTo(target, Math.max(map.getZoom(), 15), { duration: 0.6 }) }, [target, map])
  return null
}

const RES_COLOR: Record<string, string> = { available: '#22c55e', standby: '#22c55e', assigned: '#38bdf8', in_use: '#38bdf8' }
const box = (lat: number, lng: number, d = 0.0009): [[number, number], [number, number]] => [[lat - d, lng - d], [lat + d, lng + d]]

/** COP map: events (colored by risk), incident links, services layer, resources. */
export function CopMap({ state, selected, onSelect }: { state: State | null; selected: string | null; onSelect: (id: string) => void }) {
  const events = (state?.events ?? []).filter((e) => e.location)
  const byId = Object.fromEntries(events.map((e) => [e.id, e]))
  const sel = selected ? byId[selected] : null
  const links = (state?.incidents ?? []).flatMap((i) => i.links.map((l) => ({ ...l, incident: i })))
    .filter((l) => byId[l.a] && byId[l.b])

  return (
    <Panel title="מפת תמונת מצב (COP) · באר שבע" icon={<MapIcon size={14} className="text-sky-400" />}
      className="h-full" bodyClass="relative"
      actions={<div className="flex flex-wrap items-center gap-2 text-[10px] text-ops-muted">
        {(['critical', 'high', 'medium', 'low'] as const).map((l) => <span key={l} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: LEVEL_COLOR[l] }} />{BAND_LABEL[l]}</span>)}
        <span className="flex items-center gap-1"><span className="h-2 w-2 border border-slate-300" />שירות</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rotate-45 bg-emerald-400" />משאב</span>
        <span className="flex items-center gap-1"><span className="h-px w-3 border-t border-dashed border-violet-400" />קישור</span>
      </div>}>
      <MapContainer center={BEER_SHEVA} zoom={14} className="absolute inset-0 rounded-b-lg" zoomControl attributionControl>
        <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19}
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' />
        <FlyTo target={sel?.location ? [sel.location.lat, sel.location.lng] : null} />

        {(state?.services ?? []).filter((s) => s.location).map((s) => {
          const st = SERVICE_STATUS[s.status]
          const color = s.protected ? '#22c55e' : st.color
          return (
            <Rectangle key={s.id} bounds={box(s.location!.lat, s.location!.lng)}
              pathOptions={{ color, weight: s.protected ? 3 : 1.5, fillColor: color, fillOpacity: s.status === 'ok' ? 0.1 : 0.3, dashArray: s.status === 'at_risk' ? '4 4' : undefined }}>
              <Tooltip direction="top"><b>{s.name}</b><br />{s.protected ? 'מוגן' : st.label} · {s.population_served.toLocaleString('he-IL')} תושבים</Tooltip>
            </Rectangle>
          )
        })}

        {events.map((e) => {
          const band = scoreBand(e.risk.score)
          return (band === 'critical' || band === 'high') && (
            <Circle key={'area' + e.id} center={[e.location!.lat, e.location!.lng]} radius={(e.affected_population ?? 0) > 10000 ? 450 : 220}
              pathOptions={{ color: LEVEL_COLOR[band], weight: 1, opacity: 0.4, fillOpacity: 0.07 }} />
          )
        })}

        {links.map((l) => {
          const a = byId[l.a].location!, b = byId[l.b].location!
          return (
            <Polyline key={l.incident.id + l.a + l.b} positions={[[a.lat, a.lng], [b.lat, b.lng]]}
              pathOptions={{ color: '#8b5cf6', weight: 1.5 + l.score * 2, opacity: 0.75, dashArray: '5 6' }}>
              <Tooltip sticky>{l.incident.label}: {l.a} ↔ {l.b} ({Math.round(l.score * 100)}%)<br />{l.reasons.map((r) => r.text).join(' · ')}</Tooltip>
            </Polyline>
          )
        })}

        {(state?.resources ?? []).filter((r) => r.location).map((r) => (
          <CircleMarker key={r.id} center={[r.location!.lat, r.location!.lng]} radius={5}
            pathOptions={{ color: '#0b1220', weight: 1.5, fillColor: RES_COLOR[r.status] ?? '#64748b', fillOpacity: 0.95 }}>
            <Popup><div className="font-semibold">{r.name}</div><div>{label(RESOURCE_TYPE_LABEL, r.type)} · <b>{label(RESOURCE_STATUS, r.status)}</b></div></Popup>
          </CircleMarker>
        ))}

        {events.map((e) => {
          const band = scoreBand(e.risk.score)
          return (
            <CircleMarker key={e.id} center={[e.location!.lat, e.location!.lng]} radius={selected === e.id ? 12 : 9}
              eventHandlers={{ click: () => onSelect(e.id) }}
              pathOptions={{ color: selected === e.id ? '#ffffff' : '#0b1220', weight: 2, fillColor: LEVEL_COLOR[band], fillOpacity: 0.9 }}>
              <Tooltip direction="top" offset={[0, -8]}>
                <b>{e.id}</b> · ציון {Math.round(e.risk.score)} ({BAND_LABEL[band]}) · {label(CATEGORY_LABEL, e.category)}<br />{e.title}
              </Tooltip>
            </CircleMarker>
          )
        })}
      </MapContainer>
    </Panel>
  )
}
