import { useEffect, useRef, useState } from 'react'
import { post } from '../api'
import { CATEGORY, SOURCE, clock } from '../util'
import { Icon, Spinner } from './icons'

// A manual report by the operator, sent through the one existing ingest endpoint (POST /events, the shared
// event schema). The server does everything else: ML score, grouping, AI advice, suggested tasks.
// Nothing is decided here: a manual report is always sent unverified, and marked raw.manual so the
// console can show it as "דיווח ידני" (the schema has no "manual" source and no extra fields).

// the report types the operator picks from, mapped to the schema's categories
export const REPORT_TYPES = [
  { key: 'cyber', he: 'סייבר', icon: 'monitor', category: 'cyber' },
  { key: 'security', he: 'ביטחון', icon: 'shield', category: 'security' },
  { key: 'fire', he: 'שריפה', icon: 'flame', category: 'emergency' },
  { key: 'medical', he: 'חירום רפואי', icon: 'cross', category: 'emergency' },
  { key: 'electricity', he: 'חשמל', icon: 'bolt', category: 'infrastructure' },
  { key: 'water', he: 'מים', icon: 'drop', category: 'infrastructure' },
  { key: 'communications', he: 'תקשורת', icon: 'antenna', category: 'communications' },
  { key: 'infrastructure', he: 'תקלת תשתית', icon: 'wrench', category: 'infrastructure' },
  { key: 'load', he: 'עומס קהל', icon: 'people', category: 'load' },
  { key: 'disinformation', he: 'מידע כוזב', icon: 'megaphone', category: 'disinformation' },
]

// source -> reliability: the lowest value the team's own scenario files give that source (data/scenarios)
const RELIABILITY = {
  municipal_hotline: 0.6, police: 0.9, field_team: 0.9, soc: 0.9, gsoc: 0.9, infrastructure: 0.85,
  communications: 0.8, iot: 0.7, social_media: 0.2,
}
const SEVERITY = [
  { v: 1, he: 'נמוכה' }, { v: 2, he: 'בינונית' }, { v: 3, he: 'גבוהה' }, { v: 4, he: 'חמורה' }, { v: 5, he: 'קריטית' },
]

// the console runs on the world's clock (the last report's time), not the wall clock: a manual report
// is stamped on that clock by default, so the ML relates it to the reports around it
function worldNow(state) {
  const at = state.clock?.latest || state.generated_at
  if (at && /T\d\d:\d\d/.test(at)) return at
  const d = new Date(), off = -d.getTimezoneOffset(), p = (n) => String(Math.abs(n)).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
}
const withTime = (iso, hhmm) => iso.replace(/T\d\d:\d\d(:\d\d)?/, `T${hhmm}:00`)

