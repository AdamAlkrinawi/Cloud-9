import { useEffect, useMemo, useRef, useState } from 'react'
import { post } from '../api'
import { thousands } from '../util'
import DependencyGraph from './DependencyGraph'
import FutureMap, { lostAt } from './FutureMap'
import { Icon, Spinner } from './icons'

// Two futures of the next hour from the same live state (POST /plan, ml/plan.py): as things stand, and with the city's
// backup units placed by the ML where they cut the projected harm most. Each future is a map (who loses what, minute by
// minute) and the dependency graph (the cascade that does it). The clock plays both at once. A judge can take a unit
// away: the ML places what is left again, and the local AI says in one checked sentence what that costs.
// Sending the plan is the commander's click (POST /tasks), like anywhere else.
const MINUTE_MS = 160                 // one minute of the future per 160 ms: the hour in about ten seconds
const UNIT_WORD = { generator: 'גנרטור', backup_facility: 'מוקד חלופי' }

// the dependency graph's state at minute t of one future: what is down by then, what is still to come, what a unit runs
function graphState(state, future, t) {
  if (!future) return state
  const restored = future.restored || {}
  const hit = new Map(), later = new Map()
  for (const i of future.timeline || []) {
    if (i.restored_by) continue
    if (i.minute <= t) hit.set(i.service_id, i)
    else if (!later.has(i.service_id)) later.set(i.service_id, i)
  }
  const conf = Object.fromEntries((state.forecast || []).map((f) => [f.service_id, f.confidence]))
  const services = (state.services || []).map((s) => {
    const back = restored[s.id] != null && t >= restored[s.id]
    if (back) return { ...s, status: 'ok', protected: true }
    const h = hit.get(s.id)
    if (h) return { ...s, status: h.level >= 0.8 ? 'down' : 'degraded', protected: false }
    return { ...s, status: later.has(s.id) ? 'at_risk' : 'ok', protected: false }
  })
  const forecast = [...later.values()].filter((i) => (i.chain || []).length > 1).map((i) => ({
    service_id: i.service_id, service_name: i.name, chain: i.chain, within_minutes: i.minute - t, already_likely: false,
    confidence: conf[i.service_id] ?? null, event_ids: [], text: '',
  }))
  return { ...state, services, forecast }
}

function Curve({ a, b, t }) {
  const max = Math.max(1, ...a, ...b)
  const pts = (c) => c.map((v, i) => `${(i / (c.length - 1)) * 100},${30 - (v / max) * 28}`).join(' ')
  return (
    <svg className="fut-curve" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts(a)} className="fut-curve__a" />
      <polyline points={pts(b)} className="fut-curve__b" />
      <line x1={(t / 60) * 100} x2={(t / 60) * 100} y1="0" y2="30" className="fut-curve__now" />
    </svg>
  )
}

function Pane({ side, title, state, future, t, assignments, sync }) {
  const { areas, city } = lostAt(future?.timeline, t, future?.restored || {})
  // residents without each service, neighbourhood by neighbourhood (so a difference in water shows, even if power is out on both sides)
  const per = new Map()
  for (const a of state.city?.areas || []) for (const w of areas.get(a.name) || []) per.set(w, (per.get(w) || 0) + (a.population || 0))
  const gs = useMemo(() => graphState(state, future, t), [state, future, t])
  return (
    <section className={`fut-pane fut-pane--${side}`} aria-label={title}>
      <header className="fut-pane__head">
        <h3>{title}</h3>
        <span className="fut-pane__now">
          {per.size > 0
            ? [...per.entries()].sort((x, y) => y[1] - x[1]).map(([w, n], i) => <span key={w}>{i > 0 && ' · '}בלי {w}: <b className="num">{thousands(n)}</b></span>)
            : 'אין שכונה בלי שירות'}
          {city.size > 0 && <> · כל העיר: אין {[...city.values()].map((c) => c.word).join(', ')}</>}
        </span>
      </header>
      <div className="fut-pane__body">
        <FutureMap state={state} future={future} t={t} assignments={assignments} sync={sync} label={title} />
        <div className="fut-pane__graph"><DependencyGraph state={gs} compact /></div>
      </div>
    </section>
  )
}

