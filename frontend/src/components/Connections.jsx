import { useState } from 'react'
import { SOURCE, clock, num, pct } from '../util'

// What the ML connected to this incident, and why. Every number is the link model's own (state.incidents[].links,
// .kept_apart, state.models.link): for a pair of reports, each feature's learned weight x its value, added to the
// model's starting point, gives the logit; probability = 1 / (1 + e^-logit); at or above the threshold the two
// reports are one incident. Nothing is worked out here: the console only lays the model's arithmetic out.

const signed = (x) => (x == null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`)

export default function Connections({ state, inc, byId, evs }) {
  const model = state.models?.link
  const links = [...(inc.links || [])].sort((a, b) => b.score - a.score)
  const apart = inc.kept_apart || []
  if (!links.length && !apart.length) return null
  const who = (id) => {
    const e = byId[id]
    return e ? `${SOURCE[e.source] || e.source} (${id})` : id
  }
  const backed = evs.filter((e) => e.confidence?.corroborated_by?.length)
  const ps = links.map((l) => l.score)
  const range = ps.length > 1 && pct(Math.min(...ps)) !== pct(Math.max(...ps)) ? `${pct(Math.min(...ps))}–${pct(Math.max(...ps))}` : pct(ps[0])
  const summary = links.length
    ? `ה-ML חיבר ${evs.length} דיווחים לאירוע אחד (${range}): מה מחובר ולמה`
    : 'דיווח בודד: מה ה-ML בדק ולמה לא חיבר'

  return (
    <details className="more conn">
      <summary className="tiny">{summary}</summary>
      {evs.length > 1 && (
        <ul className="mini">{evs.map((e) => <li key={e.id}>{clock(e.timestamp)} · {SOURCE[e.source] || e.source} ({e.id}): {e.title}</li>)}</ul>
      )}
      {links.map((l) => <Pair key={`${l.a}-${l.b}`} l={l} who={who} model={model} />)}
      {apart.length > 0 && <p className="conn__h">{links.length ? 'הכי קרובים מבחוץ, ולא חוברו' : 'הכי קרובים, ולא חוברו'}</p>}
      {apart.map((k) => (
        <Pair key={`${k.event_id}-${k.other_event_id}`} l={{ ...k, a: k.event_id, b: k.other_event_id }} who={who} model={model} apart />
      ))}
      {backed.length > 0 && (
        <p className="conn__note">
          אימות הדדי: {backed.map((e) => `${who(e.id)} מחוזק על ידי ${e.confidence.corroborated_by.join(', ')}`).join(' · ')}.
          {' '}מקור אחר שמדווח על אותו מקום מעלה את הוודאות.
        </p>
      )}
      <HowLinks model={model} />
    </details>
  )
}

function Pair({ l, who, model, apart }) {
  const [all, setAll] = useState(false)
  const why = l.why || []
  const shown = all ? why : why.slice(0, 3)
  const over = l.score >= l.threshold
  return (
    <div className={`pair${apart ? ' pair--apart' : ''}`}>
      <div className="pair__head">
        <b className="pair__p num">{pct(l.score)}</b>
        <span className="pair__who">{who(l.a)} {apart ? '·' : '↔'} {who(l.b)}</span>
        {l.kind === 'duplicate' && <span className="pair__tag" title="אותו מקום, אותו סוג, בהפרש של דקות: נספר פעם אחת">אותו דבר פעמיים</span>}
        {apart && l.other_incident_id && <span className="pair__tag">באירוע {l.other_incident_id}</span>}
      </div>
      {l.scorer === 'model' ? (
        <ol className="calc">
          <li className="calc__row calc__row--base"><span>נקודת המוצא של המודל (בלי שום ראיה)</span><b className="num">{signed(model?.intercept)}</b></li>
          {shown.map((w) => (
            <li key={w.feature} className={`calc__row ${w.effect >= 0 ? 'is-up' : 'is-down'}`} title={`ערך ${w.value} × משקל ${w.weight} = ${w.effect}`}>
              <span>{w.label}{w.detail ? <i> · {w.detail}</i> : null}</span>
              <b className="num">{signed(w.effect)}</b>
            </li>
          ))}
          {why.length > 3 && (
            <li><button type="button" className="calc__more" onClick={() => setAll(!all)}>{all ? 'פחות' : `ועוד ${why.length - 3} מאפיינים`}</button></li>
          )}
          <li className="calc__row calc__row--sum">
            <span>סכום {signed(l.logit)} ← הסתברות {pct(l.score)}, {over ? 'מעל הסף' : 'מתחת לסף'} של {pct(l.threshold)}: {over ? 'מחוברים' : 'לא מחוברים'}</span>
          </li>
        </ol>
      ) : (
        <p className="small">
          {l.scorer === 'time_rule' ? 'יותר משעתיים בין הדיווחים: לא מחברים בכלל (כלל קבוע).' : (l.reasons || []).map((r) => r.text).join(' · ')}
        </p>
      )}
    </div>
  )
}

function HowLinks({ model }) {
  if (!model || model.model !== 'logistic regression') {
    return <p className="conn__how">הקישור נקבע עכשיו לפי כללים ידניים: המודל המאומן לא נטען.</p>
  }
  const t = model.test || {}
  const base = model.test_rules_baseline || {}
  return (
    <p className="conn__how">
      <b>איך ה-ML מחליט מה מחובר:</b> לכל זוג דיווחים מחושבים {model.features} מאפיינים: מרחק, הפרש זמן, שירות משותף או תלוי,
      דמיון תוכן, ושילובים שלהם. כל מאפיין כפול המשקל שהמודל למד, ונקודת המוצא ({signed(model.intercept)}) ועוד כל התרומות
      נותנות הסתברות. מ-{pct(model.threshold)} ומעלה שני הדיווחים הם אותו אירוע. זו רגרסיה לוגיסטית שאומנה
      {model.trained ? ` ב-${model.trained}` : ''} על {num(model.training_pairs)} זוגות דיווחים מתרחישים מדומים, כי אין נתוני
      אמת מתויגים. בבדיקה על תרחישים שהמודל לא ראה: דיוק {pct(t.precision)}, כיסוי {pct(t.recall)},
      ו-{pct(t.exact_match)} מהתרחישים קובצו בדיוק (כללים שנכתבו ביד: {pct(base.exact_match)}).
    </p>
  )
}