export default function ReportModal({ state, draft, setDraft, picking, onPick, onClose, onSubmitted, toast }) {
  const base = worldNow(state)
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState(null)
  const titleRef = useRef(null)
  const f = draft
  const set = (k) => (e) => {
    setDraft((d) => ({ ...d, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }))
    setErrors((errs) => (errs[k] || (k === 'cityWide' && errs.location) ? { ...errs, [k]: undefined, ...(k === 'cityWide' ? { location: undefined } : {}) } : errs))
  }
  // a place picked on the map clears its error too
  useEffect(() => { if (f.location) setErrors((errs) => (errs.location ? { ...errs, location: undefined } : errs)) }, [f.location])
  useEffect(() => { if (!picking) titleRef.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (picking) return undefined
    const k = (e) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [picking, busy, onClose])

  const type = REPORT_TYPES.find((t) => t.key === f.type)
  const validate = () => {
    const e = {}
    if (f.title.trim().length < 3) e.title = 'כותרת של 3 תווים לפחות'
    if (!type) e.type = 'יש לבחור סוג אירוע'
    if (!f.severity) e.severity = 'יש לבחור רמת דחיפות'
    if (!f.source) e.source = 'יש לבחור מקור דיווח'
    if (!f.cityWide && !f.location) e.location = 'יש לבחור מיקום במפה, או לסמן "כל העיר"'
    if (!/^\d\d:\d\d$/.test(f.time)) e.time = 'שעה בפורמט HH:MM'
    if (f.people !== '' && !(Number.isInteger(Number(f.people)) && Number(f.people) >= 0)) e.people = 'מספר שלם, 0 ומעלה'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const submit = async (ev) => {
    ev.preventDefault()
    if (busy || !validate()) return
    setBusy(true); setServerError(null)
    const id = `M-${Date.now().toString(36).toUpperCase().slice(-6)}`
    const event = {
      id,
      timestamp: withTime(base, f.time),
      source: f.source,
      source_reliability: RELIABILITY[f.source] ?? 0.6,
      category: type.category,
      title: f.title.trim(),
      ...(f.description.trim() ? { description: f.description.trim() } : {}),
      ...(!f.cityWide && f.location ? { location: { lat: f.location.lat, lng: f.location.lng, ...(f.area.trim() ? { area: f.area.trim() } : {}) } } : {}),
      ...(f.people !== '' ? { affected_population: Number(f.people) } : {}),
      severity_reported: Number(f.severity),
      verified: false,                        // a manual report is a claim until someone verifies it
      status: 'new',
      raw: { manual: true, entered_by: 'operator', entry: 'דיווח ידני', report_type: type.key },
    }
    try {
      const res = await post('/events', event)
      onSubmitted(res || event)
    } catch (e) {
      setServerError(e.message)
      toast?.(`הדיווח לא נשלח: ${e.message}`, 'warn')
    }
    setBusy(false)
  }

  if (picking) return null   // the map is in "pick a place" mode; the form comes back with the place
  return (
    <div className="modal-bg rmodal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <form className="rmodal" role="dialog" aria-modal="true" aria-labelledby="rmodal-title" onSubmit={submit} noValidate>
        <header className="rmodal__head">
          <span className="rmodal__icon" aria-hidden="true"><Icon name="radio" size={18} /></span>
          <div className="rmodal__titles">
            <h2 id="rmodal-title">דיווח חדש</h2>
            <p>דיווח ידני של המפעיל · נשלח לשרת כלא מאומת, וה-ML וה-AI מעבדים אותו כמו כל דיווח</p>
          </div>
          <button type="button" className="iconbtn iconbtn--sm" onClick={onClose} disabled={busy} aria-label="ביטול" title="ביטול (Esc)"><Icon name="close" size={16} /></button>
        </header>

        <div className="rmodal__body">
          <Field label="כותרת האירוע" required error={errors.title} id="r-title">
            <input id="r-title" ref={titleRef} value={f.title} onChange={set('title')} maxLength={140} placeholder="לדוגמה: עשן כבד מבניין ברחוב רגר" aria-invalid={!!errors.title} />
          </Field>

          <Field label="סוג האירוע" required error={errors.type} id="r-type">
            <div className="rtypes" role="radiogroup" aria-labelledby="r-type-label" id="r-type">
              {REPORT_TYPES.map((t) => (
                <button type="button" key={t.key} role="radio" aria-checked={f.type === t.key}
                  className={`rtype${f.type === t.key ? ' is-on' : ''}`} onClick={() => set('type')(t.key)}>
                  <Icon name={t.icon} size={15} /><span>{t.he}</span>
                </button>
              ))}
            </div>
            {type && <span className="rhint">נשלח בקטגוריה "{CATEGORY[type.category]?.he || type.category}" של סכמת האירועים</span>}
          </Field>

          <Field label="תיאור האירוע" id="r-desc">
            <textarea id="r-desc" rows={3} value={f.description} onChange={set('description')} maxLength={1200} placeholder="מה ידוע, מי דיווח, מה נראה בשטח" />
          </Field>

          <div className="rrow">
            <Field label="רמת דחיפות" required error={errors.severity} id="r-sev">
              <div className="rsev" role="radiogroup" id="r-sev">
                {SEVERITY.map((s) => (
                  <button type="button" key={s.v} role="radio" aria-checked={Number(f.severity) === s.v}
                    className={`rsev__b rsev__b--${s.v}${Number(f.severity) === s.v ? ' is-on' : ''}`} onClick={() => set('severity')(s.v)}>
                    <b>{s.v}</b><span>{s.he}</span>
                  </button>
                ))}
              </div>
              <span className="rhint">הדחיפות שדווחה. ציון הסיכון ייקבע בשרת על ידי ה-ML.</span>
            </Field>
          </div>

          <Field label="מיקום" required error={errors.location} id="r-loc">
            <div className="rloc">
              {f.cityWide ? (
                <span className="rloc__none"><Icon name="map" size={15} /> כל העיר, בלי נקודה על המפה</span>
              ) : f.location ? (
                <span className="rloc__at"><Icon name="target" size={15} /> נבחר במפה: <b className="num" dir="ltr">{f.location.lat.toFixed(5)}, {f.location.lng.toFixed(5)}</b></span>
              ) : (
                <span className="rloc__none">עוד לא נבחר מיקום</span>
              )}
              <button type="button" className="btn btn--sm" onClick={onPick} disabled={f.cityWide}>
                <Icon name="target" size={14} />{f.location ? 'שינוי במפה' : 'בחירה במפה'}
              </button>
            </div>
            <div className="rrow rrow--2">
              <input aria-label="שם האזור (לא חובה)" value={f.area} onChange={set('area')} maxLength={60} placeholder="שם האזור או הרחוב (לא חובה)" disabled={f.cityWide} />
              <label className="rcheck"><input type="checkbox" checked={f.cityWide} onChange={set('cityWide')} /> אירוע בכל העיר (בלי מיקום)</label>
            </div>
          </Field>

          <div className="rrow rrow--2">
            <Field label="מקור הדיווח" required error={errors.source} id="r-src">
              <select id="r-src" value={f.source} onChange={set('source')}>
                {Object.entries(SOURCE).map(([k, he]) => <option key={k} value={k}>{he}</option>)}
              </select>
              <span className="rhint">אמינות המקור כמו בתרחישים: {Math.round((RELIABILITY[f.source] ?? 0.6) * 100)}%</span>
            </Field>
            <Field label="זמן הדיווח" required error={errors.time} id="r-time">
              <input id="r-time" type="time" value={f.time} onChange={set('time')} dir="ltr" />
              <span className="rhint">לפי שעון האירוע (המידע האחרון: {clock(base)})</span>
            </Field>
          </div>

          <Field label="אנשים מושפעים (אם ידוע)" error={errors.people} id="r-people">
            <input id="r-people" type="number" min={0} step={1} inputMode="numeric" value={f.people} onChange={set('people')} placeholder="לא ידוע" dir="ltr" />
          </Field>

          <div className="rnote">
            <Icon name="info" size={15} />
            <span>הדיווח יסומן <b>דיווח ידני · לא מאומת</b>. ציון הסיכון, הקישור לאירועים אחרים, המלצות ה-AI והמשימות המוצעות יגיעו מהשרת.</span>
          </div>
          {serverError && <p className="rerror" role="alert">השרת דחה את הדיווח: {serverError}</p>}
        </div>

        <footer className="rmodal__foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>ביטול</button>
          <button type="submit" className="btn btn--go btn--big" disabled={busy}>
            {busy ? <Spinner /> : <Icon name="check" />}שליחת הדיווח
          </button>
        </footer>
      </form>
    </div>
  )
}

function Field({ label, required, error, id, children }) {
  return (
    <div className={`rfield${error ? ' has-error' : ''}`}>
      <label className="rfield__label" htmlFor={id} id={`${id}-label`}>{label}{required && <span className="rreq" aria-hidden="true"> *</span>}</label>
      {children}
      {error && <span className="rfield__error" role="alert">{error}</span>}
    </div>
  )
}

export const emptyDraft = (state) => ({
  title: '', type: '', description: '', severity: '', source: 'municipal_hotline', location: null, area: '', cityWide: false,
  time: clock(worldNow(state)), people: '',
})
