import { useEffect, useState } from 'react'
import { patch, post } from '../api'
import { useAdvice, useElapsed } from '../hooks'
import {
  COMPONENT, FLAG, LEVEL_HE, RESOURCE_TYPE, SOURCE, SCOPE, agencyForType, clock, distinctCount, etaText, incidentLevel, incidentTitle, isFree, isOpenTask, num, pct,
  positionAge, shortUnit, thousands,
} from '../util'
import Connections from './Connections'
import { tourAdvice } from '../tourScript'
import { Icon, Spinner } from './icons'

const PRIO = { critical: 0, high: 1, normal: 2 }
// "life first" (backend/playbook.json life_rank): people in danger now, then the services that keep people alive, then
// the rest; the state already lists suggested_tasks in this order, and the system's recommendation is the first one
const lifeOrder = (a, b) => (a.life_rank ?? 99) - (b.life_rank ?? 99) || (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3)

// One incident: what to do now first (why, by the rule and by the local AI; the choices and who gets it), then what
// was forwarded and where it stands, then why (the reports, the ML score, what is expected), folded.
// Nothing is sent anywhere until you press the button.
export default function DecisionCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, onStart, toast, clockOffset,
  newcomer, onCompare, onSwitch, onDismissNew, aiNote, onCloseAiNote, onAskAi, scripted = false }) {
  if (!inc) return <EmptyCard state={state} onStart={onStart} />
  return <IncidentCard key={inc.id} state={state} inc={inc} rank={rank} follow={follow} onFollow={onFollow} onStep={onStep}
    onPick={onPick} onUnit={onUnit} toast={toast} clockOffset={clockOffset}
    newcomer={newcomer} onCompare={onCompare} onSwitch={onSwitch} onDismissNew={onDismissNew} aiNote={aiNote} onCloseAiNote={onCloseAiNote} onAskAi={onAskAi}
    scripted={scripted} />
}

