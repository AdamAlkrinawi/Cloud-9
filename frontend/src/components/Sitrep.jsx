import { useEffect, useState } from 'react'
import { get } from '../api'
import { LEVEL_HE, PHASE, TASK_STATUS, clock, incidentLevel, isOpenTask, minutes, num, rankedIncidents } from '../util'

// SITREP: one printable page from /state and /briefing
export default function Sitrep({ state, onClose }) {
  const [b, setB] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => { get('/briefing').then(setB).catch((e) => setErr(e.message)) }, [])
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const top = rankedIncidents(state)
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="דוח מצב" onClick={(e) => e.stopPropagation()}>
        <div className="modal__bar">
          <h2>דוח מצב לראש העיר</h2>
          <span className="grow" />
          <button type="button" className="btn btn--go" onClick={() => window.print()} disabled={!b}>הדפסה או PDF</button>
          <button type="button" className="btn" onClick={onClose}>סגירה</button>
        </div>
        {err && <p className="errorbox">{err}</p>}
        {!b && !err && <p className="muted">טוען תדריך…</p>}
        {b && (
          <article className="report-page">
            <span className="simtag">סימולציה, {state.scenario_id}</span>
            <h1>דוח מצב (SITREP), {state.city?.name || ''} {clock(state.generated_at)}</h1>
            <p className="report-page__bl">
              שורה תחתונה: {top[0] ? `${top[0].label} (${LEVEL_HE[incidentLevel(top[0], byId)]}). ` : ''}{b.unassigned_critical_tasks} משימות קריטיות ללא גורם מטפל.
            </p>
            {b.headline && <p>{b.headline}</p>}
            <h2>הקריטיים כרגע</h2>
            <ul>{b.top_critical.map((x, i) => <li key={i}>{x.text} [{x.event_ids.join(', ')}]</li>)}</ul>
            <h2>צפוי בשעה הקרובה</h2>
            <ul>{b.expected_impacts.length ? b.expected_impacts.map((x, i) => <li key={i}>{x.text}</li>) : <li>אין תחזית לפגיעה נוספת</li>}</ul>
            <h2>לא מאומת</h2>
            <ul>{b.unverified.length ? b.unverified.map((x, i) => <li key={i}>{x.text}</li>) : <li>אין</li>}</ul>
            <h2>החלטות לאישור</h2>
            <ul>{b.decision_options.map((d) => <li key={d.suggestion_id}>{d.decision}: {d.options[0]?.upside}. מחיר: {d.options[0]?.cost}</li>)}</ul>
            <h2>יחידות בשטח</h2>
            <ul>
              {state.tasks.filter((t) => isOpenTask(t) && t.field).length
                ? state.tasks.filter((t) => isOpenTask(t) && t.field).map((t) => {
                  const unit = state.resources.find((r) => r.id === t.resource_id)
                  return <li key={t.id}>{unit?.name}: {PHASE[t.field.phase]?.he}, אל {t.field.to?.name}{t.field.distance_km ? ` (${t.field.distance_km} ק״מ ברחובות, כ-${t.field.eta_reported ?? t.field.eta_minutes} דק׳ נסיעה)` : ''}. משימה {t.id}: {t.title}</li>
                })
                : <li>אף יחידה לא נשלחה עדיין</li>}
            </ul>
            <h2>משימות</h2>
            <table>
              <tbody>
                {state.tasks.length ? state.tasks.map((t) => <tr key={t.id}><td>{t.id}</td><td>{t.title}</td><td>{TASK_STATUS[t.status] || t.status}</td></tr>)
                  : <tr><td>טרם אושרו משימות</td></tr>}
              </tbody>
            </table>
            <p className="report-page__foot">
              מקור התדריך: {b.source === 'ai' ? 'מודל שפה מקומי' : 'גיבוי בלי מודל שפה'}. {num(state.summary.events)} דיווחים.{' '}
              {state.forecast.map((f) => `${f.service_name}: ${minutes(f.within_minutes, f.already_likely)}`).join('; ')}
            </p>
          </article>
        )}
      </div>
    </div>
  )
}
