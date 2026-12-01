import { ShieldAlert } from 'lucide-react'
import type { CEvent, State } from '../types'

// Every service named by an active cyber event is shown here as "under attack".
// Nothing is computed: category, status, affected_services and confidence all come from the state.
const CLOSED = new Set(['resolved', 'false_alarm'])

interface Target { id: string; name: string; events: CEvent[]; confidence: number }

export function attackedServices(state: State | null): Target[] {
  if (!state) return []
  const names = new Map(state.services.map(s => [s.id, s.name]))
  const byService = new Map<string, Target>()
  for (const e of state.events) {
    if (e.category !== 'cyber' || CLOSED.has(e.status)) continue
    const ids = e.affected_services?.length ? e.affected_services : [e.id]
    for (const id of ids) {
      const t = byService.get(id) ?? { id, name: names.get(id) ?? e.title, events: [], confidence: 0 }
      t.events.push(e)
      t.confidence = Math.max(t.confidence, e.confidence.value)
      byService.set(id, t)
    }
  }
  return [...byService.values()].sort((a, b) => b.confidence - a.confidence)
}

export function UnderAttackBar({ state, onSelect }: { state: State | null; onSelect: (id: string) => void }) {
  const targets = attackedServices(state)
  if (!targets.length) return null
  return (
    <section className="attack-bar flex flex-wrap items-center gap-2 rounded-md border-2 border-red-500 bg-[#3b0a12] px-3 py-2 text-red-50"
      role="alert" aria-live="assertive">
      <div className="flex items-center gap-2 text-sm font-extrabold tracking-wide">
        <ShieldAlert size={18} className="text-red-300" />
        אזהרה: {targets.length === 1 ? 'שירות אחד' : `${targets.length} שירותים`} תחת מתקפת סייבר
      </div>
      {targets.map(t => (
        <button key={t.id} onClick={() => onSelect(t.events[0].id)}
          className="flex items-center gap-2 rounded border border-red-400/70 bg-red-600/30 px-2.5 py-1 text-xs hover:bg-red-600/50"
          title={t.events.map(e => `${e.id}: ${e.title}`).join('\n')}>
          <span className="relative flex h-2 w-2">
            <span className="pulse-ring absolute inline-flex h-full w-full rounded-full bg-red-400" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-red-400" />
          </span>
          <b>{t.name}</b>
          <span>תחת מתקפה</span>
          <span className="rounded bg-black/30 px-1.5 font-mono">
            {t.confidence >= 0.995 ? 'ודאות 100% · מאומת' : `חשד · ${Math.round(t.confidence * 100)}%`}
          </span>
          <span className="font-mono text-[10px] text-red-200" dir="ltr">{t.events.map(e => e.id).join(', ')}</span>
        </button>
      ))}
    </section>
  )
}
