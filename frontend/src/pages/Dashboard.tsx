import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { useLiveState } from '../hooks/useLiveState'
import { API_BASE } from '../services/api'
import { TopBar } from '../components/TopBar'
import { ContinuityBar } from '../components/ContinuityBar'
import { EventList } from '../components/EventList'
import { CopMap } from '../components/CopMap'
import { BriefingPanel } from '../components/BriefingPanel'
import { OpsPanel, Timeline } from '../components/OpsPanels'
import { EventDetailModal } from '../components/EventDetailModal'
import { NewTaskModal } from '../components/NewTaskModal'
import { CyberMonitor } from '../components/cyber/CyberMonitor'
import { useCyberSim } from '../cyber/useCyberSim'
import type { View } from '../components/TopBar'

export function Dashboard() {
  const { state, connected, briefing, briefingLoading, scenario } = useLiveState()
  // Lives here (not in the cyber screen) so the simulation keeps running while you look at the command view.
  const cyber = useCyberSim()
  const [view, setView] = useState<View>('command')
  const cyberAlert = ['detected', 'active'].includes(cyber.sim.phase) ? 'alert' : cyber.sim.phase === 'suspicious' ? 'suspicious' : 'none'
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const onError = useCallback((m: string) => setToast(m), [])
  const open = useCallback((id: string) => { setSelected(id); setDetail(id) }, [])
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t) } }, [toast])

  return (
    <div className="flex min-h-full flex-col xl:h-screen">
      <TopBar state={state} connected={connected} briefing={briefing} scenario={scenario} onNewTask={() => setCreating(true)} onError={onError}
        view={view} onView={setView} cyberAlert={cyberAlert} />
      {!connected && <div className="bg-red-900/40 px-4 py-1 text-xs text-red-200">אין חיבור לשרת ב-{API_BASE}. ודאו שה-backend רץ (./dev.sh או uvicorn backend.main:app --port 8000).</div>}
      {view === 'cyber' ? <CyberMonitor cyber={cyber} state={state} onError={onError} /> :
      <main className="flex min-h-0 flex-1 flex-col gap-2 p-2">
        <ContinuityBar state={state} />
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 xl:grid-cols-12">
          <div className="h-[520px] xl:col-span-3 xl:h-auto xl:min-h-0">
            <EventList state={state} selected={selected} onSelect={open} />
          </div>
          <div className="flex min-h-0 flex-col gap-2 xl:col-span-5">
            <div className="h-[340px] xl:h-auto xl:min-h-0 xl:flex-[5]"><CopMap state={state} selected={selected} onSelect={open} /></div>
            <div className="h-[520px] xl:h-auto xl:min-h-0 xl:flex-[6]"><BriefingPanel state={state} briefing={briefing} loading={briefingLoading} onSelect={open} onError={onError} /></div>
          </div>
          <div className="flex min-h-0 flex-col gap-2 xl:col-span-4">
            <div className="h-[420px] xl:h-auto xl:min-h-0 xl:flex-[6]"><OpsPanel state={state} onSelect={open} onError={onError} /></div>
            <div className="h-[320px] xl:h-auto xl:min-h-0 xl:flex-[5]"><Timeline state={state} onSelect={open} /></div>
          </div>
        </div>
        <footer className="text-center text-[10px] text-ops-muted">
          אב-טיפוס להדגמה · כל האירועים בתרחיש בדויים · המערכת רק מציעה, וכל פעולה דורשת אישור של מנהל האירוע
        </footer>
      </main>}
      {detail && state && <EventDetailModal id={detail} state={state} onClose={() => setDetail(null)} onSelect={open} />}
      {creating && state && <NewTaskModal state={state} onClose={() => setCreating(false)} onError={onError} />}
      {toast && (
        <div className="fixed bottom-4 left-4 z-[3000] flex max-w-sm items-start gap-2 rounded border border-red-500/50 bg-[#2a0f14] px-3 py-2 text-xs text-red-100 shadow-xl">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" /><span className="flex-1">{toast}</span>
          <button onClick={() => setToast(null)} aria-label="סגירה"><X size={13} /></button>
        </div>
      )}
    </div>
  )
}