export default function FuturesView({ state, toast, onClose }) {
  const [exclude, setExclude] = useState([])
  const [plan, setPlan] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [said, setSaid] = useState(null)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [sending, setSending] = useState(false)
  const sync = useRef({ maps: new Set(), busy: false }).current

  // the plan depends on the reports, the services, the forecast and the tasks (not on where units are this second)
  const key = JSON.stringify([state.scenario_id, (state.events || []).length, (state.services || []).map((s) => [s.id, s.status]),
    (state.forecast || []).map((f) => [f.service_id, f.within_minutes]), (state.tasks || []).map((x) => [x.id, x.status, x.resource_id]), exclude])
  useEffect(() => {
    let gone = false
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const p = await post('/plan', { exclude })
        if (gone) return
        setPlan(p); setError(null); setSaid(p.summary || null)
        setLoading(false)
        const s = await post('/plan/explain', { exclude })      // the local AI's wording, used only if it passed the checks
        if (!gone && s?.source === 'ai') setSaid(s)
      } catch (e) {
        if (!gone) setError(e.message)
      } finally {
        if (!gone) setLoading(false)
      }
    }, 300)
    return () => { gone = true; clearTimeout(timer) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // the clock: both futures move together
  useEffect(() => {
    if (!playing) return undefined
    const timer = setInterval(() => setT((v) => {
      if (v >= 60) { setPlaying(false); return 60 }
      return v + 1
    }), MINUTE_MS)
    return () => clearInterval(timer)
  }, [playing])
  const play = () => { if (t >= 60) setT(0); setPlaying((p) => !p) }

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const leave = (id) => { setExclude((x) => [...new Set([...x, id])]); setT(0) }
  const bring = (id) => { setExclude((x) => x.filter((y) => y !== id)); setT(0) }

  // sending the plan: one task per unit, through the playbook's own task when there is one (POST /tasks)
  const send = async () => {
    if (!plan?.plan.assignments.length) return
    setSending(true)
    try {
      for (const a of plan.plan.assignments) {
        const s = (state.suggested_tasks || []).find((x) => x.action?.type === 'backup' && x.action.service_id === a.service_id && x.resource_type === a.unit_type)
        const ev = (state.services || []).find((x) => x.id === a.service_id)?.event_ids || []
        await post('/tasks', s ? { suggestion_id: s.id, resource_id: a.unit_id }
          : { title: `${UNIT_WORD[a.unit_type] || a.unit_name} ל${a.service_name}`, resource_id: a.unit_id, priority: 'critical', event_ids: ev })
      }
      toast(`התוכנית נשלחה: ${plan.plan.assignments.map((a) => `${a.unit_name} ← ${a.service_name}`).join(' · ')}`, 'ok')
    } catch (e) {
      toast(e.message, 'warn')
    } finally {
      setSending(false)
    }
  }

  const w = plan?.futures.without, f = plan?.futures.with
  const saved = (plan?.plan.assignments || []).flatMap((a) => a.saves.map((s) => ({ ...s, residents: a.residents_saved, unit: a.unit_name })))
  const left = (plan?.units || []).filter((u) => u.excluded)
  const busy = (plan?.units || []).filter((u) => !u.free && !u.excluded)
  return (
    <div className="futures" role="dialog" aria-label="שני עתידים">
      <header className="futures__head">
        <div className="futures__titles">
          <h2>שני עתידים</h2>
          <span>אותו מצב עכשיו, שעה קדימה: בלי התוכנית ועם התוכנית של ה-ML</span>
        </div>
        <div className="futures__clock">
          <button type="button" className="btn btn--sm" onClick={play} disabled={!plan} aria-pressed={playing}>
            <Icon name={playing ? 'pause' : 'play'} size={14} filled /> {playing ? 'עצירה' : t >= 60 ? 'שוב' : 'הפעלה'}
          </button>
          <input type="range" min="0" max="60" step="1" value={t} onChange={(e) => { setPlaying(false); setT(+e.target.value) }}
            aria-label="דקות מעכשיו" className="futures__range" />
          <b className="num futures__t">+{t} דק׳</b>
          {w && f && <Curve a={w.curve} b={f.curve} t={t} />}
        </div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה" title="סגירה (Esc)"><Icon name="close" size={16} /></button>
      </header>

      <p className={`futures__ai${said?.source === 'ai' ? ' is-ai' : ''}`} aria-live="polite">
        <i>{said?.source === 'ai' ? 'AI' : 'ML'}</i>
        {said?.sentence || (loading ? 'ה-ML בודק את כל ההצבות…' : error || '')}
        {loading && <Spinner />}
      </p>

      {plan && (
        <div className="futures__panes">
          <Pane side="without" title="בלי התוכנית" state={state} future={w} t={t} assignments={[]} sync={sync} />
          <div className="futures__delta" aria-label="ההבדל">
            <b className="num">−{plan.plan.avoided_pct}%</b>
            <span>נזק צפוי בשעה</span>
            {saved.map((s) => (
              <span key={s.service_id} className="futures__saved"><b>{s.name}</b> נשמר{s.residents ? ` · ${thousands(s.residents)} תושבים` : ''}</span>
            ))}
          </div>
          <Pane side="with" title="עם התוכנית" state={state} future={f} t={t} assignments={plan.plan.assignments} sync={sync} />
        </div>
      )}

      <footer className="futures__plan">
        <span className="futures__k">התוכנית{plan ? ` · נבדקו ${plan.considered} הצבות` : ''}</span>
        <ul className="futures__units">
          {(plan?.plan.assignments || []).map((a) => (
            <li key={a.unit_id} className="fplan">
              <span className="fplan__main"><b>{a.unit_name}</b> ← {a.service_name}</span>
              <span className="fplan__meta">
                {a.unit_type === 'backup_facility' ? `פועל בעוד ${a.eta_minutes} דק׳` : `מגיע בעוד ${a.eta_minutes} דק׳`}
                {a.act_within_minutes != null && <> · <b>לשלוח בתוך {a.act_within_minutes} דק׳</b></>}
              </span>
              <button type="button" className="btn btn--sm btn--quiet" onClick={() => leave(a.unit_id)} title="להוציא את היחידה מהחשבון: ה-ML מחשב מחדש בלעדיה">
                <Icon name="close" size={12} /> להוציא
              </button>
            </li>
          ))}
          {plan && !plan.plan.assignments.length && <li className="fplan fplan--none">אין יחידת גיבוי פנויה שמגיעה בזמן</li>}
          {left.map((u) => (
            <li key={u.id} className="fplan fplan--out">
              <span className="fplan__main"><s>{u.name}</s> הוצאה</span>
              <button type="button" className="btn btn--sm btn--quiet" onClick={() => bring(u.id)}>להחזיר</button>
            </li>
          ))}
          {busy.map((u) => <li key={u.id} className="fplan fplan--out"><span className="fplan__main">{u.name}: {u.why_not}</span></li>)}
        </ul>
        {plan?.playbook && (
          <span className="futures__pb" title="ההצבה שהנהלים ממליצים עליה, באותו חישוב">
            {plan.playbook.same_as_plan ? 'הנהלים ממליצים על אותה הצבה' : `לפי הנהלים: −${plan.playbook.avoided_pct}% · לפי ה-ML: −${plan.plan.avoided_pct}%`}
          </span>
        )}
        <button type="button" className="btn btn--go" onClick={send} disabled={sending || !plan?.plan.assignments.length}>
          {sending ? <Spinner /> : <Icon name="check" size={14} />} שליחת התוכנית
        </button>
      </footer>
    </div>
  )
}
