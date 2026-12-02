import { useState, type ReactNode } from 'react'
import {
  Activity, AlertOctagon, CheckCircle2, Cpu, FileWarning, History, KeyRound, Pause, Play, RotateCcw,
  Send, ShieldAlert, ShieldCheck, ShieldOff, Terminal, Upload, XCircle,
} from 'lucide-react'
import type { State } from '../../types'
import { api } from '../../services/api'
import { BAND_LABEL, LEVEL_COLOR, scoreBand } from '../../utils'
import { Button, Empty, LevelBadge, Panel, Tag } from '../ui'
import { LineChart, Sparkline } from './Charts'
import { DETECT_AT, SUSPICIOUS_AT } from '../../cyber/detection'
import { canContain, LIFECYCLE, PHASE_LABEL } from '../../cyber/engine'
import { ATTACK_TYPES, CITY_HALL, PROFILES } from '../../cyber/profiles'
import type { CyberAlert, MetricKey, Phase, SimState } from '../../cyber/types'
import type { CyberSim } from '../../cyber/useCyberSim'

const PHASE_COLOR: Record<Phase, string> = {
  idle: '#64748b', normal: '#22c55e', suspicious: '#eab308', detected: '#f97316',
  active: '#ef4444', containment: '#38bdf8', recovery: '#22c55e',
}
const t = (iso: string) => new Date(iso).toLocaleTimeString('he-IL', { hour12: false })

export function CyberMonitor({ cyber, state, onError }: { cyber: CyberSim; state: State | null; onError: (m: string) => void }) {
  const { sim } = cyber
  const last = sim.telemetry[sim.telemetry.length - 1]
  const series = (k: MetricKey) => sim.telemetry.map((x) => x[k])
  const flagged = new Set(sim.lastDetection?.hits.map((h) => h.metric) ?? [])
  const isFlagged = (...k: MetricKey[]) => k.some((m) => flagged.has(m))

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <ControlBar cyber={cyber} />

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <ScoreCard sim={sim} />
        <Metric icon={<Activity size={14} />} label="תעבורת רשת נכנסת" value={last?.inboundMbps} unit="Mbps" color="#38bdf8"
          values={series('inboundMbps')} alert={isFlagged('inboundMbps', 'uniqueSources')}
          sub={last ? `${last.uniqueSources.toLocaleString('he-IL')} כתובות מקור` : ''} />
        <Metric icon={<KeyRound size={14} />} label="ניסיונות התחברות כושלים" value={Math.floor(sim.failedLoginsTotal)} unit="מצטבר" color="#f97316"
          values={series('failedLoginsPerMin')} alert={isFlagged('failedLoginsPerMin', 'accountLockouts')}
          sub={last ? `${last.failedLoginsPerMin} לדקה · ${last.accountLockouts} חשבונות ננעלו` : ''} />
        <Metric icon={<Cpu size={14} />} label="עומס מעבד (שרתים)" value={last?.cpu} unit="%" color="#a78bfa"
          values={series('cpu')} max={100} alert={isFlagged('cpu')} sub="ממוצע שרתי העירייה" />
        <Metric icon={<Upload size={14} />} label="נתונים יוצאים" value={last?.outboundMbps} unit="Mbps" color="#f472b6"
          values={series('outboundMbps')} alert={isFlagged('outboundMbps', 'newExternalDest')}
          sub={last ? `${last.newExternalDest} יעדים חיצוניים חדשים` : ''} />
        <Metric icon={<FileWarning size={14} />} label="שינויי קבצים" value={last?.fileModsPerSec} unit="לשנייה" color="#facc15"
          values={series('fileModsPerSec')} alert={isFlagged('fileModsPerSec', 'renamedEncrypted')}
          sub={last ? `${last.renamedEncrypted} קבצים עם סיומת מוצפנת` : ''} />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 xl:grid-cols-12">
        <div className="flex min-h-0 flex-col gap-2 xl:col-span-5">
          <Panel title="תעבורת רשת חיה (60 שניות אחרונות)" icon={<Activity size={14} className="text-sky-400" />}
            actions={<Legend items={[['נכנסת', '#38bdf8'], ['יוצאת', '#f472b6']]} />}>
            <div className="p-2">
              {sim.telemetry.length < 2 ? <Empty>לחצו <b>התחלה</b> כדי להתחיל לייצר טלמטריה מדומה.</Empty>
                : <LineChart unit=" Mbps" series={[
                  { label: 'נכנסת', color: '#38bdf8', values: series('inboundMbps') },
                  { label: 'יוצאת', color: '#f472b6', values: series('outboundMbps') },
                ]} />}
            </div>
          </Panel>
          <Panel title="ציון איום לאורך זמן" icon={<ShieldAlert size={14} className="text-orange-400" />}
            actions={<span className="text-[10px] text-ops-muted">סף חשד {SUSPICIOUS_AT} · סף זיהוי {DETECT_AT}</span>}>
            <div className="p-2">
              {sim.scoreHistory.length < 2 ? <Empty>אין נתונים עדיין.</Empty>
                : <LineChart height={110} max={100} threshold={{ value: DETECT_AT, label: `סף זיהוי ${DETECT_AT}` }}
                  series={[{ label: 'ציון', color: LEVEL_COLOR[scoreBand(sim.score)], values: sim.scoreHistory }]} />}
            </div>
          </Panel>
        </div>

        <div className="min-h-[420px] xl:col-span-4 xl:min-h-0">
          <AlertPanel cyber={cyber} state={state} onError={onError} />
        </div>

        <div className="flex min-h-0 flex-col gap-2 xl:col-span-3">
          <div className="h-[260px] xl:h-auto xl:min-h-0 xl:flex-[4]"><AttackTimeline sim={sim} /></div>
          <div className="h-[360px] xl:h-auto xl:min-h-0 xl:flex-[6]"><EventLog sim={sim} /></div>
        </div>
      </div>
      <footer className="text-center text-[10px] text-ops-muted">
        כל הטלמטריה, המתקפות וההתראות במסך זה מדומות ונוצרות בדפדפן בלבד · לא מתבצעת סריקה או תקיפה של רשת אמיתית · כתובות IP מטווחי תיעוד (RFC 5737)
      </footer>
    </main>
  )
}

