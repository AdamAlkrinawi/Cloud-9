import { useState } from 'react'
import { AlertTriangle, Bot, Check, Clock, Cpu, Layers, Loader2, ShieldQuestion, TrendingDown } from 'lucide-react'
import type { Briefing, State } from '../types'
import { api } from '../services/api'
import { BAND_LABEL, fmtNum, fmtTime, scoreBand } from '../utils'
import { Button, Empty, LevelBadge, Panel, Tag } from './ui'

type Tab = 'briefing' | 'incidents' | 'forecast'

export function IdLinks({ ids, onSelect }: { ids: string[]; onSelect: (id: string) => void }) {
  return <>{ids.map((id) => (
    <button key={id} onClick={() => onSelect(id)} className="mx-0.5 rounded bg-sky-500/10 px-1 font-mono text-[10px] text-sky-300 hover:underline">{id}</button>
  ))}</>
}

/** AI briefing (GET /briefing), incidents and cascade forecast. Every sentence links to its events. */
export function BriefingPanel({ state, briefing, loading, onSelect, onError }: {
  state: State | null; briefing: Briefing | null; loading: boolean; onSelect: (id: string) => void; onError: (m: string) => void
}) {
  const [tab, setTab] = useState<Tab>('briefing')
  const b = briefing
  const suggestions = Object.fromEntries((state?.suggested_tasks ?? []).map((s) => [s.id, s]))
  const approve = async (sid: string) => {
    const s = suggestions[sid]
    if (!s) return
    try { await api.approveSuggestion(s.id, s.suggested_resource_id) } catch (e) { onError((e as Error).message) }
  }

  return (
    <Panel title="תדריך למפקד" icon={<Bot size={14} className="text-violet-400" />} className="h-full" bodyClass="flex flex-col"
      actions={<>
        {loading && <Loader2 size={13} className="animate-spin text-violet-300" />}
        {b && (b.source === 'ai'
          ? <Tag tone="violet"><Bot size={11} />מודל שפה</Tag>
          : <Tag tone="amber"><Cpu size={11} />תדריך גיבוי (ללא מודל)</Tag>)}
      </>}>
      <div className="flex gap-1 border-b border-ops-border px-2 pt-1.5">
        {([['briefing', 'תדריך'], ['incidents', `תקריות (${state?.incidents.length ?? 0})`], ['forecast', `תחזית לשעה הקרובה (${state?.forecast.length ?? 0})`]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`rounded-t px-2.5 py-1 text-[11px] font-medium ${tab === k ? 'bg-ops-panel2 text-white' : 'text-ops-muted hover:text-slate-200'}`}>{l}</button>
        ))}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2.5 text-[11px]">
        {tab === 'briefing' && (!b ? <Empty>התדריך יופיע אחרי שיתקבל האירוע הראשון.</Empty> : <div className="space-y-3">
          <div className="text-[10px] text-ops-muted">נכון לשעה {fmtTime(b.generated_at)}{b.error && <span className="text-amber-300"> · המודל לא זמין, מוצג תדריך גיבוי ({b.error})</span>}</div>

          <section>
            <h4 className="mb-1 font-semibold text-slate-300">שלושת האירועים הקריטיים</h4>
            <div className="grid gap-1.5 md:grid-cols-3">
              {b.top_critical.map((t, n) => {
                const ev = state?.events.find((e) => e.id === t.event_ids[0])
                const band = ev ? scoreBand(ev.risk.score) : 'high'
                return (
                  <div key={n} className="rounded border border-ops-border bg-ops-panel2 p-2">
                    <div className="mb-0.5 flex items-center gap-1"><span className="font-bold text-orange-300">#{n + 1}</span><LevelBadge level={band}>{BAND_LABEL[band]}</LevelBadge><IdLinks ids={t.event_ids} onSelect={onSelect} /></div>
                    <div className="leading-snug text-slate-200">{t.text}</div>
                  </div>
                )
              })}
            </div>
          </section>

          {b.unassigned_critical_tasks > 0 && <div className="flex items-center gap-2 rounded border border-red-500/50 bg-red-500/10 p-2 font-semibold text-red-200">
            <AlertTriangle size={14} />{b.unassigned_critical_tasks} משימות קריטיות ללא גורם מטפל
          </div>}

          {b.expected_impacts.length > 0 && <section>
            <h4 className="mb-1 flex items-center gap-1 font-semibold text-slate-300"><TrendingDown size={12} />מה צפוי להיפגע</h4>
            {b.expected_impacts.map((x, i) => (
              <div key={i} className="mb-1 flex items-start gap-2 rounded border border-amber-500/20 bg-amber-500/5 p-2">
                <Tag tone={x.within_minutes === 0 ? 'red' : 'amber'}><Clock size={10} />{x.within_minutes === 0 ? 'כבר עכשיו' : `בעוד ~${x.within_minutes} דק׳`}</Tag>
                <span className="text-slate-200">{x.text}</span>
              </div>))}
          </section>}

          {b.unverified.length > 0 && <section>
            <h4 className="mb-1 flex items-center gap-1 font-semibold text-slate-300"><ShieldQuestion size={12} />מידע לא מאומת</h4>
            {b.unverified.map((u, i) => (
              <div key={i} className={`mb-1 rounded border p-2 ${u.suspected_deepfake ? 'border-red-500/40 bg-red-500/5' : 'border-ops-border'}`}>
                {u.suspected_deepfake && <Tag tone="red">חשד ל-Deepfake</Tag>} <span className="text-slate-200">{u.text}</span> <IdLinks ids={u.event_ids} onSelect={onSelect} />
              </div>))}
          </section>}

          {b.decision_options.length > 0 && <section>
            <h4 className="mb-1 font-semibold text-slate-300">החלטות שעומדות בפניך</h4>
            {b.decision_options.map((d) => {
              const pending = !!suggestions[d.suggestion_id]
              return (
                <div key={d.suggestion_id} className="mb-1.5 rounded border border-ops-border bg-ops-panel2/60 p-2">
                  <div className="mb-1 flex items-center gap-1 font-semibold text-slate-100">{d.decision}<IdLinks ids={d.event_ids} onSelect={onSelect} /></div>
                  <div className="grid gap-1 md:grid-cols-2">
                    {d.options.map((o, i) => (
                      <div key={i} className="rounded bg-ops-bg p-1.5">
                        <div className="font-semibold text-sky-200">{o.option}</div>
                        <div className="text-emerald-300">+ {o.upside}</div>
                        <div className="text-rose-300">− {o.cost}</div>
                      </div>))}
                  </div>
                  <div className="mt-1.5 flex justify-end">
                    {pending
                      ? <Button variant="success" onClick={() => approve(d.suggestion_id)}><Check size={12} />אישור וביצוע עכשיו</Button>
                      : <Tag tone="green">אושרה</Tag>}
                  </div>
                </div>)
            })}
          </section>}
        </div>)}

        {tab === 'incidents' && (!state?.incidents.length ? <Empty>אין תקריות.</Empty> : state.incidents.map((i) => {
          const band = scoreBand(i.score)
          return (
            <div key={i.id} className="mb-1.5 rounded border border-ops-border p-2">
              <div className="flex flex-wrap items-center gap-1">
                <Layers size={12} className="text-violet-300" /><b className="text-slate-100">{i.label}</b>
                <LevelBadge level={band}>{BAND_LABEL[band]} · {Math.round(i.score)}</LevelBadge>
                {i.standalone ? <Tag>אירוע בודד</Tag> : <Tag tone="violet">{i.event_ids.length} אירועים מקושרים</Tag>}
              </div>
              <div className="mt-0.5">אירועים: <IdLinks ids={i.event_ids} onSelect={onSelect} /> · מוביל: <IdLinks ids={[i.lead_event_id]} onSelect={onSelect} /></div>
              {i.explanation && <div className="mt-0.5 text-ops-muted">למה קושרו: {i.explanation}</div>}
            </div>)
        }))}

        {tab === 'forecast' && (!state?.forecast.length ? <Empty>אין שירותים שצפויים להיפגע בשעה הקרובה.</Empty> : state.forecast.map((f) => (
          <div key={f.service_id} className={`mb-1.5 rounded border p-2 ${f.already_likely ? 'border-red-500/40 bg-red-500/5' : 'border-amber-500/30 bg-amber-500/5'}`}>
            <div className="flex flex-wrap items-center gap-1">
              <b className="text-slate-100">{f.service_name}</b>
              <Tag tone={f.already_likely ? 'red' : 'amber'}><Clock size={10} />{f.already_likely ? 'כנראה כבר נפגע, ללא דיווח' : `בעוד ~${f.within_minutes} דק׳`}</Tag>
              <Tag>{fmtNum(f.population)} תושבים</Tag>
              <Tag>ודאות {Math.round(f.confidence * 100)}%</Tag>
              <Tag>פגיעה צפויה {Math.round(f.expected_degradation * 100)}%</Tag>
            </div>
            <div className="mt-0.5 text-slate-300">{f.text}</div>
            <div className="mt-0.5 text-ops-muted">מקור: <IdLinks ids={f.event_ids} onSelect={onSelect} /></div>
          </div>)))}
      </div>
    </Panel>
  )
}