function IncidentCard({ state, inc, rank, follow, onFollow, onStep, onPick, onUnit, toast, clockOffset, newcomer, onCompare, onSwitch, onDismissNew,
  aiNote, onCloseAiNote, onAskAi, scripted }) {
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
  const real = useAdvice(inc.id, adviceKey)
  // the judges' tour: the recommendation is scripted from the state (tourScript.js), so the card never waits for the model
  const { advice, loading, error } = scripted && suggestions[0] ? { advice: tourAdvice(state, inc, suggestions[0], real.advice), loading: false, error: null } : real
  const rec = advice?.options?.[0]

  // The command center's action is forwarding the report: the bodies decide what their forces do. So the decision is
  // who gets it. Recommended (preselected): the body of the life-first prepared task, or, with no prepared task, the
  // body the AI's own action names. Suggested: the bodies of the other prepared tasks, and the other bodies that can do
  // the recommended job. Any other body can be added; one forward is sent per body, with the same message.
  const linked = (rec?.suggestion_id && suggestions.find((s) => s.id === rec.suggestion_id)) || null
  const recommended = linked || suggestions[0] || null
  // the AI's blind pick (null when there was no real choice). It thinks, so it comes after the explanation: from the
  // live state (assistant.ai_choices, for this incident's current facts only) as soon as the server has it
  const aiOwn = advice?.ai_choice || state.assistant?.ai_choices?.[inc.id] || null
  const agencies = state.agencies || []
  const aiFree = !suggestions.length && rec && advice?.source === 'ai' && !loading ? rec : null
  const offers = []
  const offer = (agency, s, tag) => { if (agency && !offers.some((o) => o.agency.id === agency.id)) offers.push({ agency, s, tag }) }
  if (recommended) offer(recommended.agency, recommended, 'rec')
  if (aiFree) offer(agencies.find((x) => aiFree.title?.includes(x.name)) || agencyForType(state, aiFree.resource_type), null, 'ai')
  suggestions.filter((x) => x !== recommended).forEach((x) => offer(x.agency, x, 'task'))
  ;(recommended?.alternatives || []).forEach((x) => offer(x, null, 'alt'))
  const aiOwnBody = aiOwn && !aiOwn.agrees ? suggestions.find((x) => x.id === aiOwn.suggestion_id)?.agency?.id || null : null
  const sentTo = [...new Set(tasks.filter((t) => t.forward).map((t) => t.forward.agency))]
  const [bodies, setBodies] = useState(null)        // the bodies the commander picked; null = the recommended one
  const picked = bodies ?? offers.filter((o) => o.tag === 'rec' || o.tag === 'ai').map((o) => o.agency.id)
  const toggle = (id) => setBodies(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
  const [more, setMore] = useState(false)           // every body, not only the suggested ones
  const nameOf = (id) => agencies.find((x) => x.id === id)?.name || id

  // the unit on the map is the one the body that got the report sent, once it answered
  const fieldUnit = tasks.find((t) => isOpenTask(t) && t.resource_id)?.resource_id || null
  useEffect(() => { onUnit(fieldUnit) }, [fieldUnit]) // eslint-disable-line react-hooks/exhaustive-deps

  // the message that goes with the report: the AI's draft (checked against the state), else a plain one from the
  // facts; the commander can rewrite it before sending
  const [note, setNote] = useState(null)
  const area = lead?.location?.area
  const title = incidentTitle(state, inc)
  const draftText = advice?.message || `${title}${area && !title.includes(area) ? ` · ${area}` : ''} · ${clock(lead?.timestamp)}`
  const [busy, setBusy] = useState(false)
  const forward = async () => {
    if (!picked.length) return
    setBusy(true)
    const text = (note ?? draftText).trim() || null
    const used = new Set()
    const names = []
    try {
      for (const id of picked) {
        // a prepared task for this body goes as itself, the recommended task goes to another body that can do it,
        // and any other body gets the report with the same request
        const mine = suggestions.find((x) => x.agency?.id === id && !used.has(x.id))
        const viaAlt = !mine && recommended && !used.has(recommended.id) && (recommended.alternatives || []).some((x) => x.id === id) ? recommended : null
        const s = mine || viaAlt
        if (s) { used.add(s.id); await post('/tasks', { suggestion_id: s.id, forward: true, agency_id: id, note: text }) }
        else {
          await post('/tasks', { title: aiFree?.title || recommended?.title || title, priority: lvl === 'critical' ? 'critical' : 'high',
            event_ids: inc.event_ids, forward: true, agency_id: id, note: text })
        }
        names.push(nameOf(id))
      }
      toast(`הדיווח הועבר ל${names.join(', ')}`, 'ok')
      setBodies(null); setNote(null); setMore(false)
    } catch (e) { toast(names.length ? `הועבר ל${names.join(', ')}; השאר לא: ${e.message}` : e.message, 'warn') }
    setBusy(false)
  }

  const flags = [...new Set(evs.flatMap((e) => e.confidence?.flags || []))]
  const distinct = distinctCount(evs)
  const sources = [...new Set(evs.map((e) => SOURCE[e.source] || e.source))]
  const parts = Object.entries(lead?.risk?.components || {}).sort((a, b) => b[1] - a[1])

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
        <h2 className="card__title" title={title !== inc.label ? `בדיווח: ${inc.label}` : undefined}>{title}</h2>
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
        {/* 1. who gets the report: why (the rule, the AI), the bodies, the message */}
        <section className="cs">
          <h3 className="cs__h cs__h--row">להעביר את הדיווח ל
            {onAskAi && (
              <button type="button" className="linkish cs__ask" onClick={() => onAskAi(`מה חשוב לדעת עכשיו על "${title}" (${inc.lead_event_id}), ולמי עוד כדאי להעביר?`)}
                title="פותח את עוזר ה-AI ושואל אותו על האירוע הזה">
                <Icon name="spark" size={12} /> שאלו את ה-AI
              </button>
            )}
          </h3>
          {aiNote && (
            <p className="ainote"><span className="rec__k rec__k--ai">AI אמר</span><span>{aiNote}</span>
              <button type="button" className="iconbtn iconbtn--sm" onClick={onCloseAiNote} aria-label="הסתרה"><Icon name="close" size={13} /></button>
            </p>
          )}
          <Recommendation advice={advice && aiOwn && !advice.ai_choice ? { ...advice, ai_choice: aiOwn } : advice} loading={loading} error={error}
            writing={state.assistant?.writing === `advice:${inc.id}`} onPick={onPick}
            first={recommended} aiOther={aiOwnBody ? nameOf(aiOwnBody) : null}
            onChooseAi={() => aiOwnBody && !picked.includes(aiOwnBody) && setBodies([...picked, aiOwnBody])} />
          <div className="bodies" role="group" aria-label="לאילו גורמים להעביר (אפשר כמה)">
            {offers.map((o) => {
              const on = picked.includes(o.agency.id)
              return (
                <button type="button" key={o.agency.id} className={`body${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => toggle(o.agency.id)}
                  title={o.s ? o.s.title : o.tag === 'alt' && recommended ? `${recommended.title} (במקום ${recommended.agency?.name})` : undefined}>
                  {on && <Icon name="check" size={12} />}{o.agency.name}
                  <i className={`body__tag body__tag--${o.tag}`}>{o.agency.id === aiOwnBody ? 'בחירת ה-AI' : { rec: 'מומלץ', ai: 'הצעת ה-AI', task: 'מוצע', alt: 'חלופה' }[o.tag]}</i>
                </button>
              )
            })}
            {(more || !offers.length) && agencies.filter((x) => !offers.some((o) => o.agency.id === x.id)).map((x) => {
              const on = picked.includes(x.id)
              return (
                <button type="button" key={x.id} className={`body${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => toggle(x.id)}>
                  {on && <Icon name="check" size={12} />}{x.name}
                </button>
              )
            })}
            {!more && offers.length > 0 && <button type="button" className="body body--more" onClick={() => setMore(true)}>+ גורם אחר</button>}
          </div>
          {sentTo.length > 0 && (
            <p className="sent" title={sentTo.join(', ')}>
              כבר הועבר ל{sentTo.length > 3 ? `-${sentTo.length} גורמים: ${sentTo.slice(0, 3).join(', ')}…` : `: ${sentTo.join(', ')}`}
            </p>
          )}
          {picked.length > 0 && (
            <label className="msg">
              <span className="msg__k">הודעה{advice?.message && note === null ? <i className="sendform__ai">ניסוח ה-AI</i> : null}</span>
              <textarea rows={2} maxLength={400} value={note ?? draftText} onChange={(e) => setNote(e.target.value)}
                title={advice?.message ? 'ניסוח ה-AI המקומי, נבדק מול המצב. אפשר לערוך' : 'אפשר לערוך'} />
            </label>
          )}
        </section>

        {/* 2. what was forwarded, and where it stands */}
        {tasks.length > 0 && (
          <section className="cs">
            <h3 className="cs__h">מה הועבר</h3>
            {tasks.map((t) => <TaskLine key={t.id} t={t} state={state} toast={toast} clockOffset={clockOffset} />)}
          </section>
        )}

        {/* 3. why: the reports, the ML score, what is expected; folded */}
        <details className="cs cs--why">
          <summary>
            <span className="cs__h">למה</span>
            <span className="cs__sum">{evs.length > 1 ? `${evs.length} דיווחים` : 'דיווח אחד'} · ציון ML {Math.round(inc.score)}{forecast.length ? ` · ${forecast.length} צפויים להיפגע` : ''}</span>
          </summary>
          <p className="quote clamp2">{lead?.description || lead?.title}</p>
          <p className="tiny">{sources.join(', ')}{flags.length ? ` · ${flags.map((f) => FLAG[f]?.he || f).join(' · ')}` : ''}</p>
          {evs.some((e) => e.raw?.manual) && (
            <span className="manualline">דיווח ידני של המפעיל{evs.every((e) => e.raw?.manual) ? '' : ` (${evs.filter((e) => e.raw?.manual).length} מתוך ${evs.length})`} · לא מאומת</span>
          )}
          {distinct < evs.length && <p className="tiny">{evs.length} דיווחים, {distinct} שונים: השאר הם אותו דבר שדווח שוב</p>}
          {/* what the ML connected to this incident, with the link model's own arithmetic for every pair */}
          <Connections state={state} inc={inc} byId={byId} evs={evs} />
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
          {forecast.slice(0, 2).map((f) => (
            <p key={f.service_id} className="impact"
              title={`${f.chain?.length > 1 ? `שרשרת: ${f.chain.map((id) => serviceName[id] || id).join(' ← ')}. ` : ''}ודאות ${pct(f.confidence)}: הוודאות של הדיווח שמתחיל את השרשרת, וקצת פחות בכל שלב`}>
              צפוי: <b>{f.service_name}</b> · {etaText(f)} · ודאות {pct(f.confidence)}
            </p>
          ))}
          <div className="score__parts">
            {parts.map(([k, v]) => (
              <div className="part" key={k}><span>{COMPONENT[k] || k}</span><span className="part__bar"><i style={{ width: `${Math.max(2, Math.min(100, v))}%` }} /></span><b>{Math.round(v)}</b></div>
            ))}
          </div>
          {lead?.risk?.real_data && (
            <p className="source911">{pct(lead.risk.real_data.p_emergency)} מקריאות "{lead.risk.real_data.call_type_he}" טופלו כחירום, {pct(lead.risk.real_data.p_large)} הצריכו 5 יחידות ומעלה (מודל הסכנה, {num(state.models?.danger?.train_calls || 0)} קריאות 911 אמיתיות).</p>
          )}
          {lead && !lead.risk?.real_data && <p className="source911">לסוג הדיווח הזה אין קריאות 911 דומות: סכנת החיים היא הערך שהצוות קבע לקטגוריה, כפול החומרה שדווחה.</p>}
        </details>
      </div>

      {/* the decision, always in reach */}
      <footer className="card__act">
        <button type="button" className="btn btn--go btn--big" disabled={busy || !picked.length} onClick={forward}>
          {busy ? <Spinner /> : <Icon name="check" />}
          {!picked.length ? 'בחרו גורם' : picked.length === 1 ? `העברה ל${nameOf(picked[0])}` : `העברה ל-${picked.length} גורמים`}
        </button>
      </footer>
    </section>
  )
}

// Why this first, in two short lines: the life-first rule's reason (from the state, at once), and the local AI's own
// checked sentence; then where the AI, choosing blind, would have started (never applied). The procedure's steps and
// the caution are folded under one line. The text always says whose words it is.
function Recommendation({ advice, loading, error, writing, onPick, first, aiOther, onChooseAi }) {
  const elapsed = useElapsed(loading && !advice)
  const lifeWhy = advice?.life_why ?? first?.life_why ?? null
  const byRule = (advice ? advice.chosen_by : first ? 'life_first' : null) === 'life_first'
  if (!advice) {
    return (
      <div className="rec">
        {byRule && lifeWhy && <p className="rec__line"><span className="rec__k">חיי אדם קודם</span>{lifeWhy}</p>}
        {error
          ? <p className="rec__note">ה-AI לא ענה ({error}): הנימוק הוא של הכלל.</p>
          : <p className="rec__note" role="status"><Spinner /> {writing ? 'ה-AI המקומי כותב הסבר' : 'ה-AI קורא את הנהלים'} · {elapsed} ש׳</p>}
      </div>
    )
  }
  const rec = advice.options?.[0]
  const own = advice.ai_choice || null
  const written = advice.source === 'ai'
  const unitWord = (t) => RESOURCE_TYPE[t] || advice.resource_words?.[t] || t
  const source = written
    ? `${advice.model || 'מודל מקומי'} · נבדק מול המצב${advice.seconds != null ? ` · ${advice.seconds} ש׳` : ''}`
    : advice.error
      ? (/check/i.test(advice.error) ? 'ההסבר של ה-AI לא עבר את הבדיקה: מוצג הנימוק של הכלל' : 'ה-AI לא ענה: מוצג הנימוק של הכלל')
      : 'בלי מודל שפה: הנימוק של הכלל'
  return (
    <div className="rec">
      {byRule && lifeWhy && <p className="rec__line"><span className="rec__k">חיי אדם קודם</span>{lifeWhy}</p>}
      {advice.chosen_by === 'model' && <p className="rec__line"><span className="rec__k">ה-AI בחר</span>אין לאירוע הזה משימה מוכנה</p>}
      {written && rec?.why && rec.why !== lifeWhy && <p className="rec__line"><span className="rec__k rec__k--ai">AI</span>{rec.why}</p>}
      {own && !own.agrees && (
        <p className="rec__line rec__line--differs">
          <span className="rec__k rec__k--ai">AI</span>
          <span>בבחירה עיוורת היה מתחיל ב: <b>{own.title}</b>{own.reason ? ` · ${own.reason}` : ''}</span>
          {aiOther && <button type="button" className="linkish" onClick={onChooseAi} title="מוסיף את הגורם לבחירה; שום דבר לא נשלח עד שתעביר">להוסיף את {aiOther}</button>}
        </p>
      )}
      {(rec?.steps?.length > 0 || advice.caution) && (
        <details className="rec__more">
          <summary>צעדים מהנוהל{rec?.procedure ? ` ${rec.procedure}` : ''}</summary>
          {rec?.steps?.length > 0 && <ol className="rec__steps">{rec.steps.map((x, i) => <li key={i}>{x}</li>)}</ol>}
          {advice.caution && <p className="caution">זהירות: {advice.caution}</p>}
          <span className="tiny">טיוטת נוהל מתוך מאגר הנהלים, לא נוהל מאושר.</span>
        </details>
      )}
      <p className="rec__src" title={advice.error || undefined}>
        {source}{own?.agrees ? ' · בבחירה עיוורת ה-AI בחר באותה משימה' : ''}
      </p>
    </div>
  )
}

// One forwarded (or internal) task in one compact row: who has it, what it is, five steps, and the latest word.
// The body's own message and the unit's radio are in the tooltip of that line, not on screen.
function TaskLine({ t, state, toast, clockOffset }) {
  const res = state.resources.find((r) => r.id === t.resource_id)
  const f = t.field
  const fw = t.forward
  const upd = async (body) => { try { await patch(`/tasks/${t.id}`, body) } catch (e) { toast(e.message, 'warn') } }
  const arrival = async (confirmed) => { try { await post(`/tasks/${t.id}/arrival`, { confirmed }) } catch (e) { toast(e.message, 'warn') } }
  const labels = fw ? ['נשלח', 'אישר', 'בדרך', 'במקום', 'בוצע'] : ['נוצרה', 'שובצה', 'בדרך', 'במקום', 'בוצע']
  const at = t.status === 'done' ? 4 : f?.phase === 'on_scene' || f?.phase === 'arrived' ? 3
    : f?.phase === 'en_route' || f?.phase === 'dispatched' ? 2 : (fw?.ack || t.resource_id) ? 1 : 0
  const left = f?.phase === 'en_route' ? f.eta_left_minutes : null       // from its last reported position
  const age = positionAge(res, clockOffset)
  const lastRadio = [...(f?.updates || [])].reverse().find((u) => u.text)
  const unit = res ? shortUnit(res.name) : null
  const note = t.status === 'done' ? 'הושלמה'
    : f?.phase === 'arrived' ? `${unit || 'היחידה'} דיווחה שהגיעה: לאשר`
      : f?.phase === 'on_scene' ? `${unit || 'היחידה'} במקום, בביצוע`
        : f?.phase === 'en_route' ? `${unit || 'היחידה'} בדרך${left != null ? ` · ~${left} דק׳` : ''}${f.remaining_km != null ? ` · ${f.remaining_km} ק״מ` : ''}${age != null && age > 20 ? ` · מיקום מלפני ${Math.round(age)} ש׳` : ''}`
          : f?.phase === 'dispatched' ? `${unit || 'היחידה'} יוצאת`
            : fw && !fw.ack ? `נשלח ${clock(fw.sent_at)} · ממתין לאישור קבלה`
              : fw && !t.resource_id ? `אישר ${clock(fw.ack.time)} · בתור, אין יחידה פנויה`
                : fw ? `אישר ${clock(fw.ack.time)}${unit ? ` · ${unit}` : ''}` : unit ? `שובצה: ${unit}` : 'אין יחידה'
  const said = [fw?.ack?.text && `"${fw.ack.text}"`, lastRadio?.text && `קשר: "${lastRadio.text}"`].filter(Boolean).join('\n')
  return (
    <div className="tl">
      <div className="tl__head">
        <b className="tl__who">{fw ? fw.agency : 'משימה פנימית'}</b>
        <span className="tl__title">{t.title}</span>
        {t.auto && <span className="autotag" title="יצא בלי לחכות לאישור: השליחה האוטומטית הייתה פעילה">אוטומטי</span>}
      </div>
      <ol className="tl__steps" aria-label="איפה המשימה">
        {labels.map((label, i) => (
          <li key={label} className={i < at ? 'is-done' : i === at ? `is-now${f?.phase === 'arrived' && i === 3 ? ' is-ask' : ''}` : ''}>{label}</li>
        ))}
      </ol>
      <div className="tl__foot">
        <span className="tl__note" title={said || undefined}>{note}{said ? ' ·' : ''}{said ? <span className="tl__said"> הודעה</span> : null}</span>
        {isOpenTask(t) && (
          <span className="tl__actions">
            {f?.phase === 'arrived' && <>
              <button type="button" className="btn btn--sm" onClick={() => arrival(true)}><Icon name="check" size={13} /> במקום</button>
              <button type="button" className="btn btn--sm" onClick={() => arrival(false)}>עוד לא</button>
            </>}
            {!t.resource_id && !fw && (
              <select value="" aria-label="שיבוץ יחידה" onChange={(e) => e.target.value && upd({ resource_id: e.target.value })}>
                <option value="">שיבוץ יחידה…</option>
                {state.resources.filter(isFree).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            )}
            {(f?.phase === 'on_scene' || (!f && (!fw || fw.ack))) && <button type="button" className="btn btn--sm btn--quiet" onClick={() => upd({ status: 'done' })}>סימון כבוצע</button>}
          </span>
        )}
      </div>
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
