import { useEffect, useState } from 'react'
import { get } from '../api'
import { LEVEL_HE, clock } from '../util'
import { Icon, Spinner } from './icons'

// The debrief (תחקיר): what happened when, and how fast the command center responded. From the timeline, the
// reports and the tasks only (GET /debrief, backend/debrief.py), no AI: every number can be checked.
const SLOW = 3

export default function Debrief({ state, incidentId, onPick, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [one, setOne] = useState(false)                  // the whole run, or only the incident on the card
  const key = `${state.timeline?.length || 0}|${one ? incidentId : ''}`
  useEffect(() => {
    let alive = true
    get(`/debrief${one && incidentId ? `?incident_id=${encodeURIComponent(incidentId)}` : ''}`)
      .then((d) => { if (alive) { setData(d); setError(null) } })
      .catch((e) => { if (alive) setError(e.message) })
    return () => { alive = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const m = (x) => (x == null ? '—' : `${x} דק׳`)
  return (
    <section className="debrief glass" aria-label="תחקיר">
      <header className="debrief__head">
        <h3>תחקיר{data?.from ? ` · ${clock(data.from)}–${clock(data.to)}` : ''}</h3>
        {incidentId && (
          <label className="debrief__one"><input type="checkbox" checked={one} onChange={(e) => setOne(e.target.checked)} /> רק האירוע שבכרטיס</label>
        )}
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      {!data && !error && <p className="small debrief__pad"><Spinner /> מחשב…</p>}
      {error && <p className="small debrief__pad">התחקיר לא נטען: {error}</p>}
      {data && (
        <div className="debrief__body">
          <p className="debrief__counts">
            {data.counts.reports} דיווחים · {data.counts.incidents} אירועים ({data.counts.serious} חמורים) · {data.counts.duplicates} כפולים אוחדו
            {data.counts.flagged ? ` · ${data.counts.flagged} סומנו כחשודים` : ''}
          </p>
          {data.lessons.length > 0 && (
            <ul className="debrief__lessons">{data.lessons.map((x, i) => <li key={i}>{x}</li>)}</ul>
          )}
          <h4>האירועים: מהדיווח הראשון עד היחידה במקום</h4>
          <table className="debrief__table">
            <thead><tr><th>אירוע</th><th>דיווח ראשון</th><th>הועבר אל</th><th>עד ההעברה</th><th>עד תשובת הגורם</th><th>עד ההגעה</th></tr></thead>
            <tbody>
              {data.incidents.map((r) => (
                <tr key={r.incident_id} className={r.level === 'critical' || r.level === 'high' ? 'is-serious' : ''}>
                  <td><button type="button" className="linkish" onClick={() => onPick(r.incident_id)}>{r.label}</button>
                    <small> · {LEVEL_HE[r.level]}{r.reports > 1 ? ` · ${r.reports} דיווחים` : ''}</small></td>
                  <td className="num">{clock(r.first_report)}</td>
                  <td>{r.forwarded_to.length ? r.forwarded_to.join(', ') : r.open ? <span className="debrief__miss">לא הועבר</span> : 'משימה פנימית'}</td>
                  <td className={`num${r.minutes_to_forward > SLOW ? ' debrief__slow' : ''}`}>{m(r.minutes_to_forward)}</td>
                  <td className="num">{m(r.minutes_to_answer)}</td>
                  <td className="num">{m(r.minutes_to_arrival)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.forecast.length > 0 && (
            <>
              <h4>התחזית מול מה שקרה</h4>
              <table className="debrief__table">
                <thead><tr><th>שירות</th><th>נכנס לתחזית</th><th>דווח שנפגע</th><th>הקדים ב-</th></tr></thead>
                <tbody>
                  {data.forecast.map((f) => (
                    <tr key={f.service_id}>
                      <td>{f.name}</td><td className="num">{clock(f.warned_at)}</td>
                      <td className="num">{f.confirmed_at ? clock(f.confirmed_at) : 'לא דווח'}</td>
                      <td className="num">{f.lead_minutes != null ? `${f.lead_minutes} דק׳` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <p className="debrief__note">מחושב מציר הזמן, מהדיווחים ומהמשימות בלבד, בלי AI. הזמנים לפי השעה שבה כל מידע נשלח מהשטח.</p>
        </div>
      )}
    </section>
  )
}
