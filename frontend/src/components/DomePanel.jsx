import { toWorld, useDome } from '../map/worldLink'
import { Icon } from './icons'

// The missile salvo in the simulated world ("כיפת ברזל · המטח"): how many threats the batteries detected, intercepted
// and missed, where the rest fell, and each battery's interceptors. These are the simulated world's own numbers (what
// the salvo did), sent by the 3D world inside the map; the system itself knows only what the field reports. The cyber
// attack on the power grid belongs to the world too: the button sets it off there.
export default function DomePanel({ onWorld }) {
  const d = useDome()
  if (!d) {
    return (
      <div className="dome dome--empty">
        <p>העולם התלת-ממדי עוד לא נטען. המספרים של המטח מגיעים ממנו.</p>
        {onWorld && <button type="button" className="btn btn--sm" onClick={onWorld}><Icon name="cube" size={14} /> לעולם התלת-ממדי</button>}
      </div>
    )
  }
  if (d.mode !== 'missiles') {
    return <div className="dome dome--empty"><p>העולם מריץ עכשיו רעידת אדמה, בלי מטח טילים.</p></div>
  }
  const s = d.stats
  const n = (x) => (s ? x : '—')
  const tiles = [
    { key: 'det', he: 'איומים שזוהו', v: n(s && s.detected.missiles + s.detected.subs), sub: s ? `${s.detected.missiles} טילים · ${s.detected.subs} תת-חימושים` : '' },
    { key: 'int', he: 'יורטו', v: n(s?.intercepted), sub: s ? `${s.fired} מיירטים שוגרו` : '' },
    { key: 'not', he: 'לא יורטו', v: n(s && s.notIntercepted.open + s.notIntercepted.missed), sub: s ? `לשטח פתוח ${s.notIntercepted.open} · החטאות ${s.notIntercepted.missed}` : '' },
    { key: 'imp', he: 'פגיעות בקרקע', v: n(s && s.impacts.built + s.impacts.open + s.impacts.duds), sub: s ? `בשטח בנוי ${s.impacts.built} · פתוח ${s.impacts.open} · לא התפוצצו ${s.impacts.duds}` : '' },
  ]
  const run = d.run === 'running' ? { he: 'מטח פעיל', cls: 'live' } : d.run === 'done' ? { he: 'המטח הסתיים', cls: 'done' } : { he: 'אין מטח פעיל', cls: 'idle' }
  const cy = d.cyber
  return (
    <div className="dome">
      <div className="dome__head">
        <span className={`dome__run dome__run--${run.cls}`}><i aria-hidden="true" />{run.he}</span>
        {d.salvo && <span className="dome__salvo">מטח #{d.salvo.seed} · {d.salvo.missiles} טילים ({d.salvo.splitting} מתפצלים) · {d.salvo.batteries} סוללות</span>}
      </div>
      {d.alert === 'red' && <div className="dome__alert" role="status">צבע אדום · באר שבע · היכנסו למרחב המוגן</div>}
      <div className="dome__grid">
        {tiles.map((t) => (
          <div key={t.key} className={`dome__tile dome__tile--${t.key}`}>
            <span>{t.he}</span>
            <b className="num">{t.v}</b>
            {t.sub && <small>{t.sub}</small>}
          </div>
        ))}
      </div>
      {s?.batteries?.length > 0 && (
        <section className="dome__bats" aria-label="סוללות כיפת ברזל">
          <h3>סוללות</h3>
          {s.batteries.map((b) => (
            <div key={b.name} className={`dome__bat${b.ready ? '' : ' is-empty'}`}
              title={`${b.name}: ${b.ready} מיירטים מוכנים לשיגור, ${b.spare} ברזרבה${b.reloading ? ', טוענת עכשיו' : ''}`}>
              <span className="dome__bat-n">{b.name}</span>
              <span className="dome__bar" aria-hidden="true">
                <i style={{ width: `${Math.round((b.ready / b.cap) * 100)}%` }} />
                <s style={{ width: `${Math.round((b.spare / b.cap) * 100)}%` }} />
              </span>
              <span className="dome__bat-v num">{b.ready}+{b.spare}{b.reloading ? ' · טוענת' : ''}</span>
            </div>
          ))}
        </section>
      )}
      {cy && (
        <div className={`dome__cyber dome__cyber--${cy.state}`}>
          <button type="button" className="btn btn--sm dome__cyberbtn" disabled={cy.state !== 'armed'} onClick={() => toWorld({ type: 'cyber' })}
            title="פקודות ניתוק לתחנות המשנה דרך מערכת הבקרה של חברת החשמל: חצי מהעיר בלי חשמל">
            <Icon name="bolt" size={14} /> {cy.state === 'hit' ? 'רשת החשמל הותקפה' : 'מתקפת סייבר על רשת החשמל'}
          </button>
          {cy.text && <small>{cy.text}</small>}
        </div>
      )}
      <p className="dome__note">המספרים של העולם המדומה (תלת-ממד): מה שהמטח עשה בו. המערכת עצמה יודעת רק את מה שמדווח מהשטח.</p>
    </div>
  )
}
