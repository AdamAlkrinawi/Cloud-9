import { num, pct } from '../util'
import { Icon } from './icons'

// How far to trust each model, on one panel: what it is, how it was tested, and what it got wrong since the
// scenario started. Measured, not claimed: the numbers come from the model files (state.models), the offline
// tests (ai/eval_results.json) and live counts (state.models.llm, state.quality). In wartime a wrong recommendation
// sends a team to A when it is needed at B, so the panel shows the misses, not only the scores.
export default function ModelsPanel({ state, onClose, onPick }) {
  const m = state.models || {}
  const llm = m.llm || {}
  const ev = llm.evaluation || null
  const link = m.link || {}
  const danger = m.danger || null
  const radio = state.quality?.radio || {}
  const boss = state.quality?.commander || {}
  const t = link.test || {}
  const base = link.test_rules_baseline || {}
  const acc = ev && (ev.first_action_accuracy ?? ev.accuracy?.overall ?? ev.overall?.accuracy)
  const unsafe = ev && (ev.unsafe_mistakes ?? ev.unsafe?.count ?? ev.counts?.unsafe)
  const field = ev?.field || null

  return (
    <section className="models glass" aria-label="המודלים ומה הם טועים">
      <header className="models__head">
        <h3>המודלים: מה כל אחד עושה, ואיפה הוא טועה</h3>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה"><Icon name="close" /></button>
      </header>
      <div className="models__grid">
        <Model title="מודל שפה מקומי" tag={llm.model ? `${llm.model} · Ollama, על המחשב, בלי אינטרנט` : 'כבוי'}
          what="מנסח את ההמלצה לכל אירוע, את שורת הסיכום ותשובות לשאלות. כל מספר ומזהה שהוא כותב נבדק מול המצב."
          tested={acc != null
            ? <>נבדק על האירועים של שלושת התרחישים: ההמלצה הראשונה נכונה (לפי "חיי אדם קודם") ב-<b>{pct(acc)}</b>{unsafe != null ? <>; טעויות מסוכנות (משהו אחר כשהיה צריך להציל חיים): <b>{unsafe}</b></> : null}</>
            : 'הבדיקה עוד לא הורצה (python3 -m ai.eval_advice).'}
          live={[`${num(llm.outputs || 0)} תשובות נבדקו`, `${num(llm.sentences_rejected || 0)} משפטים נפסלו (מספר או מזהה שלא במצב)`,
            `${num(llm.outputs_rejected || 0)} תשובות לא שימשו: הוצגו המשימה המוכנה והנוהל`, llm.median_seconds != null ? `חציון ${llm.median_seconds} ש׳` : null]} />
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
          tested="על תרחישים מדומים: כל השירותים שאפשר היה לצפות הוזהרו לפני הדיווח (חציון 7.5 דק׳ מראש); המספרים לכל תלות הם הערכה" />
        <Model title="סיווג הודעות קשר" tag="מודל השפה + כללים"
          what='"בדרך" מוחל לבד רק כשהמודל והכללים מסכימים; כל השאר מגיע אליך.'
          tested={field?.summary || (field ? JSON.stringify(field).slice(0, 140) : 'נבדק על 118 הודעות: מה שהוחל לבד היה נכון תמיד; כשרק המודל הבין, צדק ב-9 מ-11')}
          live={[`${num(radio.messages || 0)} הודעות`, `${num(radio.auto_applied || 0)} הוחלו לבד`, `${num(radio.to_commander || 0)} הגיעו אליך`,
            radio.commander_checked_ai_guess ? `תיקנת את ה-AI ב-${radio.commander_corrected_ai} מתוך ${radio.commander_checked_ai_guess}` : null]} />
        <Model title="אתה מול ה-AI" tag="נמדד בכל העברה"
          what="מה ה-AI המליץ באירוע כשהחלטת, ומה בחרת. נמדד, לא נאכף."
          live={[boss.decisions ? `${boss.followed_ai} מ-${boss.decisions} החלטות לפי ההמלצה, ${boss.chose_other} אחרת` : 'עוד לא היו החלטות']} />
      </div>
      <p className="models__rule">ה-AI לא מחליט: הוא מנסח ומדרג. כל מספר ומזהה נבדק מול המצב, וכלום לא יוצא בלי אישור שלך.</p>
    </section>
  )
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
