import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import { useAdvice, useElapsed } from '../hooks'
import {
  COMPONENT, FLAG, LEVEL_HE, PHASE, PHASE_ORDER, PRIORITY, RESOURCE_TYPE, SOURCE, TASK_STATUS,
  SCOPE, agencyForType, clock, distinctCount, etaText, howClassified, incidentLevel, isFree, isOpenTask, num, pct, positionAge, shortUnit, thousands,
} from '../util'
import Connections from './Connections'
import { Icon, Spinner } from './icons'

const PRIO = { critical: 0, high: 1, normal: 2 }
// "life first" (backend/playbook.json life_rank): people in danger now, then the services that keep people alive, then
// the rest; the state already lists suggested_tasks in this order, and the system's recommendation is the first one
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

// One incident, and its whole way through the system, top to bottom:
// the report(s) -> the ML score -> what the local AI says -> your decision -> the unit in the field.
// Each step lights up when it is done. Nothing is sent anywhere until you press "approve".
export default function DecisionCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, onStart, toast, clockOffset,
  newcomer, onCompare, onSwitch, onDismissNew }) {
  if (!inc) return <EmptyCard state={state} onStart={onStart} />
  return <IncidentCard key={inc.id} state={state} inc={inc} rank={rank} follow={follow} onFollow={onFollow} onStep={onStep}
    onPick={onPick} onUnit={onUnit} toast={toast} clockOffset={clockOffset}
    newcomer={newcomer} onCompare={onCompare} onSwitch={onSwitch} onDismissNew={onDismissNew} />
}

function IncidentCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, toast, clockOffset, newcomer, onCompare, onSwitch, onDismissNew }) {
  const byId = Object.fromEntries(state.events.map((e) => [e.id, e]))
  const evs = inc.event_ids.map((id) => byId[id]).filter(Boolean).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
  const lead = byId[inc.lead_event_id] || evs[0]
  const lvl = incidentLevel(inc, byId)
  const ids = new Set(inc.event_ids)
  const suggestions = state.suggested_tasks.filter((s) => s.event_ids.some((e) => ids.has(e))).sort(lifeOrder)
  const tasks = state.tasks.filter((t) => t.event_ids.some((e) => ids.has(e)))
  const forecast = state.forecast.filter((f) => f.event_ids.some((e) => ids.has(e)))
  const serviceName = Object.fromEntries((state.services || []).map((x) => [x.id, x.name]))
  const free = state.resources.filter(isFree).map((r) => r.id).join(',')
  const adviceKey = `${inc.event_ids.join(',')}|${Math.round(inc.score)}|${suggestions.map((s) => s.id + (s.suggested_resource_id || '')).join(',')}|${tasks.map((t) => t.id + t.status).join(',')}|${free}`
  const { advice, loading, error } = useAdvice(inc.id, adviceKey)
  const rec = advice?.options?.[0]

  // the choices: the recommended task first (the system's, life first; the advice names the same one), then every
  // other task the system prepared for this incident, in the same order. The AI's own pick is marked, never preselected.
  const linked = (rec?.suggestion_id && suggestions.find((s) => s.id === rec.suggestion_id)) || null
  const recommended = linked || suggestions[0] || null
  const aiOwn = advice?.ai_choice || null      // the AI's blind pick; null when there was no real choice
  const choices = []
  if (recommended) choices.push({ key: recommended.id, kind: 'suggestion', s: recommended, rec: true })
  // with no prepared task at all, the AI's own words become the choice, only when they are fresh and not already
  // being done: right after an approval the old answer is still on screen while the new one is written
  const bare = (s) => String(s || '').replace(/[()\s.,׳'"״-]/g, '')
  const kindAtWork = rec?.resource_type && tasks.some((t) => isOpenTask(t) && state.resources.find((r) => r.id === t.resource_id)?.type === rec.resource_type)
  const alreadyDone = tasks.some((t) => bare(t.title) === bare(rec?.title))
  if (!suggestions.length && rec && advice.source === 'ai' && !loading && !kindAtWork && !alreadyDone) {
    choices.push({ key: 'ai', kind: 'free', title: rec.title, free: true })
  }
  suggestions.filter((s) => s !== recommended).forEach((s) => choices.push({ key: s.id, kind: 'suggestion', s }))
  const aiOther = aiOwn && !aiOwn.agrees && choices.some((c) => c.key === aiOwn.suggestion_id) ? aiOwn.suggestion_id : null
  const [picked, setPicked] = useState(null)
  const chosen = choices.find((c) => c.key === picked) || choices[0] || null

  // the unit on the map is the one the body that got the report sent, once it answered
  const fieldUnit = tasks.find((t) => isOpenTask(t) && t.resource_id)?.resource_id || null
  useEffect(() => { onUnit(fieldUnit) }, [fieldUnit]) // eslint-disable-line react-hooks/exhaustive-deps

  // who gets the report: the body of the prepared task, or for the AI's own words the body of the kind of unit it names
  const agencyOf = (c) => (c?.kind === 'suggestion' ? c.s.agency : agencyForType(state, rec?.resource_type))
  const [busy, setBusy] = useState(false)
  const approve = async (c) => {
    setBusy(true)
    const to = agencyOf(c)
    try {
      const t = c.kind === 'suggestion'
        ? await post('/tasks', to ? { suggestion_id: c.s.id, forward: true } : { suggestion_id: c.s.id, resource_id: c.s.suggested_resource_id || null })
        : await post('/tasks', { title: c.title, priority: lvl === 'critical' ? 'critical' : 'high', event_ids: inc.event_ids, ...(to ? { forward: true, agency_id: to.id } : {}) })
      toast(to ? `הועבר ל${to.name}: ${t.title}` : `אושר: ${t.title}`, 'ok')
      setPicked(null)
    } catch (e) { toast(e.message, 'warn') }
    setBusy(false)
  }

  const s3 = advice ? 'done' : 'active'
  const s4 = tasks.length && !suggestions.length ? 'done' : choices.length ? 'active' : 'todo'
  const s5 = !tasks.length ? 'todo' : tasks.some(isOpenTask) ? 'active' : 'done'
  const flags = [...new Set(evs.flatMap((e) => e.confidence?.flags || []))]
  const distinct = distinctCount(evs)
  const sources = [...new Set(evs.map((e) => SOURCE[e.source] || e.source))]
  const parts = Object.entries(lead?.risk?.components || {}).sort((a, b) => b[1] - a[1])
  const chosenTo = agencyOf(chosen)

  return (
    <section className={`card glass card--${lvl}`} aria-label={`אירוע ${inc.id}`}>
      <header className="card__top">
        <div className="card__nav">
          {follow
            ? <span className="card__follow"><i /> הדחוף ביותר עכשיו</span>
            : <button type="button" className="card__back" onClick={onFollow}>חזרה לדחוף ביותר</button>}
          <span className="grow" />
          {rank.total > 1 && onCompare && (
            <button type="button" className="card__cmp" onClick={() => onCompare('')} title="להשוות לאירוע אחר: מה קודם (חיי אדם, תגובת שרשרת, זמן)">השוואה</button>
          )}
          <span className="card__pos">{rank.index + 1} מתוך {rank.total}</span>
          <button type="button" className="iconbtn" onClick={() => onStep(-1)} disabled={rank.index <= 0} aria-label="האירוע הדחוף יותר"><Icon name="prev" /></button>
          <button type="button" className="iconbtn" onClick={() => onStep(1)} disabled={rank.index >= rank.total - 1} aria-label="האירוע הבא"><Icon name="next" /></button>
        </div>
        <h2 className="card__title">{inc.label}</h2>
        <div className="card__meta">
          <span className={`lvlword lvlword--${lvl}`}>{Math.round(inc.score)} · {LEVEL_HE[lvl]}</span>
          {lead?.location?.area && <span>{lead.location.area}</span>}
          <span>{clock(lead?.timestamp)}</span>
          <span>{inc.id}</span>
        </div>
      </header>

      {/* a new urgent suspicion while you handle this one: on the same screen, with a comparison */}
      {newcomer && (
        <div className="newcomer" role="status">
          <span className="newcomer__dot" aria-hidden="true" />
          <span className="newcomer__text">חשד חדש: <b>{newcomer.label}</b> · {Math.round(newcomer.score)}</span>
          <button type="button" className="btn btn--sm" onClick={() => onCompare(newcomer.id)}>השוואה</button>
          <button type="button" className="btn btn--sm btn--quiet" onClick={() => onSwitch(newcomer)}>מעבר</button>
          <button type="button" className="iconbtn iconbtn--sm" onClick={onDismissNew} aria-label="סגירה"><Icon name="close" size={14} /></button>
        </div>
      )}

      <div className="card__body card__enter">
        <ol className="flow">
          {/* 1. what came in */}
          <Step n={1} state="done" label="דיווח" aside={evs.length > 1 ? `${evs.length} דיווחים · ${sources.join(', ')}` : SOURCE[lead?.source] || lead?.source}>
            <p className="quote clamp2">{lead?.description || lead?.title}</p>
            {evs.some((e) => e.raw?.manual) && (
              <span className="manualline">דיווח ידני של המפעיל{evs.every((e) => e.raw?.manual) ? '' : ` (${evs.filter((e) => e.raw?.manual).length} מתוך ${evs.length})`} · לא מאומת</span>
            )}
            {flags.length > 0 && <div className="warnlines">{flags.map((f) => <span key={f} className="warnline">{FLAG[f]?.he || f}</span>)}</div>}
            {distinct < evs.length && <p className="tiny">{evs.length} דיווחים, {distinct} שונים: השאר הם אותו דבר שדווח שוב</p>}
            {/* what the ML connected to this incident, with the link model's own arithmetic for every pair */}
            <Connections state={state} inc={inc} byId={byId} evs={evs} />
          </Step>

          {/* 2. how bad: the ML score */}
          <Step n={2} state="done" label="ציון סיכון (ML)" aside={`${Math.round(inc.score)} ${LEVEL_HE[lvl]}`}>
            <p className="small">
              {parts.slice(0, 2).map(([k, v], i) => <span key={k}>{i ? ' · ' : ''}{COMPONENT[k] || k} <b className="num">{Math.round(v)}</b></span>)}
              {lead?.risk?.real_data && <> · נלמד מ-{num(lead.risk.real_data.similar_calls)} קריאות 911 אמיתיות</>}
            </p>
            {(() => {
              // a physical report close to a critical site: what that site carries (ML, distance; no AI)
              const near = evs.flatMap((e) => e.near_sites || []).sort((a, b) => a.metres - b.metres)[0]
              return near ? (
                <p className="impact impact--site"><b>{near.metres} מ׳ מ{near.name}</b>: אם ייפגע, {SCOPE[near.scope] || near.scope} ({thousands(near.residents)} תושבים)</p>
              ) : null
            })()}
            {/* one short line each; the chain itself is drawn on the map and in the dependency graph (hover: here too) */}
            {forecast.slice(0, 2).map((f) => (
              <p key={f.service_id} className="impact"
                title={`${f.chain?.length > 1 ? `שרשרת: ${f.chain.map((id) => serviceName[id] || id).join(' ← ')}. ` : ''}ודאות ${pct(f.confidence)}: הוודאות של הדיווח שמתחיל את השרשרת, וקצת פחות בכל שלב`}>
                צפוי: <b>{f.service_name}</b> · {etaText(f)} · ודאות {pct(f.confidence)}
              </p>
            ))}
            <details className="more">
              <summary className="tiny">פירוט הציון</summary>
              <div className="score__parts">
                {parts.map(([k, v]) => (
                  <div className="part" key={k}><span>{COMPONENT[k] || k}</span><span className="part__bar"><i style={{ width: `${Math.max(2, Math.min(100, v))}%` }} /></span><b>{Math.round(v)}</b></div>
                ))}
              </div>
              {lead?.risk?.real_data && (
                <p className="source911">{pct(lead.risk.real_data.p_emergency)} מקריאות "{lead.risk.real_data.call_type_he}" טופלו כחירום, {pct(lead.risk.real_data.p_large)} הצריכו 5 יחידות ומעלה.</p>
              )}
              {lead?.risk?.real_data && state.models?.danger && (
                <p className="source911">
                  מודל הסכנה: שתי רגרסיות לוגיסטיות על {num(state.models.danger.train_calls)} קריאות 911 אמיתיות (סן פרנסיסקו),
                  נבדקו על {num(state.models.danger.test_calls)} קריאות מ-2024 שלא ראו: AUROC {state.models.danger.auroc_emergency} לחירום,
                  {' '}{state.models.danger.auroc_large} לתגובה של 5 יחידות ומעלה (0.5 = ניחוש, 1 = מושלם).
                </p>
              )}
              {lead && !lead.risk?.real_data && <p className="source911">לסוג הדיווח הזה אין קריאות 911 דומות: סכנת החיים היא הערך שהצוות קבע לקטגוריה, כפול החומרה שדווחה.</p>}
            </details>
          </Step>

          {/* 3. what to do first: the system's choice (life first), explained by the local AI, and the AI's own pick */}
          <Step n={3} state={s3} label="מה לעשות קודם" aside={advice && loading ? 'מתעדכן…' : null}>
            <Recommendation advice={advice} loading={loading} error={error} writing={state.assistant?.writing === `advice:${inc.id}`} onPick={onPick}
              first={recommended} aiOther={aiOther} onChooseAi={() => aiOther && setPicked(aiOther)} />
          </Step>

          {/* 4. the commander decides what to forward, and to whom: the body that gets it sends its own unit */}
          <Step n={4} state={s4} label="למי להעביר" big>
            {choices.length > 0 ? (
              <div className="choices" role="radiogroup" aria-label="מה להעביר ולמי">
                {choices.length > 1 && recommended && <p className="small">לפי חיי אדם קודם: הראשונה מומלצת. הבחירה שלך.</p>}
                {choices.map((c, i) => (
                  <Choice key={c.key} c={c} i={i} on={chosen === c} onPick={() => setPicked(c.key)} to={agencyOf(c)} aiOwn={c.key === aiOther} />
                ))}
              </div>
            ) : tasks.length > 0
              ? <p className="approved"><Icon name="check" /> הועבר. אין עוד מה להעביר באירוע הזה.</p>
              : <p className="small">אין משימה מוכנה לאירוע הזה. {advice ? '' : 'ה-AI עוד כותב.'}</p>}
          </Step>

          {/* 5. forwarded -> the body answers with its unit -> on the way -> arrived (you confirm) -> on scene -> done */}
          <Step n={5} state={s5} label="מעקב">
            {!tasks.length && <p className="small muted">אחרי ההעברה: הגורם מאשר, שולח יחידה, והיא מופיעה על המפה.</p>}
            {tasks.map((t) => <TaskLine key={t.id} t={t} state={state} toast={toast} clockOffset={clockOffset} />)}
          </Step>
        </ol>
      </div>

      {/* the decision, always in reach */}
      {chosen && (
        <footer className="card__act">
          <span className="card__act-what">
            {chosen.rec ? 'מומלץ: ' : chosen.free ? 'המלצת ה-AI: ' : chosen.key === aiOther ? 'בחירת ה-AI: ' : ''}{chosen.kind === 'suggestion' ? chosen.s.title : chosen.title}
          </span>
          <button type="button" className="btn btn--go btn--big" disabled={busy} onClick={() => approve(chosen)}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {chosenTo ? `העברה ל${chosenTo.name}` : 'אישור המשימה'}
          </button>
        </footer>
      )}
    </section>
  )
}

// each stage of the way has its own identity, so a report, an ML score, an AI recommendation,
// a commander's decision and a field update are never mistaken for one another (display only)
const STAGE = {
  1: { kind: 'report', icon: 'doc', tag: 'דיווח נכנס' },
  2: { kind: 'ml', icon: 'chart', tag: 'הערכת ML' },
  3: { kind: 'ai', icon: 'spark', tag: 'המלצה, לא עובדה מאומתת' },
  4: { kind: 'decision', icon: 'check', tag: 'החלטת מפקד' },
  5: { kind: 'field', icon: 'radio', tag: 'עדכוני שטח' },
}

function Step({ n, state, label, aside, big, children }) {
  const stage = STAGE[n] || {}
  return (
    <li className={`step step--${state}${big ? ' step--big' : ''}${stage.kind ? ` step--k-${stage.kind}` : ''}`}>
      <span className="step__node" aria-hidden="true">{state === 'done' ? <Icon name="check" size={13} /> : state === 'todo' ? n : null}</span>
      <div className="step__head">
        {stage.icon && <span className="step__icon" aria-hidden="true"><Icon name={stage.icon} size={14} /></span>}
        <span className="step__label">{label}</span>
        {stage.tag && <span className="step__kind">{stage.tag}</span>}
        {aside && <span className="step__aside">{aside}</span>}
      </div>
      <div className="step__body">{children}</div>
    </li>
  )
}

// one thing the commander can decide: a prepared task, or the AI's own words; and the body the report goes to
function Choice({ c, i, on, onPick, to, aiOwn }) {
  const s = c.kind === 'suggestion' ? c.s : null
  return (
    <div className={`choice${on ? ' is-on' : ''}`}>
      <button type="button" className="choice__pick" role="radio" aria-checked={on} onClick={onPick}>
        <span className="choice__radio" aria-hidden="true" />
        <span className="choice__main">
          <span className="choice__tags">
            <span className="choice__letter">חלופה {'אבגדהו'[i] || i + 1}׳</span>
            {c.rec && <span className="choice__rec" title={s?.life_why || 'לפי חיי אדם קודם'}>מומלץ</span>}
            {c.free && <span className="choice__ai">המלצת ה-AI</span>}
            {aiOwn && <span className="choice__aiown" title="המשימה שה-AI המקומי היה מתחיל בה, כשבחר בעצמו">ה-AI היה מתחיל כאן</span>}
            {s && <span className={`prio prio--${s.priority}`}>{PRIORITY[s.priority]}</span>}
          </span>
          <b className="choice__title">{s ? s.title : c.title}</b>
          <span className="choice__who">{to ? <>אל: <b>{to.name}</b></> : 'משימה פנימית'}</span>
          {s?.impact && <span className="choice__who">מונע כ-{s.impact.harm_avoided_pct}% מהפגיעה הצפויה · {num(s.impact.residents_protected)} תושבים</span>}
        </span>
      </button>
    </div>
  )
}

// What to do first, and who chose it. Usually the system chose it, by the life-first rule (life_rank), before any AI:
// that line shows at once, from the state. The local AI then explains it, and says which task IT would have started
// with when it chose blind (advice.ai_choice); a different pick is shown, and the commander may take it, never applied
// by itself. With no prepared task the AI recommends from the procedures. The text says whose words it is.
function Recommendation({ advice, loading, error, writing, onPick, first, aiOther, onChooseAi }) {
  const elapsed = useElapsed(loading && !advice)
  const [open, setOpen] = useState(false)
  const by = advice ? advice.chosen_by : first ? 'life_first' : null
  const lifeWhy = advice?.life_why ?? first?.life_why ?? null
  const chooser = by === 'life_first'
    ? <p className="rec__rule"><span className="rec__by">נבחר לפי: חיי אדם קודם</span>{lifeWhy ? <span> · {lifeWhy}</span> : null}</p>
    : by === 'model'
      ? <p className="rec__rule"><span className="rec__by rec__by--ai">נבחר על ידי ה-AI</span><span> · אין לאירוע הזה משימה מוכנה</span></p>
      : null
  if (!advice) {
    if (first) {
      return (
        <div className="rec">
          {chooser}
          <p className="rec__do">{first.title}</p>
          {error
            ? <p className="small">ה-AI לא ענה ({error}): הנימוק הוא של הכלל.</p>
            : <p className="rec__pending" role="status"><Spinner /> {writing ? 'ה-AI המקומי כותב הסבר' : 'ה-AI קורא את הנהלים'} · {elapsed} ש׳</p>}
        </div>
      )
    }
    if (error) return <p className="small">ה-AI לא ענה ({error}). אפשר לבחור מהמשימות המוכנות.</p>
    return (
      <div className="thinking" role="status">
        <div className="thinking__head"><Spinner /> {writing ? 'ה-AI המקומי כותב המלצה' : 'ה-AI קורא את הנהלים'} · {elapsed} ש׳</div>
        <div className="skel skel--big" />
        <div className="skel" style={{ width: '70%' }} />
      </div>
    )
  }
  const rec = advice.options?.[0]
  const own = advice.ai_choice || null
  const written = advice.source === 'ai'
  const book = (advice.procedures || []).find((b) => b.doc_id === rec?.procedure)
  const unitWord = (t) => RESOURCE_TYPE[t] || advice.resource_words?.[t] || t
  const source = written
    ? `ההסבר: מודל מקומי ${advice.model || ''}, נבדק מול המצב${advice.seconds != null ? ` · ${advice.seconds} ש׳` : ''}`
    : advice.error
      ? (/check/i.test(advice.error) ? 'ההסבר של ה-AI לא עבר את הבדיקה: מוצגים הנימוק של הכלל והנוהל' : 'ה-AI לא ענה: מוצגים הנימוק של הכלל והנוהל')
      : 'בלי מודל שפה: הנימוק של הכלל והצעדים מהנוהל'
  return (
    <div className="rec">
      {(advice.conflicts || []).map((c, i) => (
        <div key={i} className="callout" role="alert">
          <b>אין יחידת {unitWord(c.kind_of_unit)} פנויה לאירוע הזה.</b>{' '}
          {c.same_kind_suggested_for?.length
            ? c.same_kind_suggested_for.map((h, j) => (
              <span key={j}>{h.unit} מוצעת ל"{h.task}" ({h.for_reports.map((id, k) => <span key={id}>{k ? ', ' : ''}<button type="button" className="card__back" onClick={() => onPick(id)}>{id}</button></span>)}). </span>
            ))
            : 'אין בעיר יחידה מהסוג הזה. '}
          ההחלטה בין האתרים היא שלך.
        </div>
      ))}
      {chooser}
      {rec && <p className="rec__do">{rec.title}</p>}
      {written && rec?.why && rec.why !== lifeWhy && <p className="rec__why"><span className="rec__whoby">ה-AI:</span> {rec.why}</p>}
      {!written && rec?.why && rec.why !== lifeWhy && <p className="rec__why">{rec.why}</p>}
      {rec?.steps?.length > 0 && <ol className="rec__steps">{rec.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      {advice.caution && <p className="caution">זהירות: {advice.caution}</p>}
      {own && (own.agrees
        ? <p className="rec__ai rec__ai--agree">ה-AI המקומי, כשבחר בעצמו בלי לראות את הכלל, בחר באותה משימה.</p>
        : (
          <div className="rec__ai rec__ai--differs">
            <span>ה-AI היה מתחיל ב: <b>{own.title}</b>{own.reason ? <> · {own.reason}</> : null}</span>
            {aiOther && <button type="button" className="btn btn--sm btn--quiet" onClick={onChooseAi} title="מסמן את המשימה הזאת בבחירה למטה; שום דבר לא נשלח עד שתעביר">לבחור בזה</button>}
          </div>
        ))}
      <div className="rec__foot">
        {rec?.procedure && <button type="button" className="rec__proc" aria-expanded={open} onClick={() => setOpen(!open)}>נוהל {rec.procedure}</button>}
        <span title={advice.error || undefined}>{source}</span>
      </div>
      {open && book && (
        <div className="proc">
          <b>{book.title}</b>
          <ol>{book.steps.slice(0, 8).map((s, i) => <li key={i}>{s}</li>)}</ol>
          <span className="tiny">טיוטת נוהל מתוך מאגר הנהלים, לא נוהל מאושר.</span>
        </div>
      )}
    </div>
  )
}

const TRACK = [['dispatched', 'קיבלה'], ['en_route', 'בדרך'], ['arrived', 'הגיעה'], ['on_scene', 'בביצוע'], ['done', 'הושלמה']]

function TaskLine({ t, state, toast, clockOffset }) {
  const res = state.resources.find((r) => r.id === t.resource_id)
  const f = t.field
  const upd = async (body) => { try { await patch(`/tasks/${t.id}`, body) } catch (e) { toast(e.message, 'warn') } }
  const arrival = async (confirmed) => { try { await post(`/tasks/${t.id}/arrival`, { confirmed }) } catch (e) { toast(e.message, 'warn') } }
  const at = t.status === 'done' ? 4 : f ? PHASE_ORDER.indexOf(f.phase) : -1
  const left = f?.phase === 'en_route' ? f.eta_left_minutes : null       // from its last reported position
  const age = positionAge(res, clockOffset)
  const radio = (f?.updates || []).filter((u) => u.text && u.report_id).slice(-3)
  const fw = t.forward
  const status = t.status === 'done' || t.status === 'cancelled' ? TASK_STATUS[t.status]
    : fw && !fw.ack ? 'ממתין לאישור קבלה' : fw && !t.resource_id ? 'בתור אצל הגורם' : TASK_STATUS[t.status] || t.status
  return (
    <div className="task">
      <div className="task__head">
        <b>{fw ? `${fw.agency}${res ? ` · ${shortUnit(res.name)}` : ''}` : res ? shortUnit(res.name) : 'אין יחידה'} · {t.title}</b>
        <span className={`task__status${t.status === 'done' ? ' task__status--done' : ''}`}>{status}</span>
      </div>
      {fw && <div className="task__who">הועבר ל{fw.agency}{fw.sent_at ? ` ב-${clock(fw.sent_at)}` : ''}</div>}
      {fw?.ack?.text && <p className="radioline"><span>"{fw.ack.text}"</span><small>אישור קבלה{fw.ack.time ? ` · ${clock(fw.ack.time)}` : ''}</small></p>}
      {f && (
        <ol className="track" aria-label="איפה היחידה">
          {TRACK.map(([key, label], i) => (
            <li key={key} className={i < at ? 'is-done' : i === at ? `is-now is-${key}` : ''}>
              {key === 'en_route' && i === at && left != null ? `בדרך · ~${left} דק׳` : label}
            </li>
          ))}
        </ol>
      )}
      {f?.from && <div className="task__who">מ{f.from.name} אל {f.to?.name}{f.distance_km ? ` · ${f.distance_km} ק״מ ברחובות` : ''}</div>}
      {f && (f.phase === 'dispatched' || f.phase === 'en_route') && (
        <div className="task__who">
          {res?.position
            ? <>מיקום אחרון שדווח: {clock(res.position.time)}{age != null ? ` (לפני ${Math.round(age)} ש׳)` : ''}{f.remaining_km != null ? ` · נותרו ~${f.remaining_km} ק״מ` : ''}</>
            : 'עוד לא התקבל ממנה מיקום'}
        </div>
      )}
      {radio.map((u, i) => (
        <p key={i} className="radioline"><span>"{u.text}"</span><small>{howClassified(u)}</small></p>
      ))}
      {isOpenTask(t) && (
        <div className="task__actions">
          {f?.phase === 'arrived' && <>
            <button type="button" className="btn btn--sm btn--go" onClick={() => arrival(true)}><Icon name="check" size={15} /> הם במקום</button>
            <button type="button" className="btn btn--sm" onClick={() => arrival(false)}>עוד לא</button>
          </>}
          {!t.resource_id && !fw && (
            <select value="" aria-label="שיבוץ יחידה" onChange={(e) => e.target.value && upd({ resource_id: e.target.value })}>
              <option value="">שיבוץ יחידה…</option>
              {state.resources.filter(isFree).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
          {(f?.phase === 'on_scene' || (!f && (!fw || fw.ack))) && <button type="button" className="btn btn--sm" onClick={() => upd({ status: 'done' })}>בוצע</button>}
        </div>
      )}
    </div>
  )
}

function EmptyCard({ state, onStart }) {
  const quake = state.scenario_id === 'scenario-quake'
  const missiles = state.scenario_id === 'scenario-missiles'
  return (
    <section className="card glass" aria-label="ממתין לדיווחים">
      <div className="card__empty">
        <h2>שקט כרגע. ממתין לדיווחים.</h2>
        <p>כל דיווח שנכנס עובר כאן חמישה שלבים:</p>
        <ol>
          <li>נקודה על המפה, ברגע שהדיווח נכנס</li>
          <li>ה-ML מאחד דיווחים על אותו אירוע ונותן ציון סיכון</li>
          <li>ה-AI המקומי קורא את הנהלים ואומר מה לעשות</li>
          <li>אתה מעביר את הדיווח לגורם המטפל (משטרה, מד״א, כבאות...)</li>
          <li>הגורם שולח יחידה: היא על המפה, מדווחת בקשר, ואתה מאשר שהגיעה</li>
        </ol>
        {onStart ? (
          <>
            <button type="button" className="btn btn--go btn--big" onClick={onStart}><Icon name="play" filled /> {missiles ? 'פתיחת הסימולטור: מטח טילים על באר שבע' : quake ? 'הפעלת רעידת האדמה בבאר שבע' : 'הפעלת התרחיש'}</button>
            <p className="tiny">או פתחו את הסימולטור התלת-ממדי: הדיווחים שלו יופיעו כאן בזמן אמת.</p>
          </>
        ) : <p className="tiny">הדיווחים מהשטח יופיעו כאן ברגע שהם נכנסים.</p>}
      </div>
    </section>
  )
}