function Legend({ items }: { items: [string, string][] }) {
  return <div className="flex gap-2 text-[10px] text-ops-muted">{items.map(([l, c]) => (
    <span key={l} className="flex items-center gap-1"><span className="h-0.5 w-3" style={{ background: c }} />{l}</span>))}</div>
}

function ControlBar({ cyber }: { cyber: CyberSim }) {
  const { sim } = cyber
  const idx = LIFECYCLE.indexOf(sim.phase)
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-lg border border-ops-border bg-ops-panel px-3 py-2">
      <div className="flex items-center gap-2">
        <ShieldAlert size={16} className="text-sky-400" />
        <span className="text-sm font-bold">ניטור איומי סייבר חי</span>
        <Tag tone="amber">סימולציה · נתונים מדומים</Tag>
      </div>
      <label className="flex items-center gap-1 text-[11px] text-ops-muted">סוג מתקפה:
        <select value={sim.attack} disabled={sim.phase !== 'idle'} onChange={(e) => cyber.selectAttack(e.target.value as typeof sim.attack)}
          className="rounded border border-ops-border bg-ops-bg px-1.5 py-1 text-[11px] text-slate-200 disabled:opacity-60">
          {ATTACK_TYPES.map((a) => <option key={a} value={a}>{PROFILES[a].label}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-1">
        {sim.running
          ? <Button onClick={cyber.pause}><Pause size={13} />השהיה</Button>
          : <Button variant="primary" onClick={cyber.start}><Play size={13} />{sim.phase === 'idle' ? 'התחלה' : 'המשך'}</Button>}
        <Button variant="success" onClick={cyber.contain} disabled={!canContain(sim) || !sim.running}
          title="בידוד וחסימה מדומים"><ShieldCheck size={13} />הכלה</Button>
        <Button onClick={cyber.reset} disabled={sim.phase === 'idle'}><RotateCcw size={13} />איפוס</Button>
      </div>
      <ol className="ms-auto flex flex-wrap items-center gap-1 text-[10px]">
        {LIFECYCLE.map((p, i) => {
          const done = idx >= 0 && i < idx, current = p === sim.phase
          return (
            <li key={p} className="flex items-center gap-1">
              <span className={`rounded border px-1.5 py-0.5 font-semibold ${current ? 'text-white' : done ? 'text-slate-300' : 'text-ops-muted'}`}
                style={{ borderColor: current ? PHASE_COLOR[p] : '#1e2a44', background: current ? PHASE_COLOR[p] + '30' : 'transparent' }}>
                {current && sim.running && <span className="me-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: PHASE_COLOR[p] }} />}
                {PHASE_LABEL[p]}
              </span>
              {i < LIFECYCLE.length - 1 && <span className="text-ops-muted">←</span>}
            </li>)
        })}
      </ol>
      <span className="font-mono text-[11px] text-ops-muted">שנייה {sim.tick}</span>
    </section>
  )
}

function ScoreCard({ sim }: { sim: SimState }) {
  const band = scoreBand(sim.score)
  const color = sim.phase === 'idle' ? '#64748b' : LEVEL_COLOR[band]
  return (
    <div className="relative overflow-hidden rounded-lg border bg-ops-panel px-3 py-2.5" style={{ borderColor: sim.score >= DETECT_AT ? color : '#1e2a44' }}>
      <div className="absolute inset-y-0 right-0 w-1" style={{ background: color }} />
      <div className="flex items-center justify-between text-[11px] font-semibold text-ops-muted">ציון איום דינמי<ShieldAlert size={14} style={{ color }} /></div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-3xl font-bold" style={{ color }}>{sim.score}</span>
        <span className="text-[11px] text-ops-muted">/ 100</span>
        {sim.phase !== 'idle' && <LevelBadge level={band}>{BAND_LABEL[band]}</LevelBadge>}
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-slate-700/50"><div className="h-full transition-all" style={{ width: `${sim.score}%`, background: color }} /></div>
      <div className="mt-1 text-[11px]" style={{ color: PHASE_COLOR[sim.phase] }}>שלב: {PHASE_LABEL[sim.phase]}</div>
    </div>
  )
}

function Metric({ icon, label, value, unit, color, values, alert, sub, max }: {
  icon: ReactNode; label: string; value: number | undefined; unit: string; color: string; values: number[]; alert: boolean; sub: ReactNode; max?: number
}) {
  return (
    <div className={`relative overflow-hidden rounded-lg border bg-ops-panel px-3 py-2 ${alert ? 'border-red-500/60' : 'border-ops-border'}`}>
      <div className="flex items-center justify-between text-[11px] font-semibold text-ops-muted">
        {label}<span style={{ color }}>{icon}</span>
      </div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-xl font-bold text-white">{value ?? '—'}</span><span className="text-[10px] text-ops-muted">{unit}</span>
        <span className="ms-auto">{value !== undefined && (alert ? <Tag tone="red">חריג</Tag> : <Tag tone="green">תקין</Tag>)}</span>
      </div>
      <Sparkline values={values} color={alert ? '#ef4444' : color} max={max} />
      <div className="truncate text-[10px] text-ops-muted">{sub}</div>
    </div>
  )
}

function AlertPanel({ cyber, state, onError }: { cyber: CyberSim; state: State | null; onError: (m: string) => void }) {
  const { sim } = cyber
  const a = sim.alert
  if (!a) {
    const hits = sim.lastDetection?.hits ?? []
    return (
      <Panel title="התראות זיהוי איומים" icon={<AlertOctagon size={14} className="text-red-400" />} className="h-full" bodyClass="overflow-y-auto scroll-thin p-3">
        <div className="mb-3 rounded border border-ops-border bg-ops-panel2 p-3 text-center">
          <ShieldCheck size={26} className="mx-auto mb-1" style={{ color: PHASE_COLOR[sim.phase] }} />
          <div className="text-sm font-semibold" style={{ color: PHASE_COLOR[sim.phase] }}>{sim.phase === 'idle' ? 'הניטור לא פעיל' : PHASE_LABEL[sim.phase]}</div>
          <div className="text-[11px] text-ops-muted">אין התראה פעילה. התראה נוצרת רק כשציון האיום עובר את סף הזיהוי ({DETECT_AT}).</div>
        </div>
        <h4 className="mb-1 text-[11px] font-semibold text-slate-300">חוקי זיהוי שפעילים עכשיו</h4>
        {hits.length === 0 ? <div className="text-[11px] text-ops-muted">אף חוק לא הופעל. הפעילות בטווח התקין.</div>
          : hits.map((h) => <Evidence key={h.id} h={h} />)}
      </Panel>
    )
  }
  return <AlertCard a={a} cyber={cyber} state={state} onError={onError} />
}

function Evidence({ h }: { h: CyberAlert['evidence'][number] }) {
  const ratio = h.baseline > 0 ? `×${(h.value / h.baseline).toFixed(1)} מהבסיס` : `בסיס ${h.baseline}`
  return (
    <div className="mb-1 flex items-center gap-2 rounded border border-ops-border/70 px-2 py-1 text-[11px]">
      <span className="flex-1 text-slate-200">{h.label}</span>
      <span className="font-mono text-red-300">{h.value} {h.unit}</span>
      <span className="text-[10px] text-ops-muted">{ratio} · סף {h.threshold}</span>
      <Tag tone="red">+{h.points}</Tag>
    </div>
  )
}

function AlertCard({ a, cyber, state, onError }: { a: CyberAlert; cyber: CyberSim; state: State | null; onError: (m: string) => void }) {
  const { sim } = cyber
  const [sending, setSending] = useState(false)
  const p = PROFILES[a.attackType]
  const svcName = (id: string) => state?.services.find((s) => s.id === id)?.name ?? id
  const sevBand = a.severity === 'critical' ? 'critical' : 'high'
  const verLabel = { unverified: 'לא מאומת — זוהה אוטומטית, נדרש אימות אנליסט SOC', confirmed: 'אומת על ידי אנליסט', false_positive: 'סומן כהתראת שווא' }[a.verification]

  const submit = async () => {
    setSending(true)
    try {
      const id = `SIM-CY-${Date.now().toString(36).toUpperCase()}`
      const base = state?.generated_at ? Date.parse(state.generated_at) + 60_000 : Date.now()
      await api.postEvent({
        id,
        timestamp: isoWithOffset(new Date(base)),
        source: 'soc',
        source_reliability: 0.8,
        category: 'cyber',
        title: `[סימולציה] ${p.short}: ${a.target}`,
        description: `אירוע מדומה ממסך ניטור הסייבר (לא מתקפה אמיתית). ציון איום ${a.score}. ראיות: ${a.evidence.map((h) => `${h.label} ${h.value} ${h.unit}`).join('; ')}.`,
        location: CITY_HALL,
        affected_services: a.serviceIds,
        severity_reported: a.severity === 'critical' ? 5 : 4,
        verified: a.verification === 'confirmed',
        status: 'new',
        raw: { simulated: true, generator: 'frontend-cyber-monitor', attack_type: a.attackType, threat_score: a.score, rules: a.evidence.map((h) => h.id) },
      })
      cyber.markSubmitted(id)
    } catch (e) { onError((e as Error).message) } finally { setSending(false) }
  }

  return (
    <Panel title="התראת זיהוי איום" icon={<AlertOctagon size={14} className="text-red-400" />} className="h-full"
      bodyClass="overflow-y-auto scroll-thin p-3" actions={<Tag tone="amber">סימולציה</Tag>}>
      <div className="mb-2 rounded border p-2" style={{ borderColor: LEVEL_COLOR[sevBand], background: LEVEL_COLOR[sevBand] + '14' }}>
        <div className="flex flex-wrap items-center gap-1.5">
          <ShieldAlert size={16} style={{ color: LEVEL_COLOR[sevBand] }} />
          <span className="text-sm font-bold text-white">{p.label}</span>
          <LevelBadge level={sevBand}>{BAND_LABEL[sevBand]}</LevelBadge>
          <Tag tone="red">ציון {a.score}</Tag>
        </div>
        <div className="mt-0.5 text-[11px] text-slate-300">נגד {a.target}</div>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
        <Field k="סוג מתקפה (זוהה מהראיות)">{p.short}</Field>
        <Field k="זמן זיהוי">{t(a.detectedAt)}</Field>
        <Field k="חומרה">{a.severity === 'critical' ? 'קריטית — מתקפה פעילה' : 'גבוהה'}</Field>
        <Field k="מערכת עירונית מותקפת">{a.target}</Field>
        <div className="col-span-2">
          <dt className="text-[10px] text-ops-muted">שירותי עיר שעלולים להיפגע</dt>
          <dd className="mt-0.5 flex flex-wrap gap-1">{a.serviceIds.map((s) => <Tag key={s} tone="amber">{svcName(s)}</Tag>)}</dd>
          <dd className="mt-0.5 text-[10px] text-ops-muted">{p.serviceNote}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[10px] text-ops-muted">סטטוס אימות</dt>
          <dd className="mt-0.5 flex flex-wrap items-center gap-1">
            <Tag tone={a.verification === 'confirmed' ? 'green' : a.verification === 'false_positive' ? 'slate' : 'amber'}>{verLabel}</Tag>
            {a.verification === 'unverified' && <>
              <Button variant="success" onClick={() => cyber.setVerification('confirmed')}><CheckCircle2 size={12} />אימות</Button>
              <Button variant="ghost" onClick={() => cyber.setVerification('false_positive')}><XCircle size={12} />התראת שווא</Button>
            </>}
          </dd>
        </div>
      </dl>

      <h4 className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">ראיות תומכות</h4>
      {a.evidence.map((h) => <Evidence key={h.id} h={h} />)}

      <h4 className="mb-1 mt-3 text-[11px] font-semibold text-slate-300">תגובה מומלצת (דורשת אישור)</h4>
      <ol className="list-decimal space-y-0.5 pr-4 text-[11px] text-slate-200">{a.response.map((r) => <li key={r}>{r}</li>)}</ol>

      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-ops-border pt-2">
        <Button variant="success" onClick={cyber.contain} disabled={!canContain(sim) || !sim.running}><ShieldOff size={12} />הכלה מדומה</Button>
        {a.submittedEventId
          ? <Tag tone="green">נשלח ל-Cloud-9 כאירוע {a.submittedEventId}</Tag>
          : <Button variant="primary" onClick={submit} disabled={sending || a.verification === 'false_positive'}
            title="יוצר אירוע סייבר מדומה דרך POST /events הקיים, כדי שיופיע במסך השליטה"><Send size={12} />שליחה כאירוע מדומה ל-Cloud-9</Button>}
      </div>
      <p className="mt-1 text-[10px] text-ops-muted">השליחה יוצרת אירוע מסומן "[סימולציה]" בשרת הקיים. בלי שליחה, ההתראה נשארת רק במסך הזה.</p>
    </Panel>
  )
}

function Field({ k, children }: { k: string; children: ReactNode }) {
  return <div><dt className="text-[10px] text-ops-muted">{k}</dt><dd className="text-slate-100">{children}</dd></div>
}

function AttackTimeline({ sim }: { sim: SimState }) {
  return (
    <Panel title="התקדמות המתקפה" icon={<History size={14} className="text-sky-400" />} className="h-full" bodyClass="overflow-y-auto scroll-thin p-2">
      {sim.timeline.length === 0 && <Empty>השלבים יופיעו כאן.</Empty>}
      <ol className="relative border-r border-ops-border pr-3">
        {sim.timeline.map((e, i) => (
          <li key={i} className="mb-2">
            <span className="absolute -right-[5px] mt-1 h-2.5 w-2.5 rounded-full" style={{ background: PHASE_COLOR[e.phase] }} />
            <div className="flex items-center gap-1.5 text-[11px]">
              <span className="font-semibold" style={{ color: PHASE_COLOR[e.phase] }}>{PHASE_LABEL[e.phase]}</span>
              <span className="font-mono text-[10px] text-ops-muted">{t(e.time)}</span>
            </div>
            <div className="text-[10px] text-slate-300">{e.note}</div>
          </li>))}
      </ol>
    </Panel>
  )
}

const LOG_CLS = { info: 'text-slate-400', warn: 'text-amber-300', alert: 'text-red-300', success: 'text-emerald-300' }

function EventLog({ sim }: { sim: SimState }) {
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  const logs = onlyAlerts ? sim.logs.filter((l) => l.level !== 'info') : sim.logs
  return (
    <Panel title="יומן אירועי אבטחה (בזמן אמת)" icon={<Terminal size={14} className="text-emerald-400" />} className="h-full"
      actions={<label className="flex items-center gap-1 text-[10px] text-ops-muted"><input type="checkbox" checked={onlyAlerts} onChange={(e) => setOnlyAlerts(e.target.checked)} />חריגים בלבד</label>}>
      <div className="scroll-thin h-full overflow-y-auto bg-[#060a12] px-2 py-1 font-mono text-[10.5px] leading-relaxed">
        {logs.length === 0 && <div className="py-4 text-center font-sans text-ops-muted">היומן ריק.</div>}
        {logs.map((l) => (
          <div key={l.id} className="flash-in flex gap-1.5 border-b border-white/5 py-0.5">
            <span className="shrink-0 text-ops-muted" dir="ltr">{t(l.time)}</span>
            <span className={`w-16 shrink-0 truncate ${LOG_CLS[l.level]}`} dir="ltr">[{l.source}]</span>
            <span className={`min-w-0 flex-1 ${LOG_CLS[l.level]}`}>{l.message}</span>
          </div>))}
      </div>
    </Panel>
  )
}

/** ISO 8601 with the local UTC offset, e.g. 2026-12-03T10:24:00+02:00 (what the backend examples use). */
function isoWithOffset(d: Date): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
}
