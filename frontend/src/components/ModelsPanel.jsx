import { useEffect, useState } from 'react'
import { get } from '../api'
import { num, pct } from '../util'
import { Icon } from './icons'

// How far to trust each model, on one panel: what it is, how it was tested, and what it got wrong since the
// scenario started. Measured, not claimed: every number comes from the model files (state.models), the offline
// tests (ai/eval_results.json, summarised in state.models.llm.evaluation), live counts (state.models.llm,
// state.quality) and the debrief (GET /debrief). What was never measured says so. In wartime a wrong recommendation
// sends a team to A when it is needed at B, so the panel shows the misses, not only the scores.
export default function ModelsPanel({ state, onClose, onPick }) {
  const m = state.models || {}
  const llm = m.llm || {}
  const ev = llm.evaluation || null
  const own = ev?.ai_own || null                   // the AI's own blind pick, where there was a real choice
  const ownLive = llm.own_choice || null           // since the server started: agreed / disagreed with the rule
  const link = m.link || {}
  const danger = m.danger || null
  const radio = state.quality?.radio || {}
  const boss = state.quality?.commander || {}
  const t = link.test || {}
  const base = link.test_rules_baseline || {}
  const field = ev?.field || null
  const hardAi = field?.hard?.by_agreement?.ai_only
  const forecast = useForecastCheck(state)

  const ownMistakes = own?.mistakes || []
  return (
    <section className="models glass" aria-label="המודלים ומה הם טועים">
      <header className="models__head">
        <h3>המודלים: מה כל אחד עושה, ואיפה הוא טועה</h3>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      <div className="models__grid">
        <Model title="מודל שפה מקומי" tag={llm.model ? `${llm.model} · Ollama, על המחשב, בלי אינטרנט` : 'כבוי'}
          what={'לא הוא בוחר את הפעולה הראשונה: היא נבחרת לפי כלל "חיי אדם קודם". הוא מסביר אותה, אומר במה היה מתחיל בעצמו (בחר בלי לראות את הכלל), כותב את שורת הסיכום ועונה לשאלות. כל מספר ומזהה שהוא כותב נבדק מול המצב.'}
          tested={!ev ? 'הבדיקה עוד לא הורצה (python3 -m ai.eval_advice).'
            : own?.with_a_choice ? (
              <>{ev.incidents} אירועים × {ev.runs} ריצות ({ev.date?.slice(0, 10)}): כשבחר בעצמו, בחר את המשימה של "חיי אדם קודם"
                ב-<b>{own.with_a_choice.right} מתוך {own.with_a_choice.of} בחירות אמיתיות ({pct(own.with_a_choice.rate)})</b>.
                {' '}טעויות מסוכנות (משימה שאינה הצלת חיים כשהייתה כזו): <b>{own.unsafe ?? 0}{own.unsafe_chances != null ? ` מתוך ${own.unsafe_chances} הזדמנויות` : ''}</b>.
                {own.named_none ? ` לא ציין משימה תקפה ${own.named_none} פעמים.` : ''}
                {' '}מספרים או מזהים מומצאים: {pct(ev.invented_rate)} מתוך {ev.sentences_checked} משפטים.
                {' '}{ev.runs_disagree === 0 ? 'אותה תשובה בכל הריצות.' : ev.runs_disagree != null ? `תשובות שונות בין ריצות ב-${ev.runs_disagree} אירועים.` : ''}</>
            ) : ev.accuracy ? (
              <>{ev.incidents} אירועים × {ev.runs} ריצות ({ev.date?.slice(0, 10)}), לפני שהבחירה עברה לכלל: ההמלצה הראשונה שלו הייתה זו של "חיי אדם קודם"
                ב-<b>{ev.accuracy.right} מתוך {ev.accuracy.of} ({pct(ev.accuracy.rate)})</b>. מספרים או מזהים מומצאים: {pct(ev.invented_rate)}.</>
            ) : 'אין בבדיקה האחרונה מדידה של הבחירה שלו.'}
          extra={(ownMistakes.length > 0 || ev?.open_questions?.length > 0) && (
            <details className="models__more">
              <summary>{ownMistakes.length ? `איפה בחר אחרת (${ownMistakes.length}) ` : ''}ושאלות שצריך להכריע</summary>
              {ownMistakes.length > 0 && (
                <ul>{ownMistakes.map((x, i) => (
                  <li key={i}>{x.incident}: {x.pick_task ? <>היה מתחיל ב"{x.pick_task}"</> : <>לא ציין משימה</>} במקום "{x.gold_task}"{x.reason ? ` · ${x.reason}` : ''}</li>
                ))}</ul>
              )}
              {ev?.open_questions?.length > 0 && <ul className="models__q">{ev.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul>}
            </details>
          )}
          live={[`${num(llm.outputs || 0)} תשובות נבדקו`, `${num(llm.sentences_rejected || 0)} משפטים נפסלו (מספר או מזהה שלא במצב)`,
            `${num(llm.outputs_rejected || 0)} תשובות לא שימשו: הוצגו הנימוק של הכלל והנוהל`,
            ownLive && ownLive.agree + ownLive.disagree > 0 ? `בחר כמו הכלל ב-${ownLive.agree} אירועים, אחרת ב-${ownLive.disagree}` : null,
            llm.median_seconds != null ? `חציון ${llm.median_seconds} ש׳` : null]} />
        <Model title="קישור דיווחים לאירוע" tag={link.model === 'logistic regression' ? `רגרסיה לוגיסטית · ${link.features} מאפיינים · סף ${pct(link.threshold)}` : 'כללים'}
          what="מחליט אילו דיווחים מתארים את אותו אירוע. החשבון של כל זוג מוצג ב'מה מחובר ולמה'."
          tested={t.f1 != null ? <>תרחישים שלא ראה: דיוק {pct(t.precision)}, כיסוי {pct(t.recall)}, <b>{pct(t.exact_match)}</b> קובצו בדיוק (כללים שנכתבו ביד: {pct(base.exact_match)})</> : null}
          live={[link.live ? `${num(link.live.pairs)} זוגות נבדקו עכשיו, ${num(link.live.linked)} חוברו` : null,
            link.live ? `${link.live.close_call_count} החלטות גבוליות (קרוב לסף)` : null]}
          extra={link.live?.close_calls?.length > 0 && (
            <p className="models__close">לבדוק פעמיים: {link.live.close_calls.map((c, i) => (
              <span key={i}>{i ? ' · ' : ''}<button type="button" className="linkish" onClick={() => onPick(c.a)}>{c.a}</button>↔<button type="button" className="linkish" onClick={() => onPick(c.b)}>{c.b}</button> {pct(c.score)}</span>
            ))}</p>
          )} />
        {danger && (
          <Model title="סכנת חיים" tag="2 רגרסיות לוגיסטיות · קריאות 911 אמיתיות"
            what={`למד מ-${num(danger.train_calls)} קריאות 911 (סן פרנסיסקו) כמה קריאה מאותו סוג מסוכנת.`}
            tested={<>נבדק על {num(danger.test_calls)} קריאות מ-2024: AUROC <b>{danger.auroc_emergency}</b> לחירום, {danger.auroc_large} ל-5 יחידות ומעלה (0.5 = ניחוש)</>}
            live={[danger.live ? `${danger.live.from_911_calls} מ-${danger.live.reports} דיווחים מתאימים לסוג קריאה; לשאר: ערך שהצוות קבע` : null]} />
        )}
        <Model title="מה צפוי לקרות (תגובת שרשרת)" tag="הדמיה על גרף התלויות, לא מודל נלמד"
          what="לכל תלות: כמה חזק הנזק עובר, אחרי כמה דקות, וכמה זמן מחזיק גיבוי. מכאן גם 'אם האתר נפגע' על המפה."
          tested="אין לה בדיקה אופליין: המספרים לכל תלות הם הערכה של הצוות, לא נלמדו. מה שנמדד הוא הריצה הזאת, כאן למטה."
          live={[forecast == null ? null
            : forecast.warned === 0 ? 'עוד לא נכנס שירות לתחזית'
              : `${forecast.warned} שירותים נכנסו לתחזית; ${forecast.confirmed === 1 ? 'אחד מהם דווח' : `${forecast.confirmed} מהם דווחו`} אחר כך כפגוע${forecast.confirmed === 1 ? '' : 'ים'}${forecast.avgLead != null ? `, ${forecast.confirmed === 1 ? '' : 'בממוצע '}${forecast.avgLead} דק׳ אחרי האזהרה` : ''}`]} />
        <Model title="סיווג הודעות קשר" tag="מודל השפה + כללים"
          what='"בדרך" מוחל לבד רק כשהמודל והכללים מסכימים; כל השאר מגיע אליך.'
          tested={field?.easy
            ? <>{(field.easy.messages || 0) + (field.hard?.messages || 0)} הודעות: מה שהוחל לבד נכון ב-<b>{(field.easy.applied_right || 0) + (field.hard?.applied_right || 0)} מתוך {(field.easy.applied || 0) + (field.hard?.applied || 0)}</b>, טעויות שהוחלו: {(field.easy.applied_wrong || 0) + (field.hard?.applied_wrong || 0)}{hardAi ? <>; כשרק המודל הבין (קשות), צדק ב-{hardAi.right} מתוך {hardAi.messages}, ולכן זה מגיע אליך</> : null}</>
            : 'הבדיקה עוד לא הורצה (python3 -m ai.eval_field).'}
          live={[`${num(radio.messages || 0)} הודעות`, `${num(radio.auto_applied || 0)} הוחלו לבד`, `${num(radio.to_commander || 0)} הגיעו אליך`,
            radio.commander_checked_ai_guess ? `תיקנת את ה-AI ב-${radio.commander_corrected_ai} מתוך ${radio.commander_checked_ai_guess}` : null]} />
        <Model title="אתה מול ההמלצה" tag="נמדד בכל העברה"
          what="מה הומלץ באירוע כשהחלטת, ומה בחרת; וכשה-AI בחר אחרת מהכלל, אם לקחת את הבחירה שלו. נמדד, לא נאכף."
          live={[boss.decisions ? `${boss.followed_ai} מ-${boss.decisions} החלטות לפי ההמלצה, ${boss.chose_other} אחרת` : 'עוד לא היו החלטות',
            boss.ai_disagreed ? `ב-${boss.ai_disagreed} מהן ה-AI בחר אחרת; לקחת את הבחירה שלו ${boss.took_ai_own || 0} פעמים` : null]} />
      </div>
      <p className="models__rule">הפעולה הראשונה נבחרת לפי כלל &quot;חיי אדם קודם&quot;, לא על ידי ה-AI. ה-AI מסביר ואומר אם היה בוחר אחרת; כל מספר ומזהה שהוא כותב נבדק מול המצב, וכלום לא יוצא בלי אישור שלך.</p>
    </section>
  )
}

// The forecast against what happened in this run, from the debrief (GET /debrief, backend/debrief.py): how many
// services the forecast warned about, how many a report then confirmed, and how long after the warning.
function useForecastCheck(state) {
  const [rows, setRows] = useState(null)
  const key = state.timeline?.length || 0
  useEffect(() => {
    let alive = true
    get('/debrief').then((d) => { if (alive) setRows(d.forecast || []) }).catch(() => { if (alive) setRows(null) })
    return () => { alive = false }
  }, [key])
  if (!rows) return null
  const hits = rows.filter((f) => f.lead_minutes != null)
  return {
    warned: rows.length, confirmed: hits.length,
    avgLead: hits.length ? Math.round((hits.reduce((a, f) => a + f.lead_minutes, 0) / hits.length) * 10) / 10 : null,
  }
}

function Model({ title, tag, what, tested, live = [], extra }) {
  const lines = live.filter(Boolean)
  return (
    <article className="model">
      <h4>{title}</h4>
      {tag && <span className="model__tag">{tag}</span>}
      {what && <p className="model__what">{what}</p>}
      {tested && <p className="model__tested"><span>נבדק:</span> {tested}</p>}
      {lines.length > 0 && <p className="model__live"><span>מאז ההפעלה:</span> {lines.join(' · ')}</p>}
      {extra}
    </article>
  )
}
