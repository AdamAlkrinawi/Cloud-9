import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './depgraph.css'

// What depends on what in the city, what is down, and what the ML forecasts will fail next.
// Everything drawn is a field of the state (docs/integration.md): services[] (depends_on, status, protected,
// population_served, event_ids), forecast[] (chain, within_minutes, already_likely, confidence) and the reports'
// own affected_services. Nothing here scores, predicts or spreads damage. The only work done here is drawing:
// columns by the longest dependency path, an order with fewer crossing lines, and a scale that fits the map area.
// Providers are on the right and what depends on them flows left; when the map area is too narrow for that at a
// readable size, the same graph flows top to bottom instead.

const WORD = { ok: 'תקין', at_risk: 'צפוי להיפגע', degraded: 'פגוע', down: 'מושבת' }

// sizes in the drawing's own units (px at scale 1); the viewBox scales all of it to the map area
const W = 160                                  // a service's box
const PAD = { x: 6, y: 8 }
const NAME = { size: 15, weight: 500, lh: 18 }
const STAT = { size: 14, weight: 600, lh: 17 }
const RES = { size: 14, weight: 400, lh: 17 }
const CHIP = { size: 13, weight: 500, h: 22, px: 7, gap: 5, top: 6 }
const LBL = { size: 13, lh: 16, px: 7, py: 3 }
const LBL_BOLD = { size: LBL.size, weight: 600 }
const LBL_TEXT = { size: LBL.size, weight: 400 }
const LBL_H = { two: 2 * LBL.lh + 2 * LBL.py, one: LBL.lh + 2 * LBL.py }
const SP = 16                                  // between two boxes in one column (row)
const LANE = 12                                // a line passing through a column it skips
const SP_LANE = 8
const GAP = { h: 46, v: 30 }                   // between columns (rows), wider where a forecast label sits
const STRIP = 24                               // above the services with no link at all
const MARGIN = 5
const MAX_SCALE = 1.35
const PULL = 0.35                              // how strongly each box is drawn to the middle, against its links

// ------------------------------------------------------------------ words

const short = (x) => String(Math.round(x * 10) / 10)
function residents(n) {
  if (!n) return ''
  if (n >= 1e6) return `${short(n / 1e6)} מיליון תושבים`
  if (n >= 1000) return `${n >= 1e4 ? Math.round(n / 1000) : short(n / 1000)} אלף תושבים`
  return `${n} תושבים`
}
// the forecast's own minutes, rounded to 5 the way its own text says them ("כ-30 דקות")
function when(f) {
  if (f.already_likely || f.within_minutes === 0) return 'כנראה כבר נפגע'
  if (f.within_minutes > 0) return `בעוד ~${Math.round(f.within_minutes / 5) * 5 || f.within_minutes} דק׳`
  return 'צפוי להיפגע'
}
const sure = (f) => (f.confidence == null ? '' : `ודאות ${Math.round(f.confidence * 100)}%`)
// services[].serves: the neighbourhoods it supplies (["*"] = the whole city)
function servesText(s) {
  const l = s.serves || []
  if (!l.length) return ''
  return l.includes('*') ? 'מספק את כל העיר' : `מספק: ${l.join(', ')}`
}
const kindOf = (s) => (s.protected ? 'protected' : WORD[s.status] ? s.status : 'ok')
const wordOf = (s) => (s.protected ? 'מוגן' : WORD[s.status] || s.status || WORD.ok)

// ------------------------------------------------------------------ text width (the drawing's own font)

let canvas = null
function measurer() {
  if (canvas === null) {
    try { canvas = document.createElement('canvas').getContext('2d') || false } catch { canvas = false }
  }
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif'
  const cache = new Map()
  return (text, f) => {
    const key = `${f.weight}|${f.size}|${text}`
    let w = cache.get(key)
    if (w == null) {
      if (canvas) {
        canvas.font = `${f.weight} ${f.size}px ${family}`
        w = canvas.measureText(text).width
      } else w = text.length * f.size * 0.56
      cache.set(key, w)
    }
    return w
  }
}
function cut(text, max, f, measure) {
  if (measure(text, f) <= max) return text
  let s = text
  while (s.length > 1 && measure(`${s}…`, f) > max) s = s.slice(0, -1)
  return `${s.trimEnd()}…`
}
// a name in one line, or two lines of about the same width: a parenthesis starts the second line, a dash may end
// the first, no one-word orphan. Null when it does not fit in two lines.
function split(name, max, f, measure) {
  if (measure(name, f) <= max) return [name]
  const words = name.split(' ')
  let best = null
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ')
    const wa = measure(a, f), wb = measure(b, f)
    if (wa > max || wb > max) continue
    const cost = Math.max(wa, wb) - (b.startsWith('(') ? 40 : 0) - (/[—–-]$/.test(a) ? 25 : 0)
      + (Math.min(a.length, b.length) <= 2 ? 40 : 0)
    if (!best || cost < best.cost) best = { cost, lines: [a, b] }
  }
  return best && best.lines
}
// a long name gets a slightly smaller font before it gets an ellipsis (the full name is always in the tooltip)
function wrap(text, max, measure) {
  const name = String(text || '').trim().replace(/\s+/g, ' ')
  for (const size of [NAME.size, NAME.size - 1, NAME.size - 2]) {
    const lines = split(name, max, { ...NAME, size }, measure)
    if (lines) return { lines, size }
  }
  const f = { ...NAME, size: NAME.size - 2 }
  const words = name.split(' ')
  let i = 1
  while (i < words.length - 1 && measure(words.slice(0, i + 1).join(' '), f) <= max) i++
  return { lines: [cut(words.slice(0, i).join(' '), max, f, measure), cut(words.slice(i).join(' '), max, f, measure)].filter(Boolean), size: f.size }
}
// the reports under a box: as many chips as fit its width, then "+N"
function fitChips(ids, measure) {
  const width = (t) => measure(t, CHIP) + 2 * CHIP.px
  const chips = []
  let used = 0
  for (let i = 0; i < ids.length; i++) {
    const w = width(ids[i])
    const rest = ids.length - i - 1
    const tail = rest ? CHIP.gap + width(`+${rest}`) : 0
    const add = (chips.length ? CHIP.gap : 0) + w
    if (used + add + tail > W) break
    used += add
    chips.push({ id: ids[i], w })
  }
  const more = ids.length - chips.length
  const moreW = more ? width(`+${more}`) : 0
  return { chips, more, moreW, width: used + (more ? (chips.length ? CHIP.gap : 0) + moreW : 0) }
}

