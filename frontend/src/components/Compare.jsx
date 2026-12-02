import { LEVEL_HE, SCOPE, etaText, incidentLevel, rankedIncidents, thousands } from '../util'
import { Icon } from './icons'

// Two incidents side by side, to decide between A and B: lives first, then what else fails (the chain reaction:
// the services they hit, the critical sites they are near, what the forecast expects), how soon, and who handles
// each. The verdict follows a plain rule, not the AI: life first; then the larger chain reaction; then the sooner.
// Whether they compete for the same body (the same units) or can both be forwarded now comes from the prepared tasks.
const LIFE = 70           // life-safety component (0..100) at which an incident is a threat to life

export default function Compare({ state, a, b, setB, onPick, onClose }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const ranked = rankedIncidents(state)
  const A = facts(state, a, byId)
  const B = b ? facts(state, b, byId) : null
  const verdict = B ? decide(A, B) : null

  return (
    <section className="compare glass" aria-label="השוואה בין שני אירועים">
      <header className="compare__head">
        <h3>א׳ מול ב׳: מה קודם?</h3>
        <label className="compare__pick">
          <span>ב׳:</span>
          <select value={b?.id || ''} onChange={(e) => setB(ranked.find((i) => i.id === e.target.value) || null)}>
            {ranked.filter((i) => i.id !== a.id).map((i) => <option key={i.id} value={i.id}>{Math.round(i.score)} · {i.label}</option>)}
          </select>
        </label>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      {B ? (
        <>
          <div className="compare__grid">
            <span />
            <Head f={A} tag="א׳" onPick={onPick} />
            <Head f={B} tag="ב׳" onPick={onPick} />
            <Row label="סכנת חיים" a={A.lifeText} b={B.lifeText} win={A.life >= LIFE || B.life >= LIFE ? (A.life > B.life ? 'a' : B.life > A.life ? 'b' : null) : null} />
            <Row label="תגובת שרשרת" a={A.chainText} b={B.chainText} win={A.chain > B.chain ? 'a' : B.chain > A.chain ? 'b' : null} />
            <Row label="מתי" a={A.soonText} b={B.soonText} win={A.soon < B.soon ? 'a' : B.soon < A.soon ? 'b' : null} />
            <Row label="מי מטפל" a={A.whoText} b={B.whoText} />
          </div>
          <div className={`compare__verdict${verdict.first === 'a' ? ' is-a' : ' is-b'}`}>
            <b>קודם {verdict.first === 'a' ? 'א׳' : 'ב׳'}: {verdict.why}</b>
            <span>{verdict.parallel}</span>
          </div>
          <p className="compare__rule">הכלל: חיי אדם קודם לכול; אחר כך מה שמשבית יותר תושבים; אחר כך מה שקורה מוקדם יותר. לא AI: הרכיבים של ציון ה-ML, האתרים הקריטיים והתחזית.</p>
        </>
      ) : <p className="small compare__empty">אין עוד אירוע להשוות אליו.</p>}
    </section>
  )
}

function Head({ f, tag, onPick }) {
  return (
    <button type="button" className={`compare__inc compare__inc--${f.lvl}`} onClick={() => onPick(f.inc.lead_event_id)}>
      <span className="compare__tag">{tag}</span>
      <b>{f.inc.label}</b>
      <span>{Math.round(f.inc.score)} · {LEVEL_HE[f.lvl]}</span>
    </button>
  )
}

function Row({ label, a, b, win }) {
  return (
    <>
      <span className="compare__label">{label}</span>
      <span className={`compare__cell${win === 'a' ? ' is-win' : ''}`}>{a}</span>
      <span className={`compare__cell${win === 'b' ? ' is-win' : ''}`}>{b}</span>
    </>
  )
}

