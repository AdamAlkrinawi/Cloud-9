import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import { CATEGORY, COMPONENT, FLAG, PRIORITY, SOURCE, TASK_STATUS, clock, level, minutes, num, pct } from '../util'
import { Advice } from './Assist'

export function Ring({ score, size = 52 }) {
  const lv = level(score), r = size / 2 - 5, c = 2 * Math.PI * r
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--panel2)" strokeWidth="5" fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={lv.color} strokeWidth="5" fill="none" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} style={{ transition: 'stroke-dashoffset .8s' }} />
      </svg>
      <div className="v" style={{ color: lv.color, fontSize: size > 60 ? 24 : 17 }}>{Math.round(score)}</div>
    </div>
  )
}

const svcName = (state, id) => state.services.find((s) => s.id === id)?.name || id

// Decision options = suggested_tasks of this incident. Simulation = POST /what-if. Approval = POST /tasks.
function Decisions({ inc, state, preview, onPreview, peek, setPeek, toast, historic }) {
  const [busy, setBusy] = useState(false)
  const [resource, setResource] = useState({})
  const evIds = new Set(inc.event_ids)
  const options = state.suggested_tasks.filter((s) => s.event_ids.some((e) => evIds.has(e)))
  const tasks = state.tasks.filter((t) => t.event_ids.some((e) => evIds.has(e)))
  const sel = preview?.suggestion_id

  const simulate = async (s) => {
    if (sel === s.id) { onPreview(null); setPeek(false); return }
    if (!s.action) { onPreview({ suggestion_id: s.id, noImpact: true, title: s.title }); return }
    try {
      const r = await post('/what-if', { actions: [s.action] })
      onPreview({ ...r, suggestion_id: s.id, title: s.title, resource: s.suggested_resource_name })
      setPeek(true)
    } catch (e) { toast(e.message, 'warning') }
  }
  const approve = async (s) => {
    setBusy(true)
    try {
      const t = await post('/tasks', { suggestion_id: s.id, resource_id: resource[s.id] ?? s.suggested_resource_id })
      toast(`אושר: ${t.title} (${t.id})`, 'info')
      onPreview(null); setPeek(false)
    } catch (e) { toast(e.message, 'warning') }
    setBusy(false)
  }
  const advance = async (t, status) => {
    try { await patch(`/tasks/${t.id}`, { status }) } catch (e) { toast(e.message, 'warning') }
  }

  const s = options.find((o) => o.id === sel)
  if (peek && preview && s && !preview.noImpact) {
    return (
      <div className="peek-bar">
        <div className="peek-nums">
          <span className="dim">{s.title}</span>
          <b className="num" style={{ color: 'var(--ok)' }}>{preview.harm_avoided_pct}%</b>
          <span className="dim" style={{ fontSize: 12 }}>מהפגיעה הצפויה נמנעים</span>
        </div>
        <div className="peek-mid">
          {preview.services_protected.map((id) => <span key={id} className="chip good">✓ {svcName(state, id)}</span>)}
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>מחיר: מעסיק את {s.suggested_resource_name || 'משאב'} · נשארים בתחזית: {preview.forecast_after.length} שירותים</div>
        </div>
        <div className="peek-act">
          {!historic && <button className="btn primary" disabled={busy} onClick={() => approve(s)}>⚑ אשר משימה</button>}
          <button className="btn" onClick={() => setPeek(false)}>פרטים ↑</button>
          <button className="btn ghost" onClick={() => { onPreview(null); setPeek(false) }}>בטל</button>
        </div>
      </div>
    )
  }

  return (
    <div className="card full">
      <h4><span>⚖ חלופות החלטה – לחיצה מדמה את השעה הקרובה (what-if) ומציגה על המפה</span><span className="dim">שום דבר לא קורה עד שהמפקד מאשר</span></h4>
      {tasks.map((t) => (
        <div className="decided" key={t.id}>
          ⚑ <b>{t.id}</b> · {t.title} · <b>{TASK_STATUS[t.status]}</b>
          {t.resource_id && <span className="dim"> · {state.resources.find((r) => r.id === t.resource_id)?.name}</span>}
          {!historic && t.status !== 'done' && t.status !== 'cancelled' && (
            <span style={{ float: 'left', display: 'flex', gap: 4 }}>
              {t.status !== 'in_progress' && <button className="btn sm" onClick={() => advance(t, 'in_progress')}>בביצוע</button>}
              <button className="btn sm primary" onClick={() => advance(t, 'done')}>בוצע ✓</button>
            </span>
          )}
        </div>
      ))}
      {!options.length && <div className="dim">אין הצעות פתוחות לתקרית זו.</div>}
      <div className="opts">
        {options.map((o) => {
          const pool = state.resources.filter((r) => r.type === o.resource_type)
          return (
            <div key={o.id} className={`opt ${sel === o.id ? 'sel' : ''}`} onClick={() => simulate(o)} role="button">
              {o.priority === 'critical' && <span className="rec">קריטי</span>}
              <b>{o.title}</b>
              <p>{o.reason}</p>
              <div className="mini">
                <span className={`chip ${o.priority === 'critical' ? 'hot' : o.priority === 'high' ? 'warn' : ''}`}>{PRIORITY[o.priority]}</span>
                {o.impact ? <span className="chip good">מגן על {num(o.impact.residents_protected)} · {o.impact.harm_avoided_pct}%</span> : <span className="chip">ללא השפעה על גרף השירותים</span>}
              </div>
              <div className="mini" onClick={(e) => e.stopPropagation()}>
                <select className="select" style={{ fontSize: 11.5, padding: '2px 6px', maxWidth: '100%' }} value={resource[o.id] ?? o.suggested_resource_id ?? ''}
                  onChange={(e) => setResource({ ...resource, [o.id]: e.target.value || null })}>
                  <option value="">ללא משאב</option>
                  {pool.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.status})</option>)}
                </select>
                {!historic && <button className="btn sm primary" disabled={busy} onClick={() => approve(o)}>אשר</button>}
              </div>
            </div>
          )
        })}
      </div>
      {preview && s && !preview.noImpact && (
        <div className="compare">
          <div className="cmp-side"><div className="dim" style={{ fontSize: 12 }}>פגיעה צפויה בשעה הקרובה – בלי</div><div className="big num" style={{ color: 'var(--crit)', fontSize: 30 }}>{num(preview.harm_before)}</div></div>
          <div className="cmp-arrow">←<div className="delta" style={{ color: 'var(--ok)' }}>-{preview.harm_avoided_pct}%</div></div>
          <div className="cmp-side after"><div className="dim" style={{ fontSize: 12 }}>עם הפעולה</div><div className="big num" style={{ color: 'var(--ok)', fontSize: 30 }}>{num(preview.harm_after)}</div></div>
        </div>
      )}
      {preview?.noImpact && sel && <div className="dim" style={{ marginTop: 10 }}>להצעה זו אין השפעה שאפשר לחשב על גרף השירותים. אפשר לאשר אותה ישירות.</div>}
    </div>
  )
}

