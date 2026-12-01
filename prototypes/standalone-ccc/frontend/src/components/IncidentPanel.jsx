import { useEffect, useState } from 'react'
import { api } from '../api'
import { LEVEL, GUARD_STATUS, fmtEta, pct, SEV_COLOR } from '../util'

function Ring({ score, level, size = 52 }) {
  const r = size / 2 - 5, c = 2 * Math.PI * r
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--panel2)" strokeWidth="5" fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={LEVEL[level].color} strokeWidth="5" fill="none" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} style={{ transition: 'stroke-dashoffset .8s' }} />
      </svg>
      <div className="v" style={{ color: LEVEL[level].color, fontSize: size > 60 ? 24 : 17 }}>{score}</div>
    </div>
  )
}
export { Ring }

function DecisionSimulator({ inc, user, onPreview, preview, toast, decisions, historic, peek, setPeek, why, setWhy }) {
  const sel = preview?.incident_id === inc.id ? preview.option_id : null
  const setSel = () => {}
  const [busy, setBusy] = useState(false)
  const canDecide = user.perms.includes('decide') && !historic


  const pick = async (o) => {
    if (sel === o.id) { setSel(null); onPreview(null); return }
    setSel(o.id)
    try {
      const s = await api('/api/decisions/simulate', { method: 'POST', body: { incident_id: inc.id, option_id: o.id } })
      onPreview(s)
      setPeek(true)
      setWhy(`${s.option_title}: ${s.services_saved.length ? 'מונע פגיעה ב' + s.services_saved.map((p) => p.asset_name).join(', ') : 'מקטין השפעה על תושבים'}`)
    } catch (e) { toast(e.message, 'warning') }
  }
  const decide = async () => {
    setBusy(true)
    try {
      const d = await api('/api/decisions', { method: 'POST', body: { incident_id: inc.id, option_id: sel, rationale: why } })
      toast(`החלטה ${d.id} נרשמה ביומן: ${d.option_title}`, 'info')
      setSel(null); onPreview(null); setPeek(false)
    } catch (e) { toast(e.message, 'warning') }
    setBusy(false)
  }
  const mine = decisions.filter((d) => d.incident_id === inc.id)
  if (peek && preview && sel) {
    return (
      <div className="peek-bar">
        <div className="peek-nums">
          <span className="dim">{preview.option_title}</span>
          <b className="num" style={{ color: LEVEL[preview.before.risk.level].color }}>{preview.before.risk.score}</b>
          <span className="cmp-arrow">←</span>
          <b className="num" style={{ color: LEVEL[preview.after.risk.level].color }}>{preview.after.risk.score}</b>
        </div>
        <div className="peek-mid">
          {preview.services_saved.length ? preview.services_saved.map((p) => <span key={p.asset} className="chip good">✓ {p.asset_name}</span>) : <span className="dim">לא נחסכים שירותים – מקטין השפעה על תושבים</span>}
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>מחיר: {preview.cost.service_impact} · ביטחון {pct(preview.confidence)}</div>
        </div>
        <div className="peek-act">
          {canDecide && <input className="select" value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} placeholder="נימוק" />}
          {canDecide && <button className="btn primary" disabled={busy || !why.trim()} onClick={decide}>⚑ אשר החלטה</button>}
          <button className="btn" onClick={() => setPeek(false)}>פרטים ↑</button>
          <button className="btn ghost" onClick={() => { setSel(null); onPreview(null); setPeek(false) }}>בטל</button>
        </div>
      </div>
    )
  }

  return (
    <div className="card full">
      <h4><span>⚖ סימולטור החלטות – בחר חלופה כדי לראות לפני/אחרי על המפה</span>{!canDecide && <span className="chip">צפייה בלבד</span>}</h4>
      {mine.map((d) => (
        <div className="decided" key={d.id}>✓ <b>{d.id} · {d.clock}</b> – {d.option_title} · סיכון {d.risk_before}→{d.risk_after} · <span className="dim">נימוק: {d.rationale}</span></div>
      ))}
      {!inc.options.length && <div className="dim">אין חלופות פתוחות לאירוע זה.</div>}
      <div className="opts">
        {inc.options.map((o) => (
          <button key={o.id} className={`opt ${sel === o.id ? 'sel' : ''}`} onClick={() => pick(o)}>
            {o.recommended && <span className="rec">מומלץ</span>}
            <b>{o.title}</b>
            <p>{o.summary}</p>
            <div className="mini">
              <span className="chip good">סיכון ← {o.risk_after}</span>
              {o.saved.length > 0 && <span className="chip good">חוסך {o.saved.length}</span>}
              <span className={`chip ${o.impact_level >= 3 ? 'hot' : o.impact_level >= 2 ? 'warn' : ''}`}>מחיר {'●'.repeat(o.impact_level)}{'○'.repeat(3 - o.impact_level)}</span>
            </div>
          </button>
        ))}
      </div>
      {preview && sel && (
        <>
          <div className="compare">
            <div className="cmp-side">
              <div className="dim" style={{ fontSize: 12 }}>לפני (המצב כעת)</div>
              <div className="big" style={{ color: LEVEL[preview.before.risk.level].color }}>{preview.before.risk.score}</div>
              <div className="dim" style={{ fontSize: 12 }}>{preview.before.predictions.length} שירותים בסיכון בשעה הקרובה</div>
            </div>
            <div className="cmp-arrow">←<div className="delta" style={{ color: preview.risk_delta < 0 ? 'var(--ok)' : 'var(--crit)' }}>{preview.risk_delta > 0 ? '+' : ''}{preview.risk_delta}</div></div>
            <div className="cmp-side after">
              <div className="dim" style={{ fontSize: 12 }}>אחרי (סימולציה)</div>
              <div className="big" style={{ color: LEVEL[preview.after.risk.level].color }}>{preview.after.risk.score}</div>
              <div className="dim" style={{ fontSize: 12 }}>{preview.after.predictions.length} שירותים בסיכון בשעה הקרובה</div>
            </div>
          </div>
          <dl className="kv">
            <dt>שירותים שנחסכים</dt><dd>{preview.services_saved.length ? preview.services_saved.map((p) => <span key={p.asset} className="chip good" style={{ marginInlineEnd: 4 }}>✓ {p.asset_name} ({fmtEta(p.eta_min)})</span>) : <span className="dim">אין – החלופה מקטינה השפעה אך לא עוצרת התפשטות</span>}</dd>
            <dt>תושבים מוגנים</dt><dd className="num">{preview.population_protected.toLocaleString('he-IL')}</dd>
            <dt>מחיר שירות</dt><dd>{preview.cost.service_impact}</dd>
            <dt>משאבים</dt><dd>{Object.entries(preview.cost.resources_named).map(([k, v]) => `${k} ×${v}`).join(' · ')}{preview.cost.shortages.length > 0 && <span className="chip hot" style={{ marginInlineStart: 6 }}>חוסר: {preview.cost.shortages.join('; ')}</span>}</dd>
            <dt>ביטחון בהערכה</dt><dd><span className="num">{pct(preview.confidence)}</span> <span className="dim">(אמינות המקורות × ודאות המודל)</span></dd>
          </dl>
          <p style={{ fontSize: 13, margin: '10px 0' }}>{preview.explanation}</p>
          {canDecide && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>נימוק ההחלטה (יישמר ביומן הביקורת)</div>
                <textarea className="rat" value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} />
              </div>
              <button className="btn primary" disabled={busy || !why.trim()} onClick={decide} style={{ padding: '12px 18px' }}>⚑ אשר החלטה</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default function IncidentPanel({ inc, state, city, user, onClose, onPreview, preview, toast, lens, historic }) {
  const [peek, setPeek] = useState(false)
  const [why, setWhy] = useState('')
  useEffect(() => { setPeek(false); onPreview(null) }, [inc.id]) // eslint-disable-line
  if (peek && preview) {
    return (
      <div className="drawer peek" style={{ '--lvl': LEVEL[inc.risk.level].color }}>
        <DecisionSimulator inc={inc} user={user} onPreview={onPreview} preview={preview} toast={toast} decisions={state.decisions} historic={historic} peek setPeek={setPeek} why={why} setWhy={setWhy} />
      </div>
    )
  }
  const events = state.events.filter((e) => inc.event_ids.includes(e.id))
  const tech = lens === 'commander' || lens === 'it'
  return (
    <div className="drawer" style={{ '--lvl': LEVEL[inc.risk.level].color }}>
      <div className="drawer-h">
        <Ring score={inc.risk.score} level={inc.risk.level} size={64} />
        <div style={{ flex: 1 }}>
          <h2>{inc.title}</h2>
          <div className="dim" style={{ fontSize: 12.5 }}>{inc.id} · נפתח {inc.created_clock} · {inc.event_count} דיווחים מ-{inc.sources.length} מקורות · רמה <b style={{ color: LEVEL[inc.risk.level].color }}>{inc.risk.level_he}</b>
            {inc.merged_from.length > 0 && <span className="chip violet" style={{ marginInlineStart: 8 }}>⧉ אוחד מ-{inc.merged_from.join(', ')}</span>}</div>
        </div>
        <button className="btn ghost" onClick={onClose}>✕ סגור</button>
      </div>
      <div className="drawer-body">
        <div className="card full">
          <div className="wwn">
            <div><small>מה קרה</small>{inc.narrative.what}</div>
            <div><small>למה זה חשוב</small>{inc.narrative.why}</div>
            <div className="now"><small>מה עושים עכשיו</small><b>{inc.narrative.now}</b></div>
          </div>
        </div>
        {lens !== 'mayor' && <DecisionSimulator inc={inc} user={user} onPreview={onPreview} preview={preview} toast={toast} decisions={state.decisions} historic={historic} peek={false} setPeek={setPeek} why={why} setWhy={setWhy} />}
        {lens === 'mayor' && inc.options[0] && (
          <div className="card full"><h4>המלצת המערכת</h4><b>{inc.options[0].title}</b> – {inc.options[0].summary}<div className="dim" style={{ marginTop: 6 }}>מחיר: {inc.options[0].service_impact}</div></div>
        )}
        <div className="card">
          <h4><span>למה הציון {inc.risk.score}?</span><span className="chip">ביטחון {pct(inc.risk.confidence)}</span></h4>
          {inc.risk.factors.map((f) => (
            <div className="factor" key={f.key}>
              <span>{f.label}</span>
              <div className="bar"><i style={{ width: `${(f.points / f.max) * 100}%` }} /></div>
              <span className="num dim">{f.points}/{f.max}</span>
              <span className="why">{f.why}</span>
            </div>
          ))}
        </div>
        <div className="card">
          <h4><span>⏱ חיזוי התפשטות – 15 / 30 / 60 דק'</span></h4>
          {!inc.predictions.length && <div className="dim">לא צפויה התפשטות בשעה הקרובה.</div>}
          {inc.predictions.map((p) => (
            <div className="pred" key={p.asset}>
              <div><b>{p.asset_name}</b><div className="w">דרך {p.path.map((x) => city.assets.find((a) => a.id === x)?.name).slice(0, -1).join(' ← ')}</div></div>
              <span className="chip">{pct(p.prob)}</span>
              <span className={`eta ${p.eta_min <= 15 ? 'soon' : ''}`}>{fmtEta(p.eta_min)}</span>
            </div>
          ))}
        </div>
        <div className="card full">
          <h4><span>דיווחים מקושרים ומקורות</span><span className="dim">הקשר נמצא אוטומטית – ללא תיוג ידני</span></h4>
          {events.slice().reverse().map((e) => (
            <div className="ev" key={e.id}>
              <div className="h">
                <span className="num">{e.clock}</span><b style={{ color: 'var(--text)' }}>{e.source_name}</b>
                <span className="trust" title={`אמון ${pct(e.trust)}`}><i style={{ width: pct(e.trust), background: e.trust > 0.7 ? 'var(--ok)' : e.trust > 0.4 ? 'var(--med)' : 'var(--crit)' }} /></span>
                <span style={{ color: SEV_COLOR[e.severity] }}>חומרה {e.severity}</span>
                {e.status !== 'accepted' && <span className="chip" style={{ color: GUARD_STATUS[e.status].color }}>{GUARD_STATUS[e.status].he}</span>}
                <span className="mute">{e.id}</span>
              </div>
              <div>{e.raw_text}</div>
              {tech && e.link_reasons?.length > 0 && <div className="mute" style={{ fontSize: 11.5, marginTop: 3 }}>🔗 {e.link_reasons.join(' · ')}</div>}
              {tech && Object.keys(e.indicators || {}).length > 0 && <div style={{ marginTop: 3 }}>{Object.entries(e.indicators).map(([k, v]) => <span key={k} className="chip violet" style={{ marginInlineEnd: 4 }}>{k}: {v}</span>)}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
