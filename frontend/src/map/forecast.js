// The ML forecast on the map, the parts without the map (state.forecast: ml/cascade.py): which services to show,
// in what order, and their words. Leaflet-free so it can be tested on its own (forecast.test.js); the drawing is
// forecastLayer.js.

export const FORECAST_TOP = 2

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

// the services the forecast expects to be hit, soonest first; only those on the map and not already reported down
export function forecastItems(state) {
  const svc = Object.fromEntries((state.services || []).map((s) => [s.id, s]))
  const when = (f) => (f.already_likely ? 0 : f.within_minutes ?? 999)
  return (state.forecast || [])
    .filter((f) => svc[f.service_id]?.location && svc[f.service_id].status !== 'down')
    .sort((a, b) => when(a) - when(b) || (b.confidence ?? 0) - (a.confidence ?? 0))
}

export const whenText = (f) => (f.already_likely || f.within_minutes <= 0 ? 'כנראה כבר נפגע' : `בעוד ~${Math.round(f.within_minutes)} דק׳`)
const sureText = (f) => (f.confidence != null ? `ודאות ${Math.round(f.confidence * 100)}%` : '')

// a service's name without its place or code, for the chain line: "תחנת המשנה המזרחית (תה״ר באר שבע)" -> "תחנת המשנה המזרחית"
export const shortName = (name) => String(name || '').split(' — ')[0].replace(/\s*\([^)]*\)/g, '').trim()

// "כי: A ← B": the chain from the cause (the service that is down) to the one before this service (this one is the
// label's title); the middle shortened when it is long
export function whyText(f, names) {
  const chain = (f.chain || []).slice(0, -1).map((id) => shortName(names[id] || id))
  if (!chain.length) return ''
  const shown = chain.length > 3 ? [chain[0], '…', chain[chain.length - 1]] : chain
  return `כי: ${shown.join(' ← ')}`
}

// the pill on the map, one line: name · when ("כבר" when probably already hit) · how sure. The label (labelHtml) is
// its hover: the same numbers and why.
export function pillHtml(f, names) {
  const name = f.service_name || names[f.service_id] || f.service_id
  const when = f.already_likely || f.within_minutes <= 0 ? 'כבר נפגע' : `בעוד ~${Math.round(f.within_minutes)} דק׳`
  const sure = f.confidence != null ? `ודאות ${Math.round(f.confidence * 100)}%` : ''
  return `<div class="fc-pill${f.already_likely ? ' is-now' : ''}" dir="rtl">`
    + '<i class="fc-pill__ml">ML</i>'
    + `<span class="fc-pill__name">${esc(name)}</span>`
    + `<b class="fc-pill__when">${esc(when)}</b>`
    + (sure ? `<span class="fc-pill__sure">${esc(sure)}</span>` : '')
    + '</div>'
}

export function labelHtml(f, names, tip = false) {
  const why = whyText(f, names)
  return `<div class="fc-label${tip ? ' fc-label--tip' : ''}${f.already_likely ? ' is-now' : ''}" dir="rtl">`
    + `<span class="fc-label__tag">תחזית ML</span>`
    + `<b class="fc-label__name">${esc(f.service_name || names[f.service_id] || f.service_id)}</b>`
    + `<span class="fc-label__when"><b>${esc(whenText(f))}</b>${sureText(f) ? ` · ${esc(sureText(f))}` : ''}</span>`
    + (why ? `<span class="fc-label__why">${esc(why)}</span>` : '')
    + '</div>'
}

// the chain's steps that can be drawn: consecutive services that both have a place on the map
export function chainEdges(items, byId) {
  const seen = new Set(), out = []
  items.forEach((f) => {
    const c = f.chain || []
    for (let i = 0; i < c.length - 1; i++) {
      const a = byId[c[i]]?.location, b = byId[c[i + 1]]?.location
      const key = `${c[i]}>${c[i + 1]}`
      if (!a || !b || seen.has(key) || (a.lat === b.lat && a.lng === b.lng)) continue
      seen.add(key)
      out.push({ key, a: [a.lat, a.lng], b: [b.lat, b.lng] })
    }
  })
  return out
}