export default function IncidentPanel({ inc, state, onClose, onPreview, preview, toast, lens, historic }) {
  const [peek, setPeek] = useState(false)
  useEffect(() => { setPeek(false); onPreview(null) }, [inc.id]) // eslint-disable-line
  const events = state.events.filter((e) => inc.event_ids.includes(e.id))
  const lead = events.find((e) => e.id === inc.lead_event_id) || events[0]
  const fc = state.forecast.filter((f) => f.event_ids.some((e) => inc.event_ids.includes(e)))
  const tech = lens === 'commander' || lens === 'it'

  if (peek && preview) {
    return <div className="drawer peek"><Decisions inc={inc} state={state} preview={preview} onPreview={onPreview} peek setPeek={setPeek} toast={toast} historic={historic} /></div>
  }
  return (
    <div className="drawer" style={{ '--lvl': level(inc.score).color }}>
      <div className="drawer-h">
        <Ring score={inc.score} size={64} />
        <div style={{ flex: 1 }}>
          <h2>{inc.label}</h2>
          <div className="dim" style={{ fontSize: 12.5 }}>{inc.id} · {inc.event_ids.length} דיווחים · רמה <b style={{ color: level(inc.score).color }}>{level(inc.score).he}</b>
            {inc.standalone ? <span className="chip" style={{ marginInlineStart: 8 }}>אירוע בודד</span> : <span className="chip violet" style={{ marginInlineStart: 8 }}>⧉ {inc.event_ids.join(' + ')}</span>}</div>
        </div>
        <button className="btn ghost" onClick={onClose}>✕ סגור</button>
      </div>
      <div className="drawer-body">
        <div className="card full">
          <div className="wwn">
            <div><small>מה קרה</small>{lead?.title}. {lead?.description}</div>
            <div><small>למה זה חשוב</small>{fc[0] ? fc[0].text : lead?.risk?.explanation}</div>
            <div className="now"><small>למה זה אירוע אחד</small><b>{inc.explanation}</b></div>
          </div>
        </div>
        {lens !== 'mayor' && <Advice inc={inc} state={state} toast={toast} historic={historic} />}
        {lens !== 'mayor' && <Decisions inc={inc} state={state} preview={preview} onPreview={onPreview} peek={false} setPeek={setPeek} toast={toast} historic={historic} />}
        <div className="card">
          <h4><span>למה הציון {Math.round(lead?.risk?.score || 0)}? (האירוע המוביל {lead?.id})</span><span className="chip">ודאות {pct(lead?.confidence?.value)}</span></h4>
          {Object.entries(lead?.risk?.components || {}).map(([k, v]) => (
            <div className="factor" key={k}>
              <span>{COMPONENT[k] || k}</span>
              <div className="bar"><i style={{ width: `${v}%` }} /></div>
              <span className="num dim">{Math.round(v)}</span>
            </div>
          ))}
          <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{lead?.risk?.explanation}</div>
        </div>
        <div className="card">
          <h4><span>⏱ תחזית לשעה הקרובה</span></h4>
          {!fc.length && <div className="dim">אין שירות שצפוי להיפגע בגלל תקרית זו.</div>}
          {fc.map((f) => (
            <div className="pred" key={f.service_id}>
              <div><b>{f.service_name}</b><div className="w">שרשרת: {f.chain.map((id) => svcName(state, id)).join(' ← ')}</div></div>
              <span className="chip">{num(f.population)} תושבים</span>
              <span className={`eta ${f.already_likely || f.within_minutes <= 15 ? 'soon' : ''}`}>{minutes(f.within_minutes, f.already_likely)}</span>
            </div>
          ))}
        </div>
        <div className="card full">
          <h4><span>דיווחים בתקרית</span><span className="dim">הקישור נקבע ב-ml/ (מודל מאומן)</span></h4>
          {events.map((e) => (
            <div className="ev" key={e.id}>
              <div className="h">
                <span className="num">{clock(e.timestamp)}</span><b style={{ color: 'var(--text)' }}>{e.id} · {SOURCE[e.source] || e.source}</b>
                <span>{CATEGORY[e.category]?.icon} {CATEGORY[e.category]?.he}</span>
                <span style={{ color: level(e.risk?.score).color }}>ציון {Math.round(e.risk?.score)} ({level(e.risk?.score).he})</span>
                <span className="trust" title={`אמינות מקור ${pct(e.source_reliability)}`}><i style={{ width: pct(e.source_reliability), background: e.source_reliability > 0.7 ? 'var(--ok)' : e.source_reliability > 0.4 ? 'var(--med)' : 'var(--crit)' }} /></span>
                {(e.confidence?.flags || []).map((f) => <span key={f} className={`chip ${FLAG[f]?.cls || ''}`}>{FLAG[f]?.he || f}</span>)}
              </div>
              <div><b>{e.title}</b>{e.description ? ` – ${e.description}` : ''}</div>
              {tech && (inc.links || []).filter((l) => l.a === e.id || l.b === e.id).map((l) => (
                <div key={l.a + l.b} className="mute" style={{ fontSize: 11.5, marginTop: 3 }}>🔗 {l.a}↔{l.b} · {pct(l.score)} · {l.kind}{l.reasons?.length ? ` · ${l.reasons.join(', ')}` : ''}</div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
