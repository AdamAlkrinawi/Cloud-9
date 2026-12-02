import './depgraph.css'

// What depends on what (stub: the dependency-graph work replaces this file and depgraph.css).
// Draws state.services (depends_on, status), state.forecast (chain, within_minutes) and which reports hit which service.
export default function DependencyGraph({ state, focus, onPick, onClose }) {
  return (
    <section className="depgraph glass" aria-label="גרף תלויות">
      <header className="depgraph__head">
        <h3>גרף תלויות</h3>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירה">×</button>
      </header>
      <p className="tiny">{(state.services || []).length} שירותים</p>
    </section>
  )
}