// ------------------------------------------------------------------ the graph, as the state gives it

function buildModel(state, measure) {
  const services = state.services || []
  const byId = new Map(services.map((s) => [s.id, s]))
  const up = new Map(services.map((s) => [s.id, []]))      // what a service depends on
  const down = new Map(services.map((s) => [s.id, []]))    // what depends on it
  const edges = new Map()
  const link = (from, to, viaForecast) => {
    if (!byId.has(from) || !byId.has(to) || from === to) return null
    const key = `${from}>${to}`
    if (!edges.has(key)) {
      edges.set(key, { key, from, to, fc: false, label: null, extra: viaForecast })
      up.get(to).push(from)
      down.get(from).push(to)
    }
    return edges.get(key)
  }
  services.forEach((s) => (s.depends_on || []).forEach((p) => link(p, s.id, false)))

  // the ML forecast: every hop of a chain is highlighted; the last hop carries when and how sure
  const forecast = (state.forecast || []).filter((f) => byId.has(f.service_id))
  const fcOf = new Map()
  forecast.forEach((f) => {
    fcOf.set(f.service_id, f)
    const chain = (f.chain || []).filter((id) => byId.has(id))
    for (let i = 0; i + 1 < chain.length; i++) {
      const e = link(chain[i], chain[i + 1], true)    // a hop that is not in depends_on is drawn dashed
      if (!e) continue
      e.fc = true
      if (i + 2 === chain.length && chain[i + 1] === f.service_id) {
        const a = when(f), b = sure(f)
        const wa = measure(a, LBL_BOLD), wb = b ? measure(b, LBL_TEXT) : 0
        e.label = {
          f, when: a, sure: b,
          w2: Math.max(wa, wb) + 2 * LBL.px,
          w1: wa + (b ? measure(' · ', LBL_TEXT) + wb : 0) + 2 * LBL.px,
        }
      }
    }
  })

  // the reports that hit each service: the reports' own affected_services, and the service's event_ids
  const events = state.events || []
  const evById = new Map(events.map((e) => [e.id, e]))
  const reports = new Map(services.map((s) => [s.id, []]))
  events.forEach((e) => (e.affected_services || []).forEach((sid) => {
    const l = reports.get(sid)
    if (l && !l.includes(e.id)) l.push(e.id)
  }))
  services.forEach((s) => (s.event_ids || []).forEach((id) => {
    const l = reports.get(s.id)
    if (!l.includes(id)) l.push(id)
  }))

  // columns: the longest dependency path from a provider (a loop, which the state should never have, is cut)
  const depth = new Map()
  const walking = new Set()
  const deep = (id) => {
    if (depth.has(id)) return depth.get(id)
    if (walking.has(id)) return -1
    walking.add(id)
    let d = 0
    up.get(id).forEach((p) => { d = Math.max(d, deep(p) + 1) })
    walking.delete(id)
    depth.set(id, d)
    return d
  }
  services.forEach((s) => deep(s.id))

  const nodes = services.map((s) => ({
    id: s.id, s,
    ...wrap(s.name || s.id, W - 2 * PAD.x, measure),
    kind: kindOf(s), word: wordOf(s), res: residents(s.population_served),
    reports: reports.get(s.id),
    ...fitChips(reports.get(s.id), measure),
    fc: fcOf.get(s.id) || null,
    alone: !up.get(s.id).length && !down.get(s.id).length,
  }))
  const nameLines = Math.max(1, ...nodes.map((n) => n.lines.length))
  const boxH = 2 * PAD.y + nameLines * NAME.lh + 3 + STAT.lh + RES.lh
  // the widest label a gap may get (to keep the drawing's direction when forecasts come and go)
  const labelMax = Math.max(measure(when({ already_likely: true }), LBL_BOLD), measure(sure({ confidence: 1 }), LBL_TEXT)) + 2 * LBL.px
  return { nodes, byId, evById, edges: [...edges.values()], up, down, depth, forecast, nameLines, boxH, labelMax }
}

