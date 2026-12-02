import { Activity, AlertOctagon, ClipboardList, Eye, ServerCrash } from 'lucide-react'
import type { ReactNode } from 'react'
import type { State } from '../types'
import { fmtNum, SERVICE_STATUS } from '../utils'

function Card({ icon, label, value, sub, accent, alert }: {
  icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; accent: string; alert?: boolean
}) {
  return (
    <div className={`relative overflow-hidden rounded-lg border bg-ops-panel px-3 py-2.5 ${alert ? 'border-red-500/60 shadow-[0_0_0_1px_rgba(239,68,68,0.35)]' : 'border-ops-border'}`}>
      <div className="absolute inset-y-0 right-0 w-1" style={{ background: accent }} />
      <div className="flex items-center justify-between text-[11px] font-semibold text-ops-muted">
        {label}<span style={{ color: accent }}>{icon}</span>
      </div>
      <div className="mt-1 text-2xl font-bold text-white">{value}</div>
      <div className="truncate text-[11px] text-ops-muted">{sub}</div>
    </div>
  )
}

/** Continuity counters - visible throughout the demo (frontend/README.md). */
export function ContinuityBar({ state }: { state: State | null }) {
  const s = state?.summary
  const services = state?.services ?? []
  const count = (st: string) => services.filter((x) => x.status === st && !x.protected).length
  const protectedCount = services.filter((x) => x.protected).length
  const working = services.filter((x) => x.status === 'ok' || x.protected).length
  const unassigned = s?.unassigned_critical_tasks ?? 0
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
      <Card icon={<ServerCrash size={15} />} label="רציפות תפקודית: שירותים פועלים"
        value={state ? `${working}/${services.length}` : '-'}
        sub={<span>
          <span style={{ color: SERVICE_STATUS.down.color }}>{SERVICE_STATUS.down.label} {count('down')}</span> ·{' '}
          <span style={{ color: SERVICE_STATUS.degraded.color }}>{SERVICE_STATUS.degraded.label} {count('degraded')}</span> ·{' '}
          <span style={{ color: SERVICE_STATUS.at_risk.color }}>{SERVICE_STATUS.at_risk.label} {count('at_risk')}</span> ·{' '}
          <span className="text-emerald-300">מוגן {protectedCount}</span>
        </span>} accent="#f97316" />
      <Card icon={<AlertOctagon size={15} />} label="משימות קריטיות ללא גורם מטפל" value={state ? unassigned : '-'}
        sub={unassigned > 0 ? 'דורש שיבוץ עכשיו' : 'לכל משימה קריטית יש מטפל'} accent="#ef4444" alert={unassigned > 0} />
      <Card icon={<ClipboardList size={15} />} label="הצעות ממתינות לאישור" value={s?.pending_suggestions ?? '-'}
        sub={`${state?.tasks.filter((t) => t.status === 'assigned' || t.status === 'in_progress').length ?? 0} משימות בביצוע`} accent="#a78bfa" />
      <Card icon={<Activity size={15} />} label="אירועים / תקריות" value={s ? `${s.events} / ${s.incidents}` : '-'}
        sub={`תושבים בשירותים מושבתים: ${fmtNum(services.filter((x) => x.status === 'down' && !x.protected).reduce((a, x) => a + x.population_served, 0))}`} accent="#38bdf8" />
      <Card icon={<Eye size={15} />} label="דיווחים לא מאומתים" value={s?.unverified_event_ids.length ?? '-'}
        sub={s?.unverified_event_ids.join(', ') || 'אין'} accent="#eab308" />
    </div>
  )
}
