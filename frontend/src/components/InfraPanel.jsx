import { useEffect } from 'react'
import { SERVICE_STATUS, etaText, num } from '../util'
import { Icon, serviceIcon } from './icons'

const ORDER = { down: 0, degraded: 1, at_risk: 2, ok: 3 }

// The city's services as the state reports them (services[] and forecast[]): status now, and what the
// cascade forecast expects. A row with reports opens its incident. Nothing is computed here.
export default function InfraPanel({ state, onClose, onOpenEvent, onFocus }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const fc = Object.fromEntries((state.forecast || []).map((f) => [f.service_id, f]))
  const list = [...(state.services || [])].sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (b.criticality || 0) - (a.criticality || 0))
  return (
    <section className="infra glass" role="dialog" aria-label="תשתיות ושירותי העיר">
      <header className="infra__head">
        <Icon name="bolt" size={16} />
        <h2>תשתיות ושירותי העיר</h2>
        <span className="tiny">מצב לפי השרת · תחזית מה-ML</span>
        <span className="grow" />
        <button type="button" className="iconbtn iconbtn--sm" onClick={onClose} aria-label="סגירה" title="סגירה (Esc)"><Icon name="close" size={15} /></button>
      </header>
      <ul className="infra__list">
        {list.length === 0 && <li className="tiny">אין שירותים בתרחיש הזה.</li>}
        {list.map((s) => {
          const st = SERVICE_STATUS[s.status] || { he: s.status, key: 'calm' }
          const f = fc[s.id]
          const firstEvent = s.event_ids?.[0] || f?.event_ids?.[0]
          const go = () => (s.location ? onFocus?.(s) : firstEvent && onOpenEvent(firstEvent))
          return (
            <li key={s.id} className={`infra__item infra__row--${st.key}${s.protected ? ' is-protected' : ''}`}>
              <button type="button" className={`infra__row infra__row--${st.key}`} onClick={go}
                title={s.location ? 'הצגה במפה: מה נופל אם האתר נפגע' : 'לשירות אין מיקום במפה: פתיחת האירוע'}>
                <span className="infra__icon" aria-hidden="true"><Icon name={serviceIcon(s.id)} size={15} /></span>
                <span className="infra__main">
                  <b>{s.name}</b>
                  <span className="tiny">
                    {s.population_served ? `${num(s.population_served)} תושבים` : ''}
                    {f && s.status === 'ok' ? ` · ${etaText(f)}` : ''}
                    {s.protected ? ' · מוגן' : ''}
                  </span>
                </span>
                <span className={`infra__status infra__status--${st.key}`}>{st.he}</span>
              </button>
              {firstEvent && (
                <button type="button" className="infra__ev linkish" onClick={() => onOpenEvent(firstEvent)} title="פתיחת האירוע">{firstEvent}</button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