// ------------------------------------------------------------------ the drawing (layout only)

// least-squares positions in a fixed order, each at least mins[i] after the one before (pool adjacent violators)
function pav(want, mins) {
  const off = []
  want.forEach((_, i) => { off[i] = i ? off[i - 1] + mins[i] : 0 })
  const blocks = []
  want.forEach((w, i) => {
    blocks.push({ sum: w - off[i], n: 1 })
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2]
      if (a.sum / a.n <= b.sum / b.n) break
      a.sum += b.sum
      a.n += b.n
      blocks.pop()
    }
  })
  const out = []
  blocks.forEach((b) => { for (let k = 0; k < b.n; k++) out.push(b.sum / b.n + off[out.length]) })
  return out
}

function crossings(layers, next, at) {
  let n = 0
  for (let L = 0; L + 1 < layers.length; L++) {
    const segs = []
    layers[L].forEach((a) => next.get(a).forEach((b) => segs.push([at.get(a), at.get(b)])))
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) n++
    }
  }
  return n
}

// the order inside each column: barycenter sweeps down and up, keeping the order with the fewest crossings
function orderLayers(layers, prev, next) {
  const cur = layers.map((l) => [...l])
  const at = new Map()
  const index = (L) => cur[L].forEach((id, i) => at.set(id, i))
  cur.forEach((_, L) => index(L))
  let best = cur.map((l) => [...l])
  let bestN = crossings(cur, next, at)
  const sweep = (L, nb) => {
    const key = new Map(cur[L].map((id) => {
      const l = nb.get(id)
      return [id, l.length ? l.reduce((a, m) => a + at.get(m), 0) / l.length : at.get(id)]
    }))
    cur[L].sort((a, b) => key.get(a) - key.get(b))
    index(L)
  }
  for (let it = 0; it < 8 && bestN > 0; it++) {
    for (let L = 1; L < cur.length; L++) sweep(L, prev)
    for (let L = cur.length - 2; L >= 0; L--) sweep(L, next)
    const n = crossings(cur, next, at)
    if (n < bestN) { bestN = n; best = cur.map((l) => [...l]) }
  }
  return best
}

const r1 = (x) => Math.round(x * 10) / 10

