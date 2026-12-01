import { useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, ClipboardList, History, Inbox, PlayCircle, Scale, Users, X } from 'lucide-react'
import type { Resource, State, SuggestedTask, Task, WhatIfResult } from '../types'
import { api } from '../services/api'
import { fmtNum, fmtTime, label, PRIORITY_BAND, PRIORITY_LABEL, RESOURCE_STATUS, RESOURCE_TYPE_LABEL, TASK_STATUS, TIMELINE_TYPE } from '../utils'
import { IdLinks } from './BriefingPanel'
import { Button, Empty, inputCls, LevelBadge, Panel, Tag } from './ui'

type Tab = 'suggested' | 'tasks' | 'resources'

const FREE = new Set(['available', 'standby'])

export function OpsPanel({ state, onSelect, onError }: { state: State | null; onSelect: (id: string) => void; onError: (m: string) => void }) {
  const [tab, setTab] = useState<Tab>('suggested')
  const tasks = state?.tasks ?? []
  const critNoOwner = tasks.filter((t) => t.priority === 'critical' && !t.resource_id && !['done', 'cancelled'].includes(t.status)).length
  const tabs: [Tab, string, JSX.Element][] = [
    ['suggested', `הצעות (${state?.suggested_tasks.length ?? 0})`, <Inbox size={12} key="s" />],
    ['tasks', `משימות (${tasks.filter((t) => !['done', 'cancelled'].includes(t.status)).length})`, <ClipboardList size={12} key="t" />],
    ['resources', 'משאבים', <Users size={12} key="r" />],
  ]
  return (
    <section className="flex h-full min-h-0 flex-col rounded-lg border border-ops-border bg-ops-panel">
      <div className="flex gap-1 border-b border-ops-border px-2 pt-1.5">
        {tabs.map(([k, l, ic]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex items-center gap-1 rounded-t px-3 py-1.5 text-[11px] font-semibold ${tab === k ? 'bg-ops-panel2 text-white' : 'text-ops-muted hover:text-slate-200'}`}>
            {ic}{l}{k === 'tasks' && critNoOwner > 0 && <span className="rounded bg-red-500 px-1 text-[9px] text-white">!{critNoOwner}</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {tab === 'suggested' && <Suggestions state={state} onSelect={onSelect} onError={onError} />}
        {tab === 'tasks' && <TaskBoard state={state} onSelect={onSelect} onError={onError} />}
        {tab === 'resources' && <Resources state={state} />}
      </div>
    </section>
  )
}

function ResourceSelect({ resources, value, onChange, type }: { resources: Resource[]; value: string; onChange: (v: string) => void; type?: string }) {
  const sorted = [...resources].sort((a, b) => Number(b.type === type) - Number(a.type === type))
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">ללא משאב</option>
      {sorted.map((r) => (
        <option key={r.id} value={r.id} disabled={!FREE.has(r.status) && r.id !== value}>
          {r.name} · {label(RESOURCE_TYPE_LABEL, r.type)} · {label(RESOURCE_STATUS, r.status)}
        </option>))}
    </select>
  )
}

function Suggestions({ state, onSelect, onError }: { state: State | null; onSelect: (id: string) => void; onError: (m: string) => void }) {
  const list = state?.suggested_tasks ?? []
  return (
    <div className="scroll-thin h-full space-y-1.5 overflow-y-auto p-2">
      <p className="px-1 text-[10px] text-ops-muted">המערכת רק מציעה. שום דבר לא קורה עד שהמפקד מאשר.</p>
      {list.length === 0 && <Empty>אין הצעות ממתינות.</Empty>}
      {list.map((s) => <SuggestionCard key={s.id} s={s} state={state!} onSelect={onSelect} onError={onError} />)}
    </div>
  )
}

function SuggestionCard({ s, state, onSelect, onError }: { s: SuggestedTask; state: State; onSelect: (id: string) => void; onError: (m: string) => void }) {
  const [res, setRes] = useState(s.suggested_resource_id ?? '')
  const [cmp, setCmp] = useState<WhatIfResult | null>(null)
  const [busy, setBusy] = useState(false)
  const svcName = (id: string) => state.services.find((x) => x.id === id)?.name ?? id
  const act = async (f: () => Promise<unknown>) => { setBusy(true); try { await f() } catch (e) { onError((e as Error).message) } finally { setBusy(false) } }
  return (
    <div className="rounded border border-ops-border bg-ops-panel2/60 p-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-1">
        <LevelBadge level={PRIORITY_BAND[s.priority]}>{PRIORITY_LABEL[s.priority]}</LevelBadge>
        <IdLinks ids={s.event_ids} onSelect={onSelect} />
      </div>
      <div className="mt-0.5 text-xs font-semibold text-slate-100">{s.title}</div>
      <div className="text-[10px] text-ops-muted"><b className="text-slate-400">סיבה:</b> {s.reason}</div>
      {s.impact && <div className="mt-1 rounded bg-emerald-500/5 p-1.5 text-[10px] text-emerald-200">
        השפעה: מגן על {s.impact.services_protected.map(svcName).join(', ')} · {fmtNum(s.impact.residents_protected)} תושבים · מונע {s.impact.harm_avoided_pct}% מהנזק הצפוי
      </div>}
      {!s.suggested_resource_id && <div className="mt-1 flex items-center gap-1 text-[10px] text-amber-300"><AlertTriangle size={11} />אין משאב פנוי מהסוג הנדרש ({label(RESOURCE_TYPE_LABEL, s.resource_type)})</div>}
      {cmp && <div className="mt-1 rounded border border-sky-500/30 bg-sky-500/5 p-1.5 text-[10px] text-sky-100">
        <b>מה-אם:</b> נזק צפוי {fmtNum(cmp.harm_before)} ← {fmtNum(cmp.harm_after)} (מניעת {cmp.harm_avoided_pct}%). שירותים מוגנים: {cmp.services_protected.map(svcName).join(', ') || 'אין'}. נשארים בתחזית: {cmp.forecast_after.length}
      </div>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <div className="min-w-[160px] flex-1"><ResourceSelect resources={state.resources} value={res} onChange={setRes} type={s.resource_type} /></div>
        {s.action && <Button disabled={busy} onClick={() => act(async () => setCmp(await api.whatIf([s.action!])))} title="השוואת השעה הקרובה עם ובלי הפעולה"><Scale size={12} />מה-אם</Button>}
        <Button variant="success" disabled={busy} onClick={() => act(() => api.approveSuggestion(s.id, res || null))}><Check size={12} />אישור</Button>
      </div>
    </div>
  )
}

function TaskBoard({ state, onSelect, onError }: { state: State | null; onSelect: (id: string) => void; onError: (m: string) => void }) {
  const tasks = state?.tasks ?? []
  const active = tasks.filter((t) => !['done', 'cancelled'].includes(t.status))
  const done = tasks.filter((t) => ['done', 'cancelled'].includes(t.status))
  const resName = (id: string | null) => state?.resources.find((r) => r.id === id)?.name ?? id
  const act = async (f: () => Promise<unknown>) => { try { await f() } catch (e) { onError((e as Error).message) } }
  const row = (t: Task) => {
    const noOwner = t.priority === 'critical' && !t.resource_id && !['done', 'cancelled'].includes(t.status)
    return (
      <div key={t.id} className={`border-b border-ops-border/70 px-3 py-2 text-[11px] ${noOwner ? 'bg-red-500/10' : ''}`}>
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          <span className="font-mono text-ops-muted">{t.id}</span>
          <LevelBadge level={PRIORITY_BAND[t.priority]}>{PRIORITY_LABEL[t.priority]}</LevelBadge>
          <Tag tone={t.status === 'done' ? 'green' : t.status === 'in_progress' ? 'sky' : t.status === 'cancelled' ? 'red' : 'amber'}>{TASK_STATUS[t.status]}</Tag>
          <IdLinks ids={t.event_ids} onSelect={onSelect} />
          {t.action && <Tag tone="violet">{t.action.type === 'backup' ? 'גיבוי' : 'שחזור'} שירות</Tag>}
          {noOwner && <Tag tone="red"><AlertTriangle size={10} />קריטית ללא מטפל</Tag>}
        </div>
        <div className="mt-0.5 font-medium text-slate-100">{t.title}</div>
        <div className="text-[10px] text-ops-muted">אחראי: {t.resource_id ? resName(t.resource_id) : '—'} · נוצרה {fmtTime(t.created_at)}{t.deadline ? ` · דדליין ${fmtTime(t.deadline)}` : ''}</div>
        {!['done', 'cancelled'].includes(t.status) && <div className="mt-1 flex flex-wrap items-center gap-1">
          <div className="min-w-[150px] flex-1">
            <ResourceSelect resources={state!.resources} value={t.resource_id ?? ''} onChange={(v) => act(() => api.updateTask(t.id, { resource_id: v || null }))} />
          </div>
          {t.status !== 'in_progress' && <Button onClick={() => act(() => api.updateTask(t.id, { status: 'in_progress' }))}><PlayCircle size={12} />התחלה</Button>}
          <Button variant="success" onClick={() => act(() => api.updateTask(t.id, { status: 'done' }))}><CheckCircle2 size={12} />הושלמה</Button>
          <Button variant="ghost" onClick={() => confirm('לבטל את המשימה?') && act(() => api.updateTask(t.id, { status: 'cancelled' }))}><X size={12} />ביטול</Button>
        </div>}
      </div>
    )
  }
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="px-3 pt-2 text-[10px] font-semibold text-ops-muted">פעילות ({active.length})</div>
      {active.length === 0 ? <Empty>אין משימות פעילות. אשרו הצעה או צרו משימה ידנית.</Empty> : active.map(row)}
      {done.length > 0 && <div className="px-3 pt-3 text-[10px] font-semibold text-ops-muted">הושלמו / בוטלו ({done.length})</div>}
      {done.map(row)}
    </div>
  )
}

function Resources({ state }: { state: State | null }) {
  const taskFor = (rid: string) => state?.tasks.find((t) => t.resource_id === rid && !['done', 'cancelled'].includes(t.status))
  const groups: [string, (r: Resource) => boolean][] = [
    ['זמינים', (r) => FREE.has(r.status)],
    ['משובצים / בשימוש', (r) => !FREE.has(r.status)],
  ]
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      {groups.map(([title, f]) => {
        const items = (state?.resources ?? []).filter(f)
        return (
          <div key={title}>
            <div className="sticky top-0 z-10 bg-ops-panel px-3 pb-1 pt-2 text-[10px] font-semibold text-ops-muted">{title} ({items.length})</div>
            {items.map((r) => {
              const t = taskFor(r.id)
              return (
                <div key={r.id} className="flex items-center gap-2 border-b border-ops-border/70 px-3 py-1.5 text-[11px]">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${FREE.has(r.status) ? 'bg-emerald-400' : 'bg-sky-400'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-slate-100">{r.name}</div>
                    <div className="truncate text-[10px] text-ops-muted">{label(RESOURCE_TYPE_LABEL, r.type)} · {label(RESOURCE_STATUS, r.status)}{t ? ` · ${t.id}: ${t.title}` : ''}</div>
                  </div>
                </div>)
            })}
          </div>)
      })}
    </div>
  )
}

export function Timeline({ state, onSelect }: { state: State | null; onSelect: (id: string) => void }) {
  const [filter, setFilter] = useState('')
  const items = [...(state?.timeline ?? [])].sort((a, b) => b.seq - a.seq).filter((t) => !filter || t.type === filter)
  return (
    <Panel title="ציר זמן" icon={<History size={14} className="text-sky-400" />} className="h-full"
      actions={<select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="סינון ציר הזמן"
        className="rounded border border-ops-border bg-ops-bg px-1 py-0.5 text-[10px] text-slate-300">
        <option value="">הכול</option>
        {Object.entries(TIMELINE_TYPE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </select>}>
      <div className="scroll-thin h-full overflow-y-auto">
        {items.length === 0 && <Empty>עדיין אין פעילות.</Empty>}
        {items.map((t) => (
          <div key={t.seq} className="flash-in flex gap-2 border-b border-ops-border/50 px-3 py-1 text-[11px]">
            <span className="shrink-0 font-mono text-[10px] text-ops-muted">{fmtTime(t.time)}</span>
            <span className={`w-16 shrink-0 text-[10px] font-semibold ${TIMELINE_TYPE[t.type]?.cls ?? 'text-slate-400'}`}>{TIMELINE_TYPE[t.type]?.label ?? t.type}</span>
            <span className="min-w-0 flex-1 text-slate-300">{t.text} {t.event_ids && <IdLinks ids={t.event_ids} onSelect={onSelect} />}</span>
          </div>
        ))}
      </div>
    </Panel>
  )
}
