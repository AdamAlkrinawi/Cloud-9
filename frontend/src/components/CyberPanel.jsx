import { FLAG, SCOPE, SERVICE_STATUS, SOURCE, clock, etaText, eventLevel, pct, thousands } from '../util'
import { Icon, serviceIcon } from './icons'

// Cyber tasks and the bodies that handle them: the rules for attacks (contain-cyber, cyber-power, network-check)
// and anything forwarded to the national cyber directorate or the city's IT department.
const CYBER_TASK = /^(contain-cyber|cyber-power|network-check)/
const CYBER_BODY = /סייבר|מערכות מידע/
const isCyberTask = (id, body) => CYBER_TASK.test(id || '') || CYBER_BODY.test(body || '')

// The cyber domain on one screen, read from the state only (nothing is simulated here): the reports of an attack
// (category "cyber"), the systems they say were hit (affected_services) and how those are now, what the ML
// forecast expects them to take down next, the cyber tasks and where they went, and the reports the checks flagged
// as deception: possibly fake information, instructions aimed at the AI, a flood of identical posts.
export default function CyberPanel({ state, onOpen, onGraph }) {
  const byTime = (a, b) => String(b.timestamp).localeCompare(String(a.timestamp))
  const cyber = state.events.filter((e) => e.category === 'cyber').sort(byTime)
  const services = Object.fromEntries((state.services || []).map((s) => [s.id, s]))
  const hitIds = [...new Set(cyber.flatMap((e) => e.affected_services || []))]
  const hit = hitIds.map((id) => services[id]).filter(Boolean)
  const next = (state.forecast || [])
    .filter((f) => !hitIds.includes(f.service_id) && (f.chain || []).some((id) => hitIds.includes(id)))
    .sort((a, b) => a.within_minutes - b.within_minutes)
  const pending = state.suggested_tasks.filter((s) => isCyberTask(s.id, s.agency?.name))
  const sent = state.tasks.filter((t) => isCyberTask(t.suggestion_id, t.forward?.agency))
  const deceit = state.events.filter((e) => (e.confidence?.flags || []).some((f) => f.startsWith('suspected_'))).sort(byTime)
  const down = hit.filter((s) => s.status === 'down').length

  return (
    <div className="cyber">
      <div className={`cyber__state${cyber.length ? ' is-on' : ''}`}>
        <span className="cyber__dot" aria-hidden="true" />
        {cyber.length
          ? <span><b>מתקפה מדווחת</b> · {cyber.length === 1 ? 'דיווח סייבר אחד' : `${cyber.length} דיווחי סייבר`}
            {hit.length ? ` · ${hit.length === 1 ? `מערכת אחת${down ? ', מושבתת' : ''}` : `${hit.length} מערכות${down ? `, ${down} מושבתות` : ''}`}` : ''}</span>
          : <span>אין דיווח על מתקפת סייבר. דיווחי SOC ו-GSOC יופיעו כאן.</span>}
      </div>

      {hit.length > 0 && (
        <Sec title="מה הותקף">
          {hit.map((s) => {
            const st = SERVICE_STATUS[s.status] || { he: s.status, key: 'calm' }
            const event = cyber.find((e) => (e.affected_services || []).includes(s.id))
            return (
              <button type="button" key={s.id} className="cyrow" onClick={() => event && onOpen(event.id)}>
                <span className={`cyrow__icon cyrow__icon--${st.key}`} aria-hidden="true"><Icon name={serviceIcon(s.id)} size={15} /></span>
                <span className="cyrow__main">
                  <b>{s.name}</b>
                  <span>
                    {s.population_served ? `${thousands(s.population_served)} תושבים תלויים בו` : 'לא מספק תושבים ישירות'}
                    {s.if_down?.scope && s.status === 'ok' ? ` · אם ייפול: ${SCOPE[s.if_down.scope] || s.if_down.scope}` : ''}
                  </span>
                </span>
                <span className={`cychip cychip--${st.key}`}>{st.he}</span>
              </button>
            )
          })}
        </Sec>
      )}

      {next.length > 0 && (
        <Sec title="מה זה צפוי להפיל" note="תחזית ה-ML לפי התלויות בין השירותים"
          action={<button type="button" className="linkish" onClick={onGraph}>בגרף התלויות</button>}>
          {next.map((f) => (
            <div key={f.service_id} className="cyrow cyrow--static" title={f.text}>
              <span className="cyrow__when num">{f.already_likely || f.within_minutes <= 0 ? 'כבר' : `${Math.round(f.within_minutes)} דק׳`}</span>
              <span className="cyrow__main">
                <b>{f.service_name}</b>
                <span>{etaText(f)} · ודאות {pct(f.confidence)}{f.population ? ` · ${thousands(f.population)} תושבים` : ''}</span>
              </span>
            </div>
          ))}
        </Sec>
      )}

      {(pending.length > 0 || sent.length > 0) && (
        <Sec title="משימות סייבר">
          {pending.map((s) => (
            <button type="button" key={s.id} className="cyrow" onClick={() => s.event_ids[0] && onOpen(s.event_ids[0])}>
              <span className="cychip cychip--medium">להעביר</span>
              <span className="cyrow__main"><b>{s.title}</b><span>אל: {s.agency?.name || 'לא נקבע'}</span></span>
            </button>
          ))}
          {sent.map((t) => (
            <button type="button" key={t.id} className="cyrow" onClick={() => t.event_ids[0] && onOpen(t.event_ids[0])}>
              <span className={`cychip cychip--${t.forward?.ack ? 'ok' : 'calm'}`}>{t.forward?.ack ? 'אושר' : t.forward ? 'נשלח' : 'אושר'}</span>
              <span className="cyrow__main"><b>{t.title}</b><span>{t.forward ? `הועבר ל${t.forward.agency}` : 'משימה פנימית'}</span></span>
            </button>
          ))}
        </Sec>
      )}

      {cyber.length > 0 && (
        <Sec title="דיווחי סייבר">
          {cyber.map((e) => (
            <button type="button" key={e.id} className="cyrow" onClick={() => onOpen(e.id)}>
              <span className={`cyrow__score cyrow__score--${eventLevel(e)} num`}>{Math.round(e.risk?.score ?? 0)}</span>
              <span className="cyrow__main">
                <b>{e.title}</b>
                <span><span className="num">{clock(e.timestamp)}</span> · {SOURCE[e.source] || e.source} · {e.verified ? 'מאומת' : 'לא מאומת'}</span>
              </span>
            </button>
          ))}
        </Sec>
      )}

      <Sec title="ניסיונות הטעיה" note="דיווחים שהבדיקות סימנו: מידע שנראה מזויף, הוראות שמכוונות למודל, הצפה בדיווחים זהים">
        {deceit.length ? deceit.map((e) => (
          <button type="button" key={e.id} className="cyrow" onClick={() => onOpen(e.id)}>
            <span className="cyrow__main">
              <b>{e.title}</b>
              <span className="rep__tags">
                {(e.confidence?.flags || []).filter((f) => f.startsWith('suspected_') && FLAG[f]).map((f) => (
                  <span key={f} className={`rtag rtag--${FLAG[f].tone}`}>{FLAG[f].he}</span>
                ))}
              </span>
            </span>
          </button>
        )) : <p className="dock__empty dock__empty--inline">לא זוהו.</p>}
      </Sec>
    </div>
  )
}

function Sec({ title, note, action, children }) {
  return (
    <section className="dsec">
      <header className="dsec__head"><h3>{title}</h3>{action}</header>
      {note && <p className="dsec__note">{note}</p>}
      <div className="dsec__list">{children}</div>
    </section>
  )
}