// Horizontal: columns from the right (providers) to the left. Vertical: rows from the top, right to left inside a row.
// "main" runs along the dependencies, "cross" across them.
function arrange(model, vertical) {
  const { nodes, edges, depth, boxH } = model
  // the reports hang under the box; top to bottom, the links leave from under the box, so they go inside it
  const chipped = (n) => n.chips.length > 0 || n.more > 0
  const boxOf = (n) => boxH + (vertical && chipped(n) ? CHIP.h + 10 : 0)
  const foot = (n) => boxOf(n) + (!vertical && chipped(n) ? CHIP.top + CHIP.h : 0)
  const linked = nodes.filter((n) => !n.alone)
  const alone = nodes.filter((n) => n.alone)
  const nL = linked.length ? 1 + Math.max(...linked.map((n) => depth.get(n.id))) : 0
  const layers = Array.from({ length: nL }, () => [])
  const items = new Map()        // a service's box, or a lane: a link passing through a column it skips
  linked.forEach((n) => {
    const L = depth.get(n.id)
    items.set(n.id, { L, n })
    layers[L].push(n.id)
  })
  const paths = edges.map((e) => {
    const a = depth.get(e.from), b = depth.get(e.to)
    if (b <= a) return { e, ids: [e.from, e.to], back: true }
    const ids = [e.from]
    for (let L = a + 1; L < b; L++) {
      const id = `${e.key}|${L}`
      items.set(id, { L, n: null })
      layers[L].push(id)
      ids.push(id)
    }
    ids.push(e.to)
    return { e, ids, back: false }
  })
  const prev = new Map(), next = new Map()
  items.forEach((_, id) => { prev.set(id, []); next.set(id, []) })
  paths.forEach((p) => {
    if (p.back) return
    for (let i = 0; i + 1 < p.ids.length; i++) { next.get(p.ids[i]).push(p.ids[i + 1]); prev.get(p.ids[i + 1]).push(p.ids[i]) }
  })
  const ordered = orderLayers(layers, prev, next)

  // across: each box as close as it can get to the average of what it is linked to (straight chains). A position is
  // the middle of the box, where the links meet it; the reports under a box only add room below it. When all this
  // makes the drawing wider than its widest column needs, a light pull to the middle keeps it narrow.
  const before = (id) => { const it = items.get(id); return it.n ? (vertical ? W : boxH) / 2 : LANE / 2 }
  const after = (id) => { const it = items.get(id); return it.n ? (vertical ? W / 2 : foot(it.n) - boxH / 2) : LANE / 2 }
  const sep = (a, b) => after(a) + (items.get(a).n && items.get(b).n ? SP : SP_LANE) + before(b)
  const Ls = ordered.map((_, L) => L)
  const pos = new Map()
  const packed = ordered.map((ids) => (ids.length
    ? before(ids[0]) + ids.slice(1).reduce((a, id, i) => a + sep(ids[i], id), 0) + after(ids[ids.length - 1]) : 0))
  const settle = (pull) => {
    ordered.forEach((ids) => {
      let c = 0
      ids.forEach((id, i) => { c = i ? c + sep(ids[i - 1], id) : before(id); pos.set(id, c) })
      const mid = ids.length ? (pos.get(ids[0]) + pos.get(ids[ids.length - 1])) / 2 : 0
      ids.forEach((id) => pos.set(id, pos.get(id) - mid))
    })
    for (let it = 0; it < 40; it++) {
      (it % 2 ? [...Ls].reverse() : Ls).forEach((L) => {
        const ids = ordered[L]
        const want = ids.map((id) => {
          const nb = prev.get(id).concat(next.get(id))
          return nb.length ? nb.reduce((a, m) => a + pos.get(m), 0) / (nb.length + pull) : pos.get(id)
        })
        pav(want, ids.map((id, i) => (i ? sep(ids[i - 1], id) : 0))).forEach((c, i) => pos.set(ids[i], c))
      })
    }
    let lo = Infinity, hi = -Infinity
    pos.forEach((c, id) => { lo = Math.min(lo, c - before(id)); hi = Math.max(hi, c + after(id)) })
    return hi - lo
  }
  if (Ls.length && settle(0) > Math.max(...packed) + 2 * SP) settle(PULL)

  // along: column widths (row heights), and wider gaps where a forecast label sits
  const gaps = Ls.slice(1).map(() => (vertical ? GAP.v : GAP.h))
  paths.forEach((p) => {
    const L = depth.get(p.e.to) - 1
    if (p.back || !p.e.label || L < 0 || L >= gaps.length) return
    gaps[L] = Math.max(gaps[L], vertical ? LBL_H.one + 16 : p.e.label.w2 + 20)
  })
  const thick = ordered.map((ids) => (vertical
    ? Math.max(LANE, ...ids.map((id) => (items.get(id).n ? foot(items.get(id).n) : 0)))
    : W))
  const start = []
  let m = 0
  Ls.forEach((L) => { start[L] = m; m += thick[L] + (gaps[L] || 0) })

  const geo = new Map()
  const place = (n, x0, y0) => geo.set(n.id, {
    x0, y0, cx: x0 + W / 2, cy: y0 + boxH / 2, y1: y0 + boxOf(n), fy1: y0 + foot(n),
    chipY: y0 + boxH + (vertical ? 3 : CHIP.top),
  })
  ordered.forEach((ids, L) => ids.forEach((id) => {
    const it = items.get(id)
    if (!it.n) return
    const c = pos.get(id)
    if (vertical) place(it.n, -c - W / 2, start[L])
    else place(it.n, -start[L] - W, c - boxH / 2)
  }))

  // ports: several links on one side of a box spread out, in the order of the other ends (no crossing at the box)
  const port = new Map()
  const spread = (id, list, side) => {
    const sorted = [...list].sort((a, b) => pos.get(a) - pos.get(b))
    const k = sorted.length
    const room = (vertical ? W : boxH) - 24
    const step = k > 1 ? Math.min(14, room / (k - 1)) : 0
    sorted.forEach((o, i) => port.set(`${side}|${id}|${o}`, (i - (k - 1) / 2) * step))
  }
  items.forEach((it, id) => { if (it.n) { spread(id, next.get(id), 'out'); spread(id, prev.get(id), 'in') } })
  const exitAt = (id, to) => {
    const it = items.get(id)
    if (it.n) {
      const g = geo.get(id), off = port.get(`out|${id}|${to}`) || 0
      return vertical ? [g.cx - off, g.fy1] : [g.x0, g.cy + off]
    }
    const c = pos.get(id)
    return vertical ? [-c, start[it.L] + thick[it.L]] : [-start[it.L] - W, c]
  }
  const entryAt = (id, from) => {
    const it = items.get(id)
    if (it.n) {
      const g = geo.get(id), off = port.get(`in|${id}|${from}`) || 0
      return vertical ? [g.cx - off, g.y0] : [g.x0 + W, g.cy + off]
    }
    const c = pos.get(id)
    return vertical ? [-c, start[it.L]] : [-start[it.L], c]
  }
  const curve = (p, q) => {
    if (vertical) {
      const k = (q[1] - p[1]) / 2
      return `C${r1(p[0])} ${r1(p[1] + k)} ${r1(q[0])} ${r1(q[1] - k)} ${r1(q[0])} ${r1(q[1])}`
    }
    const k = (p[0] - q[0]) / 2
    return `C${r1(p[0] - k)} ${r1(p[1])} ${r1(q[0] + k)} ${r1(q[1])} ${r1(q[0])} ${r1(q[1])}`
  }
  const lines = paths.map(({ e, ids, back }) => {
    let p = exitAt(ids[0], ids[1])
    let d = `M${r1(p[0])} ${r1(p[1])}`
    let last = null
    for (let i = 1; i < ids.length; i++) {
      const q = entryAt(ids[i], ids[i - 1])
      d += ` ${curve(p, q)}`
      last = [p, q]
      if (i < ids.length - 1) {
        p = exitAt(ids[i], ids[i + 1])
        d += ` L${r1(p[0])} ${r1(p[1])}`
      }
    }
    return { e, d, last: back ? null : last }
  })

  // labels: on the last hop, just before the arrow into the service the forecast is about
  const labels = lines.filter((l) => l.e.label && l.last).map((l) => {
    const q = l.last[1]
    const w = vertical ? l.e.label.w1 : l.e.label.w2, h = vertical ? LBL_H.one : LBL_H.two
    return {
      e: l.e, lb: l.e.label, gap: depth.get(l.e.to) - 1, w, h,
      x: vertical ? q[0] : q[0] + 12 + w / 2, y: vertical ? q[1] - 8 - h / 2 : q[1],
    }
  })
  // two in one gap never overlap, and none sticks out past the boxes (the group slides across, keeping its order)
  const all = [...geo.values()]
  const lo = vertical ? Math.min(...all.map((g) => g.x0)) : Math.min(...all.map((g) => g.y0))
  const hi = vertical ? Math.max(...all.map((g) => g.x0 + W)) : Math.max(...all.map((g) => g.fy1))
  const byGap = new Map()
  labels.forEach((b) => { if (!byGap.has(b.gap)) byGap.set(b.gap, []); byGap.get(b.gap).push(b) })
  byGap.forEach((list) => {
    const key = (b) => (vertical ? -b.x : b.y)
    const half = (b) => (vertical ? b.w : b.h) / 2
    list.sort((a, b) => key(a) - key(b))
    const at = pav(list.map(key), list.map((b, i) => (i ? half(list[i - 1]) + half(b) + 6 : 0)))
    // across, -x grows to the left: the extent of the boxes in that axis is [-hi, -lo]
    const [min, max] = vertical ? [-hi, -lo] : [lo, hi]
    const first = at[0] - half(list[0]), last = at[at.length - 1] + half(list[list.length - 1])
    const shift = last - first > max - min ? 0 : first < min ? min - first : last > max ? max - last : 0
    at.forEach((c, i) => { if (vertical) list[i].x = -(c + shift); else list[i].y = c + shift })
  })

  // the extent, then the services with no link at all: a strip under the graph, from the right
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  const grow = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d) }
  geo.forEach((g) => grow(g.x0, g.y0, g.x0 + W, g.fy1))
  labels.forEach((b) => grow(b.x - b.w / 2, b.y - b.h / 2, b.x + b.w / 2, b.y + b.h / 2))
  items.forEach((it, id) => {
    if (it.n) return
    const c = pos.get(id)
    if (vertical) grow(-c, start[it.L], -c, start[it.L] + thick[it.L])
    else grow(-start[it.L] - W, c, -start[it.L], c)
  })
  if (alone.length) {
    const right = linked.length ? x1 : 0
    const per = linked.length
      ? Math.max(1, Math.min(alone.length, Math.floor((x1 - x0 + SP) / (W + SP))))
      : Math.max(1, Math.ceil(Math.sqrt(alone.length)))
    let top = linked.length ? y1 + STRIP : 0
    for (let r = 0; r * per < alone.length; r++) {
      const row = alone.slice(r * per, (r + 1) * per)
      row.forEach((n, i) => {
        place(n, right - W - i * (W + SP), top)
        grow(right - W - i * (W + SP), top, right - i * (W + SP), top + foot(n))
      })
      top += Math.max(...row.map(foot)) + SP
    }
  }
  if (!geo.size) grow(0, 0, W, boxH)
  const box = { x: x0 - MARGIN, y: y0 - MARGIN, w: x1 - x0 + 2 * MARGIN, h: y1 - y0 + 2 * MARGIN }
  // the same drawing with a label in every gap: what the choice of direction goes by
  const room = vertical ? LBL_H.one + 16 : model.labelMax + 20
  const extra = gaps.reduce((a, g) => a + Math.max(0, room - g), 0)
  const full = vertical ? { w: box.w, h: box.h + extra } : { w: box.w + extra, h: box.h }
  return { vertical, geo, lines, labels, box, full }
}

