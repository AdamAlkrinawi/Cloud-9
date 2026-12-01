import { useEffect, useRef, useState } from 'react'
import { get, patch, post } from '../api'
import { CATEGORY, FLAG, PRIORITY, RESOURCE_STATUS, SOURCE, TASK_STATUS, TIMELINE_KIND, clock, level, minutes, num } from '../util'
import { Ring } from './IncidentPanel'
import { aiStatus } from './Assist'

// ------------------------------------------------------------------ incidents + ranked list
export function IncidentList({ state, selected, onSelect, lens }) {
  const lensCat = { police: ['security', 'load', 'emergency'], fire: ['emergency', 'infrastructure'], it: ['cyber', 'communications'] }[lens]
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  let incs = [...state.incidents].sort((a, b) => b.score - a.score)
  if (lensCat) incs.sort((a, b) => (b.event_ids.some((x) => lensCat.includes(byId[x]?.category)) - a.event_ids.some((x) => lensCat.includes(byId[x]?.category))))
  const flagged = state.events.filter((e) => (e.confidence?.flags || []).length)
  return (
    <>
      <div className="side-h"><b>תקריות</b><span>{state.summary.events} דיווחים → {state.summary.incidents} תקריות</span></div>
      <div className="scroll">
        {!incs.length && <div className="dim" style={{ padding: 20, textAlign: 'center' }}>אין אירועים עדיין.<br />הפעל תרחיש ▶</div>}
        {incs.map((i) => {
          const lv = level(i.score)
          const evs = i.event_ids.map((x) => byId[x]).filter(Boolean)
          const fc = state.forecast.find((f) => f.event_ids.some((x) => i.event_ids.includes(x)))
          const sugg = state.suggested_tasks.filter((s) => s.event_ids.some((x) => i.event_ids.includes(x)))
          return (
            <div key={i.id + i.event_ids.join()} className={`inc ${selected === i.id ? 'sel' : ''} ${!i.standalone ? 'merged-flash' : ''}`} style={{ '--lvl': lv.color }} onClick={() => onSelect(selected === i.id ? null : i.id)}>
              <div className="inc-top">
                <Ring score={i.score} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3>{i.label}</h3>
                  <div className="meta"><span style={{ color: lv.color, fontWeight: 700 }}>{lv.he}</span><span>{i.id}</span><span>{i.event_ids.length} דיווחים</span>{!i.standalone && <span style={{ color: 'var(--violet)' }}>⧉ מאוחד</span>}
                    {(() => { // copies of one report (duplicate_of from the ML) - display only
                      const seen = new Set(); let distinct = 0
                      evs.forEach((e) => { if (!seen.has(e.id)) { distinct++; seen.add(e.id); (e.duplicate_of || []).forEach((d) => seen.add(d)) } })
                      return distinct < evs.length ? <span className="chip warn" title="אותו אירוע דווח כמה פעמים; נספר פעם אחת">{evs.length} שיחות → {distinct === 1 ? 'דיווח אחד' : `${distinct} דיווחים`}</span> : null
                    })()}</div>
                </div>
              </div>
              <div className="sectors">
                {evs.map((e) => (
                  <span key={e.id} className={`chip ${(e.confidence?.flags || []).includes('suspected_disinformation') ? 'hot' : ''}`} title={e.title}>
                    {e.id} {CATEGORY[e.category]?.icon} {Math.round(e.risk?.score)}{(e.confidence?.flags || []).includes('needs_verification') ? ' · לא מאומת' : ''}
                  </span>
                ))}
                {fc && <span className="chip warn">⏱ {fc.service_name.split(' ')[0]} · {minutes(fc.within_minutes, fc.already_likely)}</span>}
              </div>
              <div className="next"><b>הסבר:</b> {i.explanation}</div>
              {sugg.length > 0 && lens !== 'mayor' && <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{sugg.length} הצעות ממתינות לאישור</div>}
            </div>
          )
        })}
        {flagged.length > 0 && (
          <div className="card" style={{ marginTop: 6, fontSize: 12.5 }}>
            <h4><span>⛨ דורש אימות</span><span>{flagged.length}</span></h4>
            {flagged.map((e) => (
              <div key={e.id} style={{ marginBottom: 6 }}>
                <b>{e.id}</b> · {SOURCE[e.source] || e.source}: {e.title}
                <div>{e.confidence.flags.map((f) => <span key={f} className={`chip ${FLAG[f]?.cls || ''}`} style={{ marginInlineEnd: 4 }}>{FLAG[f]?.he || f}</span>)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

// ------------------------------------------------------------------ AI briefing (GET /briefing, ai/briefing.py or fallback)
export function Briefing({ state, onSelectEvent, toast, tick = 0 }) {
  const [b, setB] = useState(null)
  const [err, setErr] = useState(null)
  // refetch on every change of the picture, and when the local model finished writing (tick)
  const key = `${state.generated_at}|${state.timeline.length}|${state.tasks.length}|${tick}`
  useEffect(() => {
    if (!state.events.length) { setB(null); return }
    let alive = true
    const t = setTimeout(() => get('/briefing').then((r) => alive && (setB(r), setErr(null))).catch((e) => alive && setErr(e.message)), 250)
    return () => { alive = false; clearTimeout(t) }
  }, [key]) // eslint-disable-line
  const refs = (ids) => (ids || []).map((id) => <button key={id} className="tool" style={{ cursor: 'pointer', marginInlineStart: 4 }} onClick={() => onSelectEvent(id)}>{id}</button>)
  const speak = () => {
    if (!b || !('speechSynthesis' in window)) { toast('הדפדפן לא תומך בהקראה', 'warning'); return }
    const u = new SpeechSynthesisUtterance([b.headline, ...b.top_critical.map((x) => x.text), ...b.expected_impacts.map((x) => x.text)].filter(Boolean).join('. '))
    u.lang = 'he-IL'; speechSynthesis.cancel(); speechSynthesis.speak(u)
  }
  if (!state.events.length) return <div className="dim" style={{ padding: 20 }}>התדריך יופיע אחרי הדיווח הראשון.</div>
  if (err) return <div className="err" style={{ padding: 16 }}>{err}</div>
  if (!b) return <div className="msg ai typing" style={{ margin: 12 }}><span /><span /><span /></div>
  return (
    <div className="scroll" style={{ paddingTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 12 }}>
        {(() => { const st = aiStatus(state, b); return <span className={`chip ${st.cls}`} title={b.error || ''}>{st.busy && <i className="spin" />}{st.text}</span> })()}
        <span className="dim">{clock(b.generated_at)} <button className="btn sm ghost" onClick={speak} title="הקראה">🔊</button></span>
      </div>
      {b.headline && (
        <div className="card headline-card" style={{ marginBottom: 8 }}>
          <h4><span>📋 התמונה עכשיו</span>{b.source === 'ai' && <span className="dim">נוסח על ידי מודל מקומי, המספרים נבדקו מול המצב</span>}</h4>
          <div style={{ fontSize: 14, lineHeight: 1.5 }}>{b.headline}</div>
        </div>
      )}
      <div className="card" style={{ marginBottom: 8 }}>
        <h4><span>🔴 הקריטיים כרגע</span></h4>
        {b.top_critical.map((x, i) => <div key={i} className="msg ai" style={{ marginBottom: 6 }}>{i + 1}. {x.text}<div className="src">מקורות:{refs(x.event_ids)}</div></div>)}
      </div>
      <div className="card" style={{ marginBottom: 8 }}>
        <h4><span>⏱ צפוי להיפגע בשעה הקרובה</span></h4>
        {!b.expected_impacts.length && <div className="dim">אין תחזית לפגיעה נוספת.</div>}
        {b.expected_impacts.map((x, i) => <div key={i} style={{ fontSize: 13, marginBottom: 6 }}>• {x.text}</div>)}
      </div>
      <div className="conflict" style={{ borderColor: b.unassigned_critical_tasks ? 'var(--crit)' : 'var(--ok)' }}>
        <b className="num" style={{ fontSize: 16 }}>{b.unassigned_critical_tasks}</b> משימות קריטיות שטרם הוקצה להן גורם מטפל
      </div>
      {b.unverified.length > 0 && (
        <div className="card" style={{ marginBottom: 8 }}>
          <h4><span>⛨ לא מאומת</span></h4>
          {b.unverified.map((x, i) => <div key={i} style={{ fontSize: 13, marginBottom: 6 }}>{x.suspected_deepfake && <span className="chip hot">חשד ל-Deepfake</span>} {x.text}{refs(x.event_ids)}</div>)}
        </div>
      )}
      {b.knowledge?.length > 0 && (
        <div className="dim" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
          נהלים שנשלפו מהמאגר: {b.knowledge.map((k) => <span key={k.doc_id} className="chip violet" title={k.title} style={{ marginInlineStart: 4 }}>{k.doc_id}</span>)}
        </div>
      )}
      <div className="card">
        <h4><span>⚖ חלופות החלטה</span></h4>
        {b.decision_options.map((d) => (
          <div key={d.suggestion_id} style={{ marginBottom: 10 }}>
            <b style={{ fontSize: 13 }}>{d.decision}</b>{refs(d.event_ids)}
            {d.options.map((o) => <div key={o.option} style={{ fontSize: 12.5, marginTop: 3 }}><span className="chip">{o.option}</span> <span style={{ color: 'var(--ok)' }}>+ {o.upside}</span> <span className="dim">· − {o.cost}</span></div>)}
          </div>
        ))}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ tasks & resources
export function Tasks({ state, toast, lens, historic }) {
  const [manual, setManual] = useState('')
  const lensTypes = { police: ['security_patrol', 'field_team'], fire: ['field_team', 'generator'], it: ['it_team'] }[lens]
  const resName = (id) => state.resources.find((r) => r.id === id)?.name || '—'
  const approve = async (s, rid) => {
    try { const t = await post('/tasks', { suggestion_id: s.id, resource_id: rid ?? s.suggested_resource_id }); toast(`אושר: ${t.title}`, 'info') } catch (e) { toast(e.message, 'warning') }
  }
  const approveAllCritical = async () => {
    for (const s of state.suggested_tasks.filter((x) => x.priority === 'critical')) await approve(s)
  }
  const upd = async (t, body) => { try { await patch(`/tasks/${t.id}`, body) } catch (e) { toast(e.message, 'warning') } }
  const addManual = async () => {
    if (!manual.trim()) return
    try { await post('/tasks', { title: manual.trim(), priority: 'high' }); setManual('') } catch (e) { toast(e.message, 'warning') }
  }
  let sugg = state.suggested_tasks, tasks = state.tasks, res = state.resources
  if (lensTypes) { sugg = sugg.filter((s) => lensTypes.includes(s.resource_type)); res = res.filter((r) => lensTypes.includes(r.type)) }
  const critPending = state.suggested_tasks.filter((s) => s.priority === 'critical').length
  return (
    <div className="scroll" style={{ paddingTop: 8 }}>
      {state.summary.unassigned_critical_tasks > 0 && (
        <div className="conflict" style={{ borderColor: 'var(--crit)', background: 'color-mix(in srgb, var(--crit) 10%, transparent)' }}>
          ⚠ <b>{state.summary.unassigned_critical_tasks} משימות קריטיות ללא גורם מטפל</b>
          {!historic && critPending > 0 && <button className="btn sm primary" style={{ float: 'left' }} onClick={approveAllCritical}>⚡ אשר את {critPending} הקריטיות</button>}
        </div>
      )}
      <div className="side-h" style={{ padding: '6px 0' }}><b>ממתינות לאישור ({sugg.length})</b><span>המערכת רק מציעה</span></div>
      {sugg.map((s) => (
        <div key={s.id} className={`task ${s.priority === 'critical' ? 'crit' : s.priority === 'high' ? 'high' : ''}`}>
          <div><b>{s.title}</b></div>
          <span className="chip">{PRIORITY[s.priority]}</span>
          <div className="who">{s.reason} · <span className="mute">משאב מוצע: {s.suggested_resource_name || <span className="none">אין משאב פנוי</span>}</span>{s.impact && <span style={{ color: 'var(--ok)' }}> · מגן על {num(s.impact.residents_protected)}</span>}</div>
          <div>{!historic && <button className="btn sm primary" onClick={() => approve(s)}>אשר</button>}</div>
        </div>
      ))}
      <div className="side-h" style={{ padding: '10px 0 6px' }}><b>משימות ({tasks.length})</b></div>
      {tasks.map((t) => (
        <div key={t.id} className={`task ${t.priority === 'critical' ? 'crit' : t.priority === 'high' ? 'high' : ''} ${t.status === 'done' ? 'done' : ''}`}>
          <div><b>{t.id} · {t.title}</b></div>
          <span className="chip">{TASK_STATUS[t.status]}</span>
          <div className="who">{PRIORITY[t.priority]} · {t.resource_id ? <b>✓ {resName(t.resource_id)}</b> : <span className="none">ללא גורם מטפל</span>}{t.action && <span className="mute"> · בסיום: {t.action.type === 'backup' ? 'גיבוי' : 'שחזור'} השירות</span>}</div>
          <div style={{ display: 'flex', gap: 4 }}>
            {!historic && t.status !== 'done' && t.status !== 'cancelled' && <>
              {!t.resource_id && <select className="select" style={{ fontSize: 11, padding: '1px 4px' }} value="" onChange={(e) => upd(t, { resource_id: e.target.value })}>
                <option value="">שבץ…</option>{state.resources.filter((r) => r.status === 'available' || r.status === 'standby').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
              {t.status !== 'in_progress' && <button className="btn sm" onClick={() => upd(t, { status: 'in_progress' })}>בביצוע</button>}
              <button className="btn sm" onClick={() => upd(t, { status: 'done' })}>בוצע</button>
            </>}
          </div>
        </div>
      ))}
      {!historic && (
        <div style={{ display: 'flex', gap: 6, margin: '6px 0 12px' }}>
          <input className="select" style={{ flex: 1 }} placeholder="משימה ידנית…" value={manual} onChange={(e) => setManual(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addManual()} />
          <button className="btn sm" onClick={addManual}>הוסף</button>
        </div>
      )}
      <div className="side-h" style={{ padding: '6px 0' }}><b>משאבים</b></div>
      <div className="teams">
        {res.map((r) => {
          const st = RESOURCE_STATUS[r.status] || { he: r.status, color: 'var(--dim)' }
          return <div key={r.id} className={`team ${r.status === 'assigned' || r.status === 'in_use' ? 'full' : ''}`}>{r.name}<div style={{ color: st.color, fontSize: 11 }}>{st.he}</div></div>
        })}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ timeline + replay of what we knew
export function Timeline({ state, live, history, viewSeq, onTravel }) {
  const tl = live.timeline
  const t0 = tl.length ? Date.parse(tl[0].time) : 0
  const t1 = tl.length ? Date.parse(tl[tl.length - 1].time) : 1
  const span = Math.max(t1 - t0, 60000)
  const x = (iso) => `${4 + ((Date.parse(iso) - t0) / span) * 92}%`
  const feed = state.timeline.slice(-40).reverse()
  const seqs = history.map((h) => h.seq)
  const idx = viewSeq == null ? seqs.length - 1 : seqs.indexOf(viewSeq)
  // tick labels: minutes added to the first timeline clock, in the scenario's own local time
  const [h0, m0] = (tl.length ? clock(tl[0].time) : '00:00').split(':').map(Number)
  const ticks = []
  for (let m = 0; m <= span / 60000; m += Math.max(1, Math.round(span / 60000 / 8))) {
    const tot = h0 * 60 + m0 + m
    ticks.push({ pos: `${4 + ((m * 60000) / span) * 92}%`, label: `${String(Math.floor(tot / 60) % 24).padStart(2, '0')}:${String(tot % 60).padStart(2, '0')}` })
  }
  return (
    <div className="timeline">
      <div className="feed">
        {!feed.length && <div className="dim">ציר הזמן ריק.</div>}
        {feed.map((t) => {
          const k = TIMELINE_KIND[t.type] || TIMELINE_KIND.event
          return <div key={t.seq}><span className="c">{clock(t.time)}</span><span className="k" style={{ color: k.color }}>{k.icon}</span><span className="x" title={t.text}>{t.text}</span></div>
        })}
      </div>
      <div className="track-wrap">
        <div className="track-h">
          <span>ציר זמן · גרור אחורה כדי לראות מה ידענו בכל רגע</span>
          <span className="dim">● דיווח · <span style={{ color: 'var(--violet)' }}>⧉ קישור</span> · <span style={{ color: 'var(--high)' }}>⏱ תחזית</span> · <span style={{ color: 'var(--accent2)' }}>⚑ משימה</span> · <span style={{ color: 'var(--ok)' }}>✓ ירד מהתחזית</span></span>
        </div>
        <div className="track">
          <div className="axis" />
          {ticks.map((t) => <div key={t.label} className="tick" style={{ right: t.pos }}>{t.label}</div>)}
          {tl.map((t) => {
            const k = TIMELINE_KIND[t.type] || TIMELINE_KIND.event
            const ev = t.type === 'event' && live.events.find((e) => e.id === t.event_ids?.[0])
            return t.type === 'event'
              ? <div key={t.seq} className="dot" style={{ right: x(t.time), background: ev ? level(ev.risk?.score).color : 'var(--dim)' }} title={t.text} />
              : <div key={t.seq} className={`mk ${t.type === 'task' || t.type === 'forecast_cleared' ? 'dec' : ''}`} style={{ right: x(t.time), color: k.color }} title={t.text}>{k.icon}</div>
          })}
          {history.length > 0 && <div className="cursor" style={{ right: x(history[Math.max(idx, 0)]?.time || tl[tl.length - 1]?.time), background: viewSeq != null ? 'var(--violet)' : 'var(--accent)' }} />}
          <input type="range" min="0" max={Math.max(seqs.length - 1, 0)} step="1" value={Math.max(idx, 0)} onChange={(e) => onTravel(Number(e.target.value))} />
        </div>
      </div>
    </div>
  )
}

export function useToasts() {
  const [toasts, setToasts] = useState([])
  const ref = useRef(0)
  const toast = (text, level = 'info') => {
    const id = ++ref.current
    setToasts((t) => [...t.slice(-3), { id, text, level }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200)
  }
  return [toasts, toast]
}
