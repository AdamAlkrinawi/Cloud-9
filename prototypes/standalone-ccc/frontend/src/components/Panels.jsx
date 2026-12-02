import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { LEVEL, PRIORITY, fmtEta, KIND_ICON, SEV_COLOR } from '../util'
import { Ring } from './IncidentPanel'

// ------------------------------------------------------------------ incidents list
export function IncidentList({ state, city, selected, onSelect, lens }) {
  const lensSectors = { police: ['traffic', 'emergency'], fire: ['emergency', 'health', 'water'], it: ['it', 'comms'], mayor: null, commander: null }[lens]
  let incs = state.incidents
  if (lensSectors) incs = [...incs].sort((a, b) => (b.sectors.some((s) => lensSectors.includes(s)) - a.sectors.some((s) => lensSectors.includes(s))) || b.risk.score - a.risk.score)
  const quarantined = state.events.filter((e) => e.status !== 'accepted').length
  return (
    <>
      <div className="side-h"><b>אירועים פעילים</b><span>{incs.length} · {state.metrics.cop.events} דיווחים</span></div>
      <div className="scroll">
        {!incs.length && <div className="dim" style={{ padding: 20, textAlign: 'center' }}>אין אירועים פעילים.<br />הפעל את התרחיש ▶</div>}
        {incs.map((i) => {
          const p = i.predictions.find((x) => x.prob >= 0.5) || i.predictions[0]
          return (
            <div key={i.id + i.merged_from.join()} className={`inc ${selected === i.id ? 'sel' : ''} ${i.merged_from.length ? 'merged-flash' : ''}`}
              style={{ '--lvl': LEVEL[i.risk.level].color }} onClick={() => onSelect(selected === i.id ? null : i.id)}>
              <div className="inc-top">
                <Ring score={i.risk.score} level={i.risk.level} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3>{i.title}</h3>
                  <div className="meta"><span style={{ color: LEVEL[i.risk.level].color, fontWeight: 700 }}>{i.risk.level_he}</span><span>{i.id}</span><span>{i.event_count} דיווחים</span>{i.merged_from.length > 0 && <span style={{ color: 'var(--violet)' }}>⧉ אוחד</span>}</div>
                </div>
              </div>
              <div className="sectors">
                {i.sectors.map((s) => <span key={s} className={`chip ${i.affected.some((a) => city.assets.find((x) => x.id === a)?.sector === s) ? 'hot' : ''}`}>{city.sectors[s]?.icon} {city.sectors[s]?.name}</span>)}
                {p && <span className="chip warn">⏱ {p.asset_name.split(' ')[0]} {p.asset_name.split(' ')[1] || ''} · {fmtEta(p.eta_min)}</span>}
                {i.unassigned_critical > 0 && lens !== 'mayor' && <span className="chip hot">{i.unassigned_critical} משימות ללא מטפל</span>}
              </div>
              <div className="next"><b>הצעד הבא:</b> {i.narrative.now}</div>
            </div>
          )
        })}
        {quarantined > 0 && (
          <div className="card" style={{ marginTop: 6, fontSize: 12.5 }}>
            <h4><span>⛨ דיווחים שסוננו</span><span>{quarantined}</span></h4>
            {state.events.filter((e) => e.status !== 'accepted').slice(-4).reverse().map((e) => (
              <div key={e.id} className="dim" style={{ marginBottom: 4 }}>{e.clock} · {e.source_name}: {e.flags.map((f) => f.label).join(', ')}</div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

// ------------------------------------------------------------------ assistant
const QUICK = ['מה שלושת האירועים הקריטיים כרגע?', 'מה צפוי להיפגע בשעה הקרובה?', 'אילו משימות קריטיות טרם הוקצו?', 'מה ההמלצה להחלטה?', 'סכם מה קרה עד עכשיו']

export function Assistant({ user, health, toast }) {
  const [msgs, setMsgs] = useState([{ role: 'ai', text: 'שלום, אני עוזר מפקד האירוע. אני עונה רק על סמך נתוני המערכת ומציין מקורות. ההחלטות שלך.', sources: [] }])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState('auto')
  const [rec, setRec] = useState(false)
  const end = useRef(null)
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, busy])
  const can = user.perms.includes('assistant')

  const send = async (text) => {
    const t = (text ?? q).trim()
    if (!t || busy) return
    setQ('')
    setMsgs((m) => [...m, { role: 'user', text: t }])
    setBusy(true)
    try {
      const r = await api('/api/assistant', { method: 'POST', body: { question: t, mode } })
      setMsgs((m) => [...m, { role: 'ai', text: r.answer, tools: r.tool_calls, sources: r.sources, mode: r.mode, fallback: r.fallback_reason }])
      if ('speechSynthesis' in window && window.__speak) { const u = new SpeechSynthesisUtterance(r.answer.slice(0, 220)); u.lang = 'he-IL'; speechSynthesis.speak(u) }
    } catch (e) { setMsgs((m) => [...m, { role: 'ai', text: `לא הצלחתי לענות: ${e.message}`, sources: [] }]) }
    setBusy(false)
  }
  const voice = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) { toast('הדפדפן לא תומך בזיהוי דיבור (נסה Chrome)', 'warning'); return }
    const r = new SR()
    r.lang = 'he-IL'; r.interimResults = false
    r.onresult = (e) => send(e.results[0][0].transcript)
    r.onend = () => setRec(false)
    r.onerror = () => setRec(false)
    setRec(true); r.start()
  }
  if (!can) return <div className="dim" style={{ padding: 20 }}>לתפקיד זה אין גישה לעוזר.</div>
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 12px', fontSize: 11.5 }} className="dim">
        מנוע: <select className="select" style={{ padding: '2px 6px', fontSize: 11.5 }} value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="auto">אוטומטי ({health?.assistant === 'claude' ? 'Claude' : 'Mock'})</option>
          <option value="claude">Claude API</option>
          <option value="mock">Mock (ללא רשת)</option>
        </select>
      </div>
      <div className="scroll"><div className="chat">
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
            {m.role === 'ai' && (m.tools?.length > 0 || m.sources?.length > 0) && (
              <div className="src">
                <span>כלים:</span>{[...new Set((m.tools || []).map((t) => t.tool))].map((t) => <span key={t} className="tool">{t}</span>)}
                {m.sources?.length > 0 && <><span>· מקורות:</span>{m.sources.map((s) => <span key={s} className="tool">{s}</span>)}</>}
                <span className="mute">· {m.mode === 'claude' ? 'Claude' : 'Mock'}{m.fallback ? ` (גיבוי: ${m.fallback})` : ''}</span>
              </div>
            )}
          </div>
        ))}
        {busy && <div className="msg ai typing"><span /><span /><span /></div>}
        <div ref={end} />
      </div></div>
      <div className="quick">{QUICK.map((x) => <button key={x} onClick={() => send(x)}>{x}</button>)}</div>
      <div className="ask">
        <button className={`btn mic ${rec ? 'rec' : ''}`} title="פקודה קולית בעברית" onClick={voice}>🎙</button>
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="שאל את העוזר…" maxLength={500} />
        <button className="btn primary" onClick={() => send()} disabled={busy}>שלח</button>
      </div>
    </>
  )
}