// ------------------------------------------------------------------ what lights up

function reach(start, nb) {
  const seen = new Set()
  const stack = [start]
  while (stack.length) {
    (nb.get(stack.pop()) || []).forEach((m) => { if (!seen.has(m)) { seen.add(m); stack.push(m) } })
  }
  return seen
}
// a service, what it depends on (all the way up), and what depends on it (all the way down)
function around(model, id) {
  const ups = reach(id, model.up)
  const downs = reach(id, model.down)
  ups.add(id)
  downs.add(id)
  return {
    nodes: new Set([...ups, ...downs]),
    edges: new Set(model.edges.filter((e) => (ups.has(e.from) && ups.has(e.to)) || (downs.has(e.from) && downs.has(e.to))).map((e) => e.key)),
  }
}
// the incident on the card: the services its reports hit, and the forecast chains that start from them
function ofIncident(model, focus) {
  const ids = new Set(focus?.event_ids || [])
  if (!ids.size) return null
  const hit = new Set(model.nodes.filter((n) => n.reports.some((r) => ids.has(r))).map((n) => n.id))
  const nodes = new Set(hit)
  const edges = new Set(model.edges.filter((e) => hit.has(e.from) && hit.has(e.to)).map((e) => e.key))
  model.forecast.forEach((f) => {
    const chain = (f.chain || []).filter((id) => model.byId.has(id))
    if (!hit.has(chain[0]) && !(f.event_ids || []).some((x) => ids.has(x))) return
    chain.forEach((id) => nodes.add(id))
    for (let i = 0; i + 1 < chain.length; i++) edges.add(`${chain[i]}>${chain[i + 1]}`)
  })
  return { nodes, edges, events: ids, none: !hit.size }
}

