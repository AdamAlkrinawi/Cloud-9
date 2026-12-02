import { Icon } from './icons'

// The right-hand dock: one view at a time next to the map, chosen from the navigation (like a code editor's side
// bar). Nothing in it covers the map; the map gets narrower while it is open. Every view reads the state only.
export const DOCK = {
  inbox: { icon: 'tasks', title: 'מה מחכה לך', sub: 'מה ממתין להחלטה שלך: להעביר, לאשר הגעה, לסווג' },
  reports: { icon: 'radio', title: 'דיווחים', sub: 'כל מה שנכנס מהשטח, החדש למעלה' },
  cyber: { icon: 'monitor', title: 'מרחב הסייבר', sub: 'מה הותקף, מה זה מפיל, ומה הועבר' },
  graph: { icon: 'pulse', title: 'גרף תלויות', sub: '' },
  infra: { icon: 'bolt', title: 'תשתיות', sub: 'שירותי העיר: מצב עכשיו ותחזית ה-ML' },
  units: { icon: 'truck', title: 'צוותי שטח', sub: 'איפה כל יחידה, לפי המיקום האחרון שדווח' },
  dome: { icon: 'shield', title: 'פיקוד העורף · המטח', sub: 'המטח בעולם המדומה: כמה זוהו, יורטו ונפלו, ומצב הסוללות' },
  ai: { icon: 'spark', title: 'עוזר AI', sub: 'מודל מקומי · התשובה רק מהנתונים במערכת' },
}

export default function Dock({ tab, onClose, head = null, count = null, children }) {
  const d = DOCK[tab]
  if (!d) return null
  return (
    <aside className={`dock glass dock--${tab}`} aria-label={d.title}>
      {tab !== 'graph' && (
        <header className="dock__head">
          <span className="dock__icon" aria-hidden="true"><Icon name={d.icon} size={16} /></span>
          <span className="dock__titles" title={d.sub || undefined}>
            <h2>{d.title}{count > 0 && <span className="dock__count num">{count}</span>}</h2>
          </span>
          <button type="button" className="iconbtn iconbtn--sm" onClick={onClose} aria-label={`סגירת ${d.title}`} title="סגירה">
            <Icon name="close" size={15} />
          </button>
        </header>
      )}
      {head}
      <div className="dock__body">{children}</div>
    </aside>
  )
}
