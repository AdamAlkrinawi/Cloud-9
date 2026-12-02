import { useEffect, useState } from 'react'
import { get } from '../api'
import { LEVEL_HE, PHASE, TASK_STATUS, clock, incidentLevel, isOpenTask, minutes, num, rankedIncidents, worldClockText } from '../util'
import { Icon } from './icons'

const worldTime = (state, clockOffset) => worldClockText(state, clockOffset)

const Ids = ({ ids }) => (ids?.length ? <span className="report-page__ids num">{ids.join(', ')}</span> : null)

// SITREP: one printable page from /state and /briefing
export default function Sitrep({ state, onClose }) {
  const [b, setB] = useState(null)
  const [err, setErr] = useState(null)
  const [asOf] = useState(() => worldTime(state))
  useEffect(() => { get('/briefing').then(setB).catch((e) => setErr(e.message)) }, [])
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const top = rankedIncidents(state)
  const inField = state.tasks.filter((t) => isOpenTask(t) && t.field)
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sitrep-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal__bar">
          <h2 id="sitrep-title">דוח מצב לראש העיר</h2>
          <span className="modal__hint">תצוגה מקדימה להדפסה</span>
          <span className="grow" />
          <button type="button" className="btn btn--go" onClick={() => window.print()} disabled={!b}>הדפסה או PDF</button>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה" title="סגירה (Esc)" autoFocus><Icon name="close" /></button>
        </div>
        <div className="modal__body">
          {err && <p className="errorbox">התדריך לא נטען: {err}</p>}
          {!b && !err && <p className="modal__loading">טוען תדריך…</p>}
          {b && (
            <article className="report-page">
              <header className="report-page__head">
                <div>
                  <h1>דוח מצב (SITREP): {state.city?.name || ''}</h1>
                  <p className="report-page__meta">
                    נכון לשעה <b className="num">{asOf}</b> · דיווח אחרון <span className="num">{clock(state.generated_at)}</span> · {num(state.summary?.events ?? state.events.length)} דיווחים
                  </p>
                </div>
                <span className="simtag">סימולציה · {state.scenario_id}</span>
              </header>
              <p className="report-page__bl">
                <span>שורה תחתונה</span>
                {top[0] ? `${top[0].label} (${LEVEL_HE[incidentLevel(top[0], byId)]}). ` : ''}{b.unassigned_critical_tasks} משימות קריטיות ללא גורם מטפל.
              </p>
              {b.headline && <p className="report-page__lead">{b.headline}</p>}

              <h2>הקריטיים כרגע</h2>
              <ul>{b.top_critical.length ? b.top_critical.map((x, i) => <li key={i}>{x.text} <Ids ids={x.event_ids} /></li>) : <li>אין</li>}</ul>
              <h2>צפוי בשעה הקרובה</h2>
              <ul>{b.expected_impacts.length ? b.expected_impacts.map((x, i) => <li key={i}>{x.text}</li>) : <li>אין תחזית לפגיעה נוספת</li>}</ul>
              <h2>לא מאומת</h2>
              <ul>{b.unverified.length ? b.unverified.map((x, i) => <li key={i}>{x.text}</li>) : <li>אין</li>}</ul>
              <h2>החלטות לאישור</h2>
              <ul>
                {b.decision_options.length ? b.decision_options.map((d) => (
                  <li key={d.suggestion_id}>
                    <b>{d.decision}</b>
                    {d.options[0]?.upside && <>. {d.options[0].upside}</>}
                    {d.options[0]?.cost && <span className="report-page__cost">. מחיר: {d.options[0].cost}</span>}
                  </li>
                )) : <li>אין החלטות שממתינות</li>}
              </ul>
              <h2>יחידות בשטח</h2>
              <ul>
                {inField.length
                  ? inField.map((t) => {
                    const unit = state.resources.find((r) => r.id === t.resource_id)
                    return <li key={t.id}><b>{unit?.name || t.resource_id}</b>: {PHASE[t.field.phase]?.he}, אל {t.field.to?.name}{t.field.distance_km ? ` (${t.field.distance_km} ק״מ ברחובות, כ-${t.field.eta_reported ?? t.field.eta_minutes} דק׳ נסיעה)` : ''}. משימה <span className="num">{t.id}</span>: {t.title}</li>
                  })
                  : <li>אף יחידה לא נשלחה עדיין</li>}
              </ul>
              <h2>משימות</h2>
              {state.tasks.length ? (
                <table>
                  <thead><tr><th>מס׳</th><th>משימה</th><th>סטטוס</th></tr></thead>
                  <tbody>{state.tasks.map((t) => <tr key={t.id}><td className="num">{t.id}</td><td>{t.title}</td><td>{TASK_STATUS[t.status] || t.status}</td></tr>)}</tbody>
                </table>
              ) : <p className="report-page__none">טרם אושרו משימות</p>}
              <footer className="report-page__foot">
                <p>מקור התדריך: {b.source === 'ai' ? 'מודל שפה מקומי' : 'גיבוי בלי מודל שפה'}.</p>
                {state.forecast.length > 0 && <p>תחזית שירותים: {state.forecast.map((f) => `${f.service_name}: ${minutes(f.within_minutes, f.already_likely)}`).join('; ')}</p>}
              </footer>
            </article>
          )}
        </div>
      </div>
    </div>
  )
}