// ------------------------------------------------------------------ hooks

// widths are measured in the console's font: measure again once it has loaded
function useFontsLoaded() {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const f = document.fonts
    if (!f?.load) return undefined
    let alive = true
    Promise.all([NAME, STAT, RES, CHIP, LBL_BOLD].map((x) => f.load(`${x.weight} ${x.size}px Rubik`).catch(() => null)))
      .then(() => { if (alive) setTick((t) => t + 1) })
    return () => { alive = false }
  }, [])
  return tick
}

// the room the drawing may take: the map area under the panel's header, above the map's own chips
function useRoom(panelRef, bodyRef) {
  const [room, setRoom] = useState(null)
  useLayoutEffect(() => {
    const panel = panelRef.current, body = bodyRef.current, host = panel?.parentElement
    if (!panel || !body || !host) return undefined
    const measure = () => {
      const ps = getComputedStyle(panel), bs = getComputedStyle(body)
      const edge = (parseFloat(ps.getPropertyValue('--dg-top')) || 0) + (parseFloat(ps.getPropertyValue('--dg-bottom')) || 0)
      const chrome = panel.offsetHeight - body.offsetHeight
      const w = body.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight)
      const h = host.clientHeight - edge - chrome - parseFloat(bs.paddingTop) - parseFloat(bs.paddingBottom)
      setRoom((r) => (r && Math.abs(r.w - w) < 0.5 && Math.abs(r.h - h) < 0.5 ? r : { w: Math.max(0, w), h: Math.max(0, h) }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    ro.observe(panel)
    return () => ro.disconnect()
  }, [panelRef, bodyRef])
  return room
}

// ------------------------------------------------------------------ the panel

export default function DependencyGraph({ state, focus, onPick, onClose, compact = false }) {
  const uid = `dg${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const fonts = useFontsLoaded()
  const panelRef = useRef(null)
  const bodyRef = useRef(null)
  const room = useRoom(panelRef, bodyRef)
  const [hover, setHover] = useState(null)
  const [pin, setPin] = useState(null)

  // only what the graph shows: a new state with the same services, forecast and reports keeps the drawing
  const sig = JSON.stringify([
    (state.services || []).map((s) => [s.id, s.name, s.status, s.protected, s.population_served, s.event_ids, s.depends_on, s.serves, s.note]),
    (state.forecast || []).map((f) => [f.service_id, f.chain, f.within_minutes, f.already_likely, f.confidence, f.event_ids, f.text]),
    (state.events || []).map((e) => [e.id, e.title, e.status, e.affected_services]),
  ])
  const model = useMemo(() => buildModel(state, measurer()), [sig, fonts]) // eslint-disable-line react-hooks/exhaustive-deps
  const across = useMemo(() => arrange(model, false), [model])
  const downward = useMemo(() => arrange(model, true), [model])

  // right to left when it fits at a readable size; else top to bottom, whichever is drawn larger. The choice goes by
  // the drawing with room for a label in every gap, so a forecast that comes or goes does not turn the graph around.
  const fit = (b) => (room ? Math.min(room.w / b.w, room.h / b.h, MAX_SCALE) : 0)
  const sAcross = fit(across.full), sDown = fit(downward.full)
  const lay = sAcross >= 0.94 || sAcross * 1.08 >= sDown ? across : downward
  const scale = fit(lay.box)

  const active = [hover, pin].find((id) => id && model.byId.has(id)) || null
  const inc = useMemo(() => ofIncident(model, focus), [model, focus?.id, focus?.event_ids?.join()]) // eslint-disable-line react-hooks/exhaustive-deps
  const lit = active ? around(model, active) : inc && !inc.none ? inc : null
  const dimNode = (id) => !!lit && !lit.nodes.has(id)
  const dimEdge = (key) => !!lit && !lit.edges.has(key)

  const note = active
    ? `מודגש: במה ${model.byId.get(active).name} תלוי, ומה תלוי בו`
    : inc && !inc.none ? 'מודגש: התקרית שבכרטיס ושרשרת התחזית שלה'
      : inc ? 'התקרית שבכרטיס לא פוגעת באף שירות'
        : 'ריחוף או לחיצה על שירות: במה הוא תלוי ומה תלוי בו'

  const pick = (id) => { if (onPick) onPick(id) }
  const chipKey = (id) => (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(id) }
  }
  const nameOf = (id) => model.byId.get(id)?.name || id
  const nodeTip = (n) => [
    n.s.name,
    [n.word, n.res].filter(Boolean).join(' · '),
    servesText(n.s),
    model.up.get(n.id).length ? `תלוי ב: ${model.up.get(n.id).map(nameOf).join(', ')}` : 'לא תלוי בשירות אחר',
    n.fc ? `תחזית ה-ML: ${when(n.fc)}${n.fc.confidence != null ? `, ${sure(n.fc)}` : ''}` : '',
    n.s.note || '',
  ].filter(Boolean).join('\n')

  const textY = (g, n) => {
    const top = g.y0 + PAD.y + ((model.nameLines - n.lines.length) * NAME.lh) / 2
    return {
      name: n.lines.map((_, i) => top + NAME.lh * (i + 0.5)),
      word: top + n.lines.length * NAME.lh + 3 + STAT.lh / 2,
      res: top + n.lines.length * NAME.lh + 3 + STAT.lh + RES.lh / 2,
    }
  }

  return (
    <section ref={panelRef} className={`depgraph glass${compact ? ' depgraph--compact' : ''}`} aria-labelledby={`${uid}-t`}
      onKeyDown={(e) => { if (e.key === 'Escape' && onClose) { e.stopPropagation(); onClose() } }}>
      {compact ? <h3 id={`${uid}-t`} className="sr-only">גרף תלויות</h3> : <header className="depgraph__head">
        <div className="depgraph__titles">
          <div className="depgraph__row">
            <h3 id={`${uid}-t`}>גרף תלויות</h3>
            <span className="depgraph__note">{note}</span>
          </div>
          <p className="depgraph__legend">
            חץ = תלות.
            {' '}<span><i className="dg-sw dg-sw--down" aria-hidden="true" />אדום: מושבת</span>
            {' · '}<span><i className="dg-sw dg-sw--degraded" aria-hidden="true" />כתום: פגוע</span>
            {' · '}<span><i className="dg-sw dg-sw--at_risk" aria-hidden="true" />מקווקו: ה-ML צופה פגיעה</span>
          </p>
        </div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="סגירת גרף התלויות" title="סגירה (Esc)">×</button>
      </header>}

      <div ref={bodyRef} className="depgraph__body" onClick={() => setPin(null)}>
        {!model.nodes.length && <p className="depgraph__empty">אין שירותים בתרחיש הזה</p>}
        {model.nodes.length > 0 && room && (
          <svg className={`dg${lay.vertical ? ' dg--down' : ''}${active ? ' dg--hover' : ''}`} role="group" aria-label="הדיווחים על כל שירות"
            viewBox={`${r1(lay.box.x)} ${r1(lay.box.y)} ${r1(lay.box.w)} ${r1(lay.box.h)}`}
            width={Math.floor(lay.box.w * scale)} height={Math.floor(lay.box.h * scale)}>
            <defs>
              {['n', 'on', 'fc'].map((k) => (
                <marker key={k} id={`${uid}-${k}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9"
                  markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0 0 L10 5 L0 10 z" className={`dg-head dg-head--${k}`} />
                </marker>
              ))}
            </defs>

            <g aria-hidden="true">
              {lay.lines.map(({ e, d }) => {
                const on = !!lit && lit.edges.has(e.key)
                // the dependency as the scenario gives it (state.dependencies): how hard, after how long, how much backup
                const dep = (state.dependencies || []).find((x) => x.from === e.from && x.to === e.to)
                const tip = dep ? `${nameOf(e.to)} תלוי ב${nameOf(e.from)}: ${Math.round((dep.impact ?? 0.8) * 100)}% מהנזק עובר`
                  + `${dep.delay_min ? `, אחרי ${dep.delay_min} דק׳` : ''}${dep.backup_min ? `, גיבוי ל-${dep.backup_min} דק׳` : ''}${dep.note ? `. ${dep.note}` : ''}` : null
                return (
                  <path key={e.key} d={d}
                    className={`dg-edge${e.fc ? ' dg-edge--fc' : ''}${e.extra ? ' dg-edge--extra' : ''}${on ? ' is-on' : ''}${dimEdge(e.key) ? ' is-dim' : ''}`}
                    markerEnd={`url(#${uid}-${e.fc ? 'fc' : on ? 'on' : 'n'})`}>
                    {tip && <title>{tip}</title>}
                  </path>
                )
              })}

              {lay.labels.map((b) => (
                <g key={b.e.key} className={`dg-label${dimEdge(b.e.key) ? ' is-dim' : ''}`}>
                  <title>{b.lb.f.text || `${nameOf(b.e.to)}: ${b.lb.when}`}</title>
                  <rect x={r1(b.x - b.w / 2)} y={r1(b.y - b.h / 2)} width={r1(b.w)} height={r1(b.h)} rx="6" />
                  {lay.vertical ? (
                    <text x={r1(b.x)} y={r1(b.y)}>
                      <tspan className="dg-when">{b.lb.when}</tspan>
                      {b.lb.sure && <tspan className="dg-sure">{` · ${b.lb.sure}`}</tspan>}
                    </text>
                  ) : (
                    <>
                      <text x={r1(b.x)} y={r1(b.y - (b.lb.sure ? LBL.lh / 2 : 0))} className="dg-when">{b.lb.when}</text>
                      {b.lb.sure && <text x={r1(b.x)} y={r1(b.y + LBL.lh / 2)} className="dg-sure">{b.lb.sure}</text>}
                    </>
                  )}
                </g>
              ))}

              {model.nodes.map((n) => {
                const g = lay.geo.get(n.id)
                if (!g) return null
                const y = textY(g, n)
                return (
                  <g key={n.id}
                    className={`dg-node dg-node--${n.kind}${active === n.id ? ' is-active' : ''}${dimNode(n.id) ? ' is-dim' : ''}`}
                    onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)}
                    onClick={(e) => { e.stopPropagation(); setPin((p) => (p === n.id ? null : n.id)) }}>
                    <title>{nodeTip(n)}</title>
                    <rect className="dg-box" x={r1(g.x0)} y={r1(g.y0)} width={W} height={r1(g.y1 - g.y0)} rx="9" />
                    {n.lines.map((t, i) => (
                      <text key={i} className="dg-name" x={r1(g.cx)} y={r1(y.name[i])}
                        style={n.size !== NAME.size ? { fontSize: `${n.size}px` } : undefined}>{t}</text>
                    ))}
                    <text className="dg-word" x={r1(g.cx)} y={r1(y.word)}>{n.word}</text>
                    {n.res && <text className="dg-res" x={r1(g.cx)} y={r1(y.res)}>{n.res}</text>}
                  </g>
                )
              })}
            </g>

            {/* the reports that hit each service: open the report's incident on the card */}
            <g>
              {model.nodes.map((n) => {
                const g = lay.geo.get(n.id)
                if (!g || (!n.chips.length && !n.more)) return null
                const top = g.chipY
                let x = g.cx + n.width / 2                       // right to left, centred under the box
                const dim = dimNode(n.id)
                return (
                  <g key={n.id} className={`dg-chips${dim ? ' is-dim' : ''}`}
                    onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)}>
                    {n.chips.map((c) => {
                      const ev = model.evById.get(c.id)
                      const closed = ev && (ev.status === 'resolved' || ev.status === 'false_alarm')
                      const x1 = x
                      x -= c.w + CHIP.gap
                      return (
                        <g key={c.id} role="button" tabIndex={0}
                          className={`dg-chip${inc?.events.has(c.id) ? ' is-focus' : ''}${closed ? ' is-closed' : ''}`}
                          aria-label={`דיווח ${c.id}${ev ? `: ${ev.title}` : ''}. השירות: ${n.s.name}. פתיחה בכרטיס`}
                          onClick={(e) => { e.stopPropagation(); pick(c.id) }} onKeyDown={chipKey(c.id)}>
                          <title>{`${c.id}${ev ? `: ${ev.title}` : ''}${closed ? ' (סגור)' : ''}\nלחיצה: פתיחה בכרטיס`}</title>
                          <rect x={r1(x1 - c.w)} y={r1(top)} width={r1(c.w)} height={CHIP.h} rx="6" />
                          <text x={r1(x1 - c.w / 2)} y={r1(top + CHIP.h / 2)}>{c.id}</text>
                        </g>
                      )
                    })}
                    {n.more > 0 && (
                      <g className="dg-chip dg-chip--more" aria-hidden="true">
                        <title>{`ועוד: ${n.reports.slice(n.chips.length).join(', ')}`}</title>
                        <rect x={r1(x - n.moreW)} y={r1(top)} width={r1(n.moreW)} height={CHIP.h} rx="6" />
                        <text x={r1(x - n.moreW / 2)} y={r1(top + CHIP.h / 2)}>{`+${n.more}`}</text>
                      </g>
                    )}
                  </g>
                )
              })}
            </g>
          </svg>
        )}
      </div>

      <Description model={model} />
    </section>
  )
}

