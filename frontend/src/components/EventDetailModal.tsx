import type { ReactNode } from 'react'
import { Layers, Link2, ShieldCheck } from 'lucide-react'
import type { State } from '../types'
import {
  BAND_LABEL, CATEGORY_LABEL, COMPONENT_LABEL, COMPONENT_WEIGHT, EVENT_STATUS, FLAG_LABEL, fmtNum, fmtTime, label,
  LEVEL_COLOR, PRIORITY_BAND, PRIORITY_LABEL, scoreBand, SERVICE_STATUS, SOURCE_LABEL, TASK_STATUS, TIMELINE_TYPE,
} from '../utils'
import { IdLinks } from './BriefingPanel'
import { CATEGORY_ICON } from './EventList'
import { LevelBadge, Modal, Tag } from './ui'

/** Everything the state says about one event. Read-only: nothing is recomputed here. */
export function EventDetailModal({ id, state, onClose, onSelect }: { id: string; state: State; onClose: () => void; onSelect: (id: string) => void }) {
  const e = state.events.find((x) => x.id === id)
  if (!e) return null
  const band = scoreBand(e.risk.score)
  const incident = state.incidents.find((i) => i.id === e.incident_id)
  const links = incident?.links.filter((l) => l.a === e.id || l.b === e.id) ?? []
  const services = state.services.filter((s) => e.affected_services?.includes(s.id) || s.event_ids.includes(e.id))
  const tasks = state.tasks.filter((t) => t.event_ids.includes(e.id))
  const suggestions = state.suggested_tasks.filter((t) => t.event_ids.includes(e.id))
  const forecast = state.forecast.filter((f) => f.event_ids.includes(e.id))
  const timeline = state.timeline.filter((t) => t.event_ids?.includes(e.id)).sort((a, b) => a.seq - b.seq)
  const chart = Object.entries(e.risk.components).map(([k, v]) => ({
    name: COMPONENT_LABEL[k] ?? k, value: v, points: +(v * (COMPONENT_WEIGHT[k] ?? 0)).toFixed(1),
  }))
  const H = ({ children }: { children: ReactNode }) => <h3 className="mb-1 text-[11px] font-semibold text-ops-muted">{children}</h3>

  return (
    <Modal wide onClose={onClose} title={<div className="flex flex-wrap items-center gap-2">
      <span className="text-slate-400">{CATEGORY_ICON[e.category]}</span>
      <span className="font-mono text-ops-muted">{e.id}</span>{e.title}
      <LevelBadge level={band}>{BAND_LABEL[band]} · {Math.round(e.risk.score)}</LevelBadge>
    </div>}>
      <div className="grid gap-4 text-[11px] lg:grid-cols-5">
        <div className="space-y-4 lg:col-span-3">
          <section className="grid grid-cols-2 gap-x-4 gap-y-1 md:grid-cols-3">
            {([
              ['מקור', `${label(SOURCE_LABEL, e.source)} (אמינות ${Math.round(e.source_reliability * 100)}%)`],
              ['קטגוריה', label(CATEGORY_LABEL, e.category)], ['זמן', fmtTime(e.timestamp)],
              ['מיקום', e.location?.area ?? '-'], ['חומרה מדווחת', e.severity_reported ? `${e.severity_reported}/5` : 'לא דווח'],
              ['אוכלוסייה מושפעת', e.affected_population != null ? fmtNum(e.affected_population) : 'לא דווח'],
              ['סטטוס', label(EVENT_STATUS, e.status)], ['מאומת במקור', e.verified ? 'כן' : 'לא'],
              ['ודאות', `${Math.round(e.confidence.value * 100)}%`],
            ] as [string, ReactNode][]).map(([k, v]) => (
              <div key={k}><div className="text-[10px] text-ops-muted">{k}</div><div className="text-slate-200">{v}</div></div>
            ))}
            {e.description && <p className="col-span-full mt-1 text-xs text-slate-300">{e.description}</p>}
            {e.confidence.flags.length > 0 && <div className="col-span-full flex flex-wrap gap-1">
              {e.confidence.flags.map((f) => <Tag key={f} tone={f === 'suspected_disinformation' ? 'red' : 'amber'}>{FLAG_LABEL[f] ?? f}</Tag>)}
            </div>}
            {e.confidence.corroborated_by.length > 0 && <div className="col-span-full flex items-center gap-1 text-emerald-300">
              <ShieldCheck size={12} />מאושש על ידי <IdLinks ids={e.confidence.corroborated_by} onSelect={onSelect} />
            </div>}
          </section>

          <section>
            <H>איך חושב ציון הסיכון</H>
            <p className="mb-1 rounded bg-ops-panel2 p-2 text-slate-200">{e.risk.explanation}</p>
            <div className="space-y-1">
              {chart.map((c) => (
                <div key={c.name} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 text-slate-300">{c.name}</span>
                  <div className="h-3 flex-1 overflow-hidden rounded bg-slate-700/40">
                    <div className="h-full rounded" style={{ width: `${c.value}%`, background: LEVEL_COLOR[band] }} />
                  </div>
                  <span className="w-10 shrink-0 text-left font-mono text-slate-200">{Math.round(c.value)}</span>
                  <span className="w-16 shrink-0 text-left text-[10px] text-ops-muted">+{c.points} נק׳</span>
                </div>))}
            </div>
            <div className="text-[10px] text-ops-muted">משקלות (החלטה D6): קריטיות 30% · סכנת חיים 25% · אוכלוסייה 20% · מגמה 15% · ודאות 10%</div>
          </section>

          {timeline.length > 0 && <section>
            <H>ציר זמן של האירוע</H>
            {timeline.map((t) => (
              <div key={t.seq} className="flex gap-2 border-b border-ops-border/50 py-0.5">
                <span className="font-mono text-[10px] text-ops-muted">{fmtTime(t.time)}</span>
                <span className={`w-14 shrink-0 text-[10px] ${TIMELINE_TYPE[t.type]?.cls}`}>{TIMELINE_TYPE[t.type]?.label ?? t.type}</span>
                <span className="text-slate-300">{t.text}</span>
              </div>))}
          </section>}
        </div>

        <div className="space-y-4 lg:col-span-2">
          {incident && <section>
            <H><span className="inline-flex items-center gap-1"><Layers size={12} />תקרית: {incident.label}</span></H>
            <div className="rounded border border-ops-border p-2">
              <div>אירועים בתקרית: <IdLinks ids={incident.event_ids.filter((x) => x !== e.id)} onSelect={onSelect} /></div>
              {incident.explanation && <div className="mt-0.5 text-ops-muted">{incident.explanation}</div>}
            </div>
          </section>}

          {links.length > 0 && <section>
            <H><span className="inline-flex items-center gap-1"><Link2 size={12} />קישורים לאירועים אחרים</span></H>
            {links.map((l) => {
              const other = l.a === e.id ? l.b : l.a
              return (
                <div key={other} className="mb-1 rounded border border-ops-border/70 p-2">
                  <div className="flex items-center gap-1"><IdLinks ids={[other]} onSelect={onSelect} />
                    <span className="truncate text-slate-300">{state.events.find((x) => x.id === other)?.title}</span>
                    <Tag tone="violet">{Math.round(l.score * 100)}%</Tag></div>
                  <ul className="mt-0.5 list-disc pr-4 text-[10px] text-ops-muted">{l.reasons.map((r, i) => <li key={i}>{r.text}</li>)}</ul>
                </div>)
            })}
            <p className="text-[10px] text-ops-muted">קישור הוא מתאם, לא הוכחה לסיבתיות.</p>
          </section>}

          {services.length > 0 && <section>
            <H>שירותים מושפעים</H>
            {services.map((s) => (
              <div key={s.id} className="mb-1 flex items-center gap-1">
                <Tag tone={s.protected ? 'green' : SERVICE_STATUS[s.status].tone}>{s.protected ? 'מוגן' : SERVICE_STATUS[s.status].label}</Tag>
                <span className="text-slate-200">{s.name}</span><span className="text-ops-muted">· {fmtNum(s.population_served)} תושבים</span>
              </div>))}
          </section>}

          {forecast.length > 0 && <section>
            <H>תחזית שנובעת מהאירוע</H>
            {forecast.map((f) => <div key={f.service_id} className="mb-1 rounded border border-amber-500/30 bg-amber-500/5 p-1.5 text-slate-200">{f.text}</div>)}
          </section>}

          {(suggestions.length > 0 || tasks.length > 0) && <section>
            <H>משימות</H>
            {suggestions.map((s) => (
              <div key={s.id} className="mb-1 rounded border border-dashed border-ops-border p-1.5">
                <LevelBadge level={PRIORITY_BAND[s.priority]}>{PRIORITY_LABEL[s.priority]}</LevelBadge> <Tag tone="amber">ממתינה לאישור</Tag> <span className="text-slate-200">{s.title}</span>
              </div>))}
            {tasks.map((t) => (
              <div key={t.id} className="mb-1 rounded border border-ops-border p-1.5">
                <span className="font-mono text-[10px] text-ops-muted">{t.id}</span> <LevelBadge level={PRIORITY_BAND[t.priority]}>{PRIORITY_LABEL[t.priority]}</LevelBadge> <Tag tone="sky">{TASK_STATUS[t.status]}</Tag> <span className="text-slate-200">{t.title}</span>
              </div>))}
          </section>}
        </div>
      </div>
    </Modal>
  )
}