// what the state says about one incident, for the comparison
function facts(state, inc, byId) {
  const evs = inc.event_ids.map((id) => byId[id]).filter(Boolean)
  const life = Math.max(0, ...evs.map((e) => e.risk?.components?.life_safety || 0))
  const hurt = Math.max(0, ...evs.map((e) => (/פצוע|לכוד|הרוג|נפגע/.test(`${e.title} ${e.description || ''}`) ? e.affected_population || 1 : 0)))
  const ids = new Set(inc.event_ids)
  // the chain reaction: services it hits now (what their failure reaches), critical sites it is near, the forecast
  const services = state.services || []
  const hit = services.filter((s) => (s.event_ids || []).some((x) => ids.has(x)))
  const near = evs.flatMap((e) => e.near_sites || [])
  const forecast = (state.forecast || []).filter((f) => f.event_ids.some((x) => ids.has(x)))
  const reach = [
    ...hit.map((s) => s.if_down?.residents || s.population_served || 0),
    ...near.map((s) => (s.residents || 0) * (s.weight || 1)),
    ...forecast.map((f) => f.population || 0),
  ]
  const chain = Math.max(0, ...reach)
  const soon = Math.min(999, ...forecast.map((f) => (f.already_likely ? 0 : f.within_minutes)))
  const agencies = [...new Set(state.suggested_tasks.filter((s) => s.event_ids.some((x) => ids.has(x))).map((s) => s.agency?.name).filter(Boolean))]
  const lvl = incidentLevel(inc, byId)
  const scopeWord = near[0] ? `${near[0].metres} מ׳ מ${near[0].name} (${SCOPE[near[0].scope] || ''})` : hit[0]?.if_down ? `${hit[0].name}: ${SCOPE[hit[0].if_down.scope]}` : null
  return {
    inc, lvl, life, chain, soon, agencies,
    lifeText: life >= LIFE ? `איום על חיים (${Math.round(life)})${hurt > 1 ? ` · ${hurt} נפגעים לפי הדיווח` : ''}` : `לא איום מיידי על חיים (${Math.round(life)})`,
    chainText: chain ? `${thousands(Math.round(chain))} תושבים${scopeWord ? ` · ${scopeWord}` : ''}${forecast.length ? ` · ${forecast.length} שירותים בתחזית` : ''}` : 'לא נצפית פגיעה בשירותים',
    soonText: forecast.length ? etaText(forecast.reduce((x, y) => ((x.already_likely ? 0 : x.within_minutes) <= (y.already_likely ? 0 : y.within_minutes) ? x : y))) : 'אין צפי לפגיעה נוספת',
    whoText: agencies.length ? agencies.join(', ') : 'הועבר כבר, או אין משימה מוכנה',
  }
}

// the rule: life first; then the larger chain reaction; then the sooner; and whether they compete for the same body
function decide(A, B) {
  let first, why
  const aLife = A.life >= LIFE, bLife = B.life >= LIFE
  if (aLife !== bLife) { first = aLife ? 'a' : 'b'; why = 'יש בו איום על חיי אדם' }
  else if (aLife && bLife && Math.abs(A.life - B.life) >= 5) { first = A.life > B.life ? 'a' : 'b'; why = 'סכנת החיים בו גבוהה יותר' }
  else if (Math.abs(A.chain - B.chain) >= 1000) { first = A.chain > B.chain ? 'a' : 'b'; why = 'תגובת השרשרת שלו משביתה יותר תושבים' }
  else if (A.soon !== B.soon) { first = A.soon < B.soon ? 'a' : 'b'; why = 'הפגיעה הבאה שלו קרובה יותר' }
  else { first = A.inc.score >= B.inc.score ? 'a' : 'b'; why = 'ציון ה-ML שלו גבוה יותר' }
  const shared = A.agencies.filter((x) => B.agencies.includes(x))
  const parallel = shared.length
    ? `שניהם צריכים את ${shared.join(', ')}: אם אין יחידות לשניהם, ${first === 'a' ? 'א׳' : 'ב׳'} מקבל אותן קודם.`
    : A.agencies.length && B.agencies.length ? 'הם לא מתחרים על אותו גורם: אפשר להעביר את שניהם עכשיו, במקביל.' : ''
  return { first, why, parallel }
}