// the same graph in words, for a screen reader: providers first, then what depends on them, then the forecast
function Description({ model }) {
  if (!model.nodes.length) return null
  const nameOf = (id) => model.byId.get(id)?.name || id
  const ordered = [...model.nodes].sort((a, b) => model.depth.get(a.id) - model.depth.get(b.id))
  const counts = [['down', 'מושבתים'], ['degraded', 'פגועים'], ['at_risk', 'צפויים להיפגע'], ['protected', 'מוגנים']]
    .map(([k, w]) => [model.nodes.filter((n) => n.kind === k).length, k, w]).filter(([c]) => c)
    .map(([c, k, w]) => `${c} ${c === 1 ? WORD[k] || 'מוגן' : w}`)
  return (
    <div className="depgraph__sr">
      <p>{`${model.nodes.length} שירותים${counts.length ? `: ${counts.join(', ')}` : ', כולם תקינים'}. כל שירות, ובמה הוא תלוי:`}</p>
      <ul>
        {ordered.map((n) => (
          <li key={n.id}>
            {`${n.s.name}: ${n.word}${n.res ? `, ${n.res}` : ''}. `}
            {servesText(n.s) ? `${servesText(n.s)}. ` : ''}
            {model.up.get(n.id).length ? `תלוי ב: ${model.up.get(n.id).map(nameOf).join(', ')}. ` : 'לא תלוי בשירות אחר. '}
            {n.reports.length ? `דיווחים: ${n.reports.join(', ')}.` : ''}
          </li>
        ))}
      </ul>
      {model.forecast.length > 0 && (
        <>
          <p>מה ה-ML צופה שייפגע:</p>
          <ul>
            {model.forecast.map((f) => (
              <li key={f.service_id}>
                {`${f.text || `${f.service_name || nameOf(f.service_id)}: ${when(f)}`}${f.confidence != null ? ` (${sure(f)})` : ''}`}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