// ------------------------------------------------------------------ tasks & resources
export function Tasks({ state, user, toast, lens, historic }) {
  const lensTeams = { police: ['POLICE', 'INSPECT'], fire: ['MDA', 'OPS'], it: ['IT'], mayor: null, commander: null }[lens]
  let tasks = state.tasks
  if (lensTeams) tasks = tasks.filter((t) => lensTeams.includes(t.team))
  const can = user.perms.includes('assign') && !historic
  const auto = async () => {
    try { const r = await api('/api/tasks/auto-assign', { method: 'POST' }); toast(`הוקצו ${r.assigned.length} משימות${r.no_capacity.length ? `, ${r.no_capacity.length} ממתינות לתגבור` : ''}`, 'info') } catch (e) { toast(e.message, 'warning') }
  }
  const assign = async (t) => { try { const r = await api(`/api/tasks/${t.id}/assign`, { method: 'POST', body: { team: t.team } }); if (r.warning) toast(r.warning, 'warning') } catch (e) { toast(e.message, 'warning') } }
  const done = async (t) => { try { await api(`/api/tasks/${t.id}/done`, { method: 'POST' }) } catch (e) { toast(e.message, 'warning') } }
  const unassigned = tasks.filter((t) => t.status === 'open' && !t.owner)
  return (
    <div className="scroll" style={{ paddingTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontSize: 13 }}><b className="num" style={{ color: unassigned.some((t) => t.priority === 'critical') ? 'var(--crit)' : 'var(--ok)' }}>{unassigned.filter((t) => t.priority === 'critical').length}</b> קריטיות ללא מטפל · {unassigned.length} פתוחות</span>
        {can && unassigned.length > 0 && <button className="btn primary sm" onClick={auto}>⚡ אשר הקצאה מומלצת</button>}
      </div>
      {state.conflicts.map((c) => <div key={c.team} className="conflict">⚠ <b>קונפליקט משאבים:</b> {c.text}<div className="dim">{c.suggestion}</div></div>)}
      <div className="teams">
        {state.teams.filter((t) => !lensTeams || lensTeams.includes(t.id)).map((t) => (
          <div key={t.id} className={`team ${t.used >= t.capacity ? 'full' : ''}`}>{t.name} <span className="num dim">{t.used}/{t.capacity}</span><div className="cap"><i style={{ width: `${Math.min(t.used / t.capacity, 1) * 100}%` }} /></div></div>
        ))}
      </div>
      {tasks.map((t) => (
        <div key={t.id} className={`task ${t.priority === 'critical' ? 'crit' : t.priority === 'high' ? 'high' : ''} ${t.status === 'done' ? 'done' : ''}`}>
          <div><b>{t.title}</b></div>
          <span className="chip">{PRIORITY[t.priority]}</span>
          <div className="who">{t.id} · {t.incident_id || '—'} · {t.owner ? <b>✓ {state.teams.find((x) => x.id === t.owner)?.name}</b> : <span className="none">ללא גורם מטפל</span>} <span className="mute">(מומלץ: {t.team_name})</span></div>
          <div>{can && t.status === 'open' && (t.owner ? <button className="btn sm ghost" onClick={() => done(t)}>סיום</button> : <button className="btn sm" onClick={() => assign(t)}>הקצה</button>)}</div>
        </div>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ timeline + time travel
export function Timeline({ state, liveState, viewMinute, onTravel }) {
  const dur = liveState.sim.duration_min
  const now = liveState.sim.t / 60
  const x = (min) => `${(min / dur) * 100}%`
  const feed = state.timeline.filter((t) => t.kind !== 'telemetry' && t.kind !== 'task').slice(-40).reverse()
  const evs = liveState.events.filter((e) => e.status === 'accepted')
  const marks = liveState.timeline.filter((t) => ['merge', 'decision', 'milestone', 'prevented'].includes(t.kind))
  const guard = liveState.events.filter((e) => e.status !== 'accepted' && e.status !== 'throttled')
  const [startH, startM] = (liveState.sim.start_clock || '10:00').split(':').map(Number)
  return (
    <div className="timeline">
      <div className="feed">
        {feed.map((t, i) => (
          <div key={i}>
            <span className="c">{t.clock}</span>
            <span className="k" style={{ color: t.kind === 'merge' ? 'var(--violet)' : t.kind === 'decision' || t.kind === 'prevented' ? 'var(--ok)' : t.kind === 'guard' || t.kind === 'redteam' ? 'var(--med)' : SEV_COLOR[t.severity] }}>{KIND_ICON[t.kind] || '•'}</span>
            <span className="x" title={t.text}>{t.text}</span>
          </div>
        ))}
      </div>
      <div className="track-wrap">
        <div className="track-h">
          <span>ציר זמן · גרור כדי לחזור אחורה בזמן ("מה ידענו ומתי")</span>
          <span className="dim">● דיווח · <span style={{ color: 'var(--violet)' }}>⧉ איחוד</span> · <span style={{ color: 'var(--ok)' }}>⚑ החלטה</span> · <span style={{ color: 'var(--med)' }}>⛨ סינון</span></span>
        </div>
        <div className="track">
          <div className="axis" />
          <div className="progress" style={{ width: x(now) }} />
          {Array.from({ length: dur / 5 + 1 }, (_, i) => i * 5).map((m) => (
            <div key={m} className="tick" style={{ right: x(m) }}>{String((startH + Math.floor((startM + m) / 60)) % 24).padStart(2, '0')}:{String((startM + m) % 60).padStart(2, '0')}</div>
          ))}
          {evs.map((e) => <div key={e.id} className="dot" style={{ right: x(e.t / 60), background: SEV_COLOR[e.severity], top: `calc(50% + ${(e.severity - 3) * -5}px)` }} title={e.raw_text} />)}
          {guard.map((e) => <div key={e.id} className="mk" style={{ right: x(e.t / 60), color: 'var(--med)' }}>⛨</div>)}
          {marks.map((m, i) => <div key={i} className={`mk ${m.kind === 'decision' || m.kind === 'prevented' ? 'dec' : ''}`} style={{ right: x(m.t / 60), color: m.kind === 'merge' || m.kind === 'milestone' ? 'var(--violet)' : 'var(--ok)' }} title={m.text}>{KIND_ICON[m.kind]}</div>)}
          <div className="cursor" style={{ right: x(viewMinute ?? now) , background: viewMinute != null ? 'var(--violet)' : 'var(--accent)' }} />
          <input type="range" min="0" max={Math.floor(now)} step="1" value={viewMinute ?? Math.floor(now)} onChange={(e) => onTravel(Number(e.target.value))} />
        </div>
      </div>
    </div>
  )
}
