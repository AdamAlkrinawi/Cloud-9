import { useEffect, useState } from 'react'
import { Bot, Cpu, LayoutDashboard, Play, Plus, Radar, RotateCcw, ShieldAlert, Wifi, WifiOff, Zap } from 'lucide-react'
import type { Briefing, ScenarioStatus, State } from '../types'
import { api } from '../services/api'
import { BAND_LABEL, fmtTime, LEVEL_COLOR, scoreBand } from '../utils'
import { Button } from './ui'

export type View = 'command' | 'cyber'

export function TopBar({ state, connected, briefing, scenario, onNewTask, onError, view, onView, cyberAlert }: {
  state: State | null; connected: boolean; briefing: Briefing | null; scenario: ScenarioStatus | null
  onNewTask: () => void; onError: (m: string) => void
  view: View; onView: (v: View) => void; cyberAlert: 'none' | 'suspicious' | 'alert'
}) {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t) }, [])
  const top = state?.events[0]?.risk.score
  const level = top == null ? 'normal' : scoreBand(top)
  const levelText = level === 'normal' ? 'שגרה' : BAND_LABEL[level]

  const run = (f: () => Promise<unknown>, confirmText?: string) => async () => {
    if (confirmText && !confirm(confirmText)) return
    try { await f() } catch (e) { onError((e as Error).message) }
  }

  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-ops-border bg-[#0a1120] px-4 py-2">
      <div className="flex items-center gap-2">
        <div className="grid h-8 w-8 place-items-center rounded-md bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg shadow-sky-900/40">
          <ShieldAlert size={18} className="text-white" />
        </div>
        <div className="leading-tight">
          <div className="text-sm font-bold tracking-wide">CLOUD-9 · מרכז שליטה מאוחד</div>
          <div className="text-[10px] tracking-wider text-ops-muted">תמונת מצב לחירום · באר שבע</div>
        </div>
      </div>

      <nav className="flex rounded-md border border-ops-border bg-ops-bg p-0.5 text-[11px] font-semibold" aria-label="בחירת מסך">
        {([['command', 'מרכז שליטה', <LayoutDashboard size={13} key="c" />], ['cyber', 'ניטור סייבר חי', <Radar size={13} key="r" />]] as [View, string, JSX.Element][]).map(([v, l, ic]) => (
          <button key={v} onClick={() => onView(v)} aria-pressed={view === v}
            className={`flex items-center gap-1 rounded px-2.5 py-1 ${view === v ? 'bg-sky-600/80 text-white' : 'text-ops-muted hover:text-slate-200'}`}>
            {ic}{l}
            {v === 'cyber' && cyberAlert !== 'none' && (
              <span className={`rounded px-1 text-[9px] text-white ${cyberAlert === 'alert' ? 'animate-pulse bg-red-500' : 'bg-amber-500'}`}>
                {cyberAlert === 'alert' ? 'התראה' : 'חשד'}</span>)}
          </button>))}
      </nav>

      <div className="font-mono text-xs text-slate-300">
        <div>{now.toLocaleDateString('he-IL', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</div>
        <div className="text-base font-semibold text-white" dir="ltr">{now.toLocaleTimeString('he-IL', { hour12: false })}</div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[11px]">
        <span className={`flex items-center gap-1 ${connected ? 'text-emerald-300' : 'text-red-300'}`}>
          {connected ? <Wifi size={13} /> : <WifiOff size={13} />} {connected ? 'מחובר בזמן אמת' : 'מנותק'}
        </span>
        <span className="flex items-center gap-1 text-slate-300">
          {briefing?.source === 'ai' ? <Bot size={13} className="text-violet-300" /> : <Cpu size={13} className="text-amber-300" />}
          תדריך: {briefing ? (briefing.source === 'ai' ? 'מודל שפה (AI)' : 'גיבוי ללא מודל') : '—'}
        </span>
        <span className="text-ops-muted" title="שעון המערכת = זמן האירוע האחרון שהתקבל">שעון תרחיש: <b className="font-mono text-slate-200">{fmtTime(state?.generated_at)}</b></span>
        <span className="flex items-center gap-1.5 rounded border px-2 py-0.5 font-semibold"
          style={{ borderColor: LEVEL_COLOR[level] + '80', color: LEVEL_COLOR[level], background: LEVEL_COLOR[level] + '18' }}>
          <span className="relative flex h-2 w-2">
            {level !== 'normal' && <span className="pulse-ring absolute inline-flex h-full w-full rounded-full" style={{ background: LEVEL_COLOR[level] }} />}
            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: LEVEL_COLOR[level] }} />
          </span>
          מצב חירום: {levelText}
        </span>
      </div>

      <div className="ms-auto flex flex-wrap items-center gap-2">
        <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300">
          הדגמה · נתונים בדויים
        </span>
        <span className="font-mono text-[11px] text-ops-muted">
          {scenario ? `${scenario.sent}/${scenario.total} אירועים` : ''}{scenario?.running ? ' · רץ…' : ''}
        </span>
        <Button variant="primary" onClick={run(() => api.startScenario(20))} disabled={scenario?.running}
          title="איפוס והזרמת התרחיש פי 20 מהר מהמציאות"><Play size={13} />הפעלת תרחיש</Button>
        <Button onClick={run(() => api.startScenario(0))} disabled={scenario?.running} title="טעינת כל האירועים בבת אחת">
          <Zap size={13} />טעינה מיידית</Button>
        <Button onClick={run(() => api.resetScenario(), 'לאפס את כל האירועים והמשימות?')}><RotateCcw size={13} />איפוס</Button>
        <Button variant="success" onClick={onNewTask} disabled={!state?.events.length}><Plus size={13} />משימה ידנית</Button>
      </div>
    </header>
  )
}
