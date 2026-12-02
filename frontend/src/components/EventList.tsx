import { useState } from 'react'
import { AlertTriangle, Bot, Cloud, Flame, Layers, Megaphone, Radio, ShieldAlert, Siren, Users, Zap } from 'lucide-react'
import type { ReactNode } from 'react'
import type { CEvent, State } from '../types'
import { BAND_LABEL, CATEGORY_LABEL, EVENT_STATUS, FLAG_LABEL, fmtNum, fmtTime, label, LEVEL_COLOR, scoreBand, SOURCE_LABEL } from '../utils'
import { Empty, LevelBadge, Panel, Tag } from './ui'

export const CATEGORY_ICON: Record<string, ReactNode> = {
  cyber: <ShieldAlert size={14} />, infrastructure: <Zap size={14} />, communications: <Radio size={14} />,
  security: <Siren size={14} />, load: <Users size={14} />, emergency: <Flame size={14} />,
  disinformation: <Megaphone size={14} />,
}

const sel = 'rounded border border-ops-border bg-ops-bg px-1.5 py-1 text-[11px] text-slate-300 outline-none'

/** Ranked list: events in the order the backend sends them (highest risk first). */
export function EventList({ state, selected, onSelect }: { state: State | null; selected: string | null; onSelect: (id: string) => void }) {
  const [cat, setCat] = useState('')
  const [band, setBand] = useState('')
  const [status, setStatus] = useState('')
  const incidents = Object.fromEntries((state?.incidents ?? []).map((i) => [i.id, i]))
  const list = (state?.events ?? [])
    .filter((e) => !cat || e.category === cat)
    .filter((e) => !band || scoreBand(e.risk.score) === band)
    .filter((e) => !status || e.status === status)

  return (
    <Panel title={`אירועים לפי סדר עדיפות (${list.length})`} icon={<AlertTriangle size={14} className="text-orange-400" />}
      className="h-full" bodyClass="flex flex-col">
      <div className="flex flex-wrap gap-1.5 border-b border-ops-border px-3 py-2">
        <select className={sel} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="סינון לפי קטגוריה">
          <option value="">כל הקטגוריות</option>
          {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={sel} value={band} onChange={(e) => setBand(e.target.value)} aria-label="סינון לפי חומרה">
          <option value="">כל רמות הסיכון</option>
          {['critical', 'high', 'medium', 'low'].map((l) => <option key={l} value={l}>{BAND_LABEL[l]}</option>)}
        </select>
        <select className={sel} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="סינון לפי סטטוס">
          <option value="">כל הסטטוסים</option>
          {Object.entries(EVENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {!state?.events.length && <Empty>אין אירועים. לחצו <b>הפעלת תרחיש</b> כדי לטעון את תרחיש ההדגמה.</Empty>}
        {list.map((e, n) => <Row key={e.id + e.risk.score} e={e} rank={state!.priority.indexOf(e.id) + 1 || n + 1}
          incidentLabel={e.incident_id ? incidents[e.incident_id]?.label : undefined}
          active={selected === e.id} onClick={() => onSelect(e.id)} />)}
      </div>
    </Panel>
  )
}

function Row({ e, rank, incidentLabel, active, onClick }: { e: CEvent; rank: number; incidentLabel?: string; active: boolean; onClick: () => void }) {
  const band = scoreBand(e.risk.score)
  const flags = e.confidence.flags
  return (
    <button onClick={onClick}
      className={`flash-in block w-full border-b border-ops-border/70 px-3 py-2 text-right transition hover:bg-slate-700/20 ${active ? 'bg-sky-500/10' : ''}`}>
      <div className="flex items-start gap-2">
        <div className="flex w-12 shrink-0 flex-col items-center rounded border py-1"
          style={{ borderColor: LEVEL_COLOR[band] + '70', background: LEVEL_COLOR[band] + '15' }}>
          <span className="text-base font-bold leading-none" style={{ color: LEVEL_COLOR[band] }}>{Math.round(e.risk.score)}</span>
          <span className="mt-0.5 text-[9px] text-ops-muted">ציון</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[10px] text-ops-muted">
            <span className="font-bold text-slate-400">#{rank}</span>
            <span className="text-slate-400">{CATEGORY_ICON[e.category]}</span>
            <span className="font-mono">{e.id}</span>·<span>{fmtTime(e.timestamp)}</span>·<span>{label(SOURCE_LABEL, e.source)}</span>
          </div>
          <div className="truncate text-xs font-semibold text-slate-100" title={e.title}>{e.title}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <LevelBadge level={band}>{BAND_LABEL[band]}</LevelBadge>
            <Tag>{label(CATEGORY_LABEL, e.category)}</Tag>
            <Tag tone={e.status === 'resolved' ? 'green' : 'slate'}>{label(EVENT_STATUS, e.status)}</Tag>
            {flags.includes('suspected_disinformation') && <Tag tone="red"><Bot size={10} />{FLAG_LABEL.suspected_disinformation}</Tag>}
            {flags.includes('needs_verification') && <Tag tone="amber">{FLAG_LABEL.needs_verification}</Tag>}
            {!flags.includes('needs_verification') && flags.includes('unverified') && <Tag tone="amber">{FLAG_LABEL.unverified}</Tag>}
            {e.duplicate_of.length > 0 && <Tag tone="slate"><Cloud size={10} />כפול של {e.duplicate_of.join(', ')}</Tag>}
            {incidentLabel && e.related_event_ids.length > 0 && <Tag tone="violet" title={incidentLabel}><Layers size={10} />{e.incident_id}</Tag>}
            {e.affected_population ? <Tag tone="sky"><Users size={10} />{fmtNum(e.affected_population)}</Tag> : null}
          </div>
          <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-ops-muted">{e.risk.explanation}</div>
        </div>
      </div>
    </button>
  )
}
