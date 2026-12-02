// Smooth unit movement between the positions a unit's tracker reported (display only, like a GPS fleet map).
//
// A unit is drawn where its tracker last reported it (resources[].position: lat, lng, and ms = when the server got
// it). When a new fix comes in, the marker moves from where it is shown to that fix at a steady speed, along the
// streets of the unit's route when the route is known (tasks[].field.route), in a straight line otherwise, and it
// takes about the time between the last two fixes, so it arrives about when the next fix is due.
//
// What it never does: go past the newest fix. Every point it shows lies on the way between two positions the unit
// reported (or between its base and its first fix), so nothing is invented: no fix, no movement. The price is a lag
// of at most one reporting interval (about a second). A jump (a reset, a new world, a unit far away) is drawn as a
// jump, and with prefers-reduced-motion every fix is a jump.

const MIN_MS = 250
const MAX_MS = 2500
const FIRST_MS = 900           // base to first fix: no interval known yet
const JUMP_M = 2000            // farther than this between the shown point and the fix: no animation
const ON_ROUTE_M = 35          // a point farther than this from the route is not on it: straight line

const RAD = Math.PI / 180

// metres between two [lat, lng] points (equirectangular: exact enough inside a city)
export function metres(a, b) {
  const k = Math.cos(((a[0] + b[0]) / 2) * RAD)
  return Math.hypot((b[1] - a[1]) * k, b[0] - a[0]) * 111320
}

// where a point is on a route: segment i (route[i] -> route[i + 1]), fraction t along it, and its distance d in metres
export function locate(route, p) {
  if (!route || route.length < 2) return null
  const k = Math.cos(p[0] * RAD)
  let best = null
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1]
    const ax = (a[1] - p[1]) * k, ay = a[0] - p[0]
    const dx = (b[1] - a[1]) * k, dy = b[0] - a[0]
    const len2 = dx * dx + dy * dy
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
    const d = Math.hypot(ax + dx * t, ay + dy * t) * 111320
    if (!best || d < best.d) best = { i, t, d }
  }
  return best
}

const later = (A, B) => B.i > A.i || (B.i === A.i && B.t >= A.t)

// the streets between two points on a route, both included; null when either is off the route or the second is behind
export function between(route, a, b) {
  const A = locate(route, a), B = locate(route, b)
  if (!A || !B || A.d > ON_ROUTE_M || B.d > ON_ROUTE_M || !later(A, B)) return null
  const path = [a]
  for (let n = A.i + 1; n <= B.i; n++) path.push(route[n])
  path.push(b)
  return path
}

// what is left of a route from a point on it (the dashed line ahead of a unit on its way)
export function ahead(route, p) {
  const A = locate(route, p)
  if (!A || A.d > ON_ROUTE_M) return route ? [p, ...route.slice(1)] : []
  return [p, ...route.slice(A.i + 1)]
}

// the point at fraction k (0..1) of a path's length
export function pointAlong(path, k) {
  if (path.length === 1 || k <= 0) return path[0]
  if (k >= 1) return path[path.length - 1]
  const legs = []
  let total = 0
  for (let i = 0; i < path.length - 1; i++) { const m = metres(path[i], path[i + 1]); legs.push(m); total += m }
  if (!total) return path[path.length - 1]
  let left = k * total
  for (let i = 0; i < legs.length; i++) {
    if (left <= legs[i]) {
      const f = legs[i] ? left / legs[i] : 1
      const a = path[i], b = path[i + 1]
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
    }
    left -= legs[i]
  }
  return path[path.length - 1]
}

// One unit's marker. place() puts it somewhere with no movement (its base); to() takes a new fix.
// onFrame(point) is called with every point drawn, for the line of the route ahead.
export class Glider {
  constructor(marker, onFrame) {
    this.m = marker
    this.onFrame = onFrame
    this.fix = null              // the newest fix taken: {lat, lng, ms}
    this.target = null           // [lat, lng] the marker is moving to (the newest fix)
    this.raf = 0
  }

  shown() {
    const ll = this.m.getLatLng()
    return ll && !(ll.lat === 0 && ll.lng === 0) ? [ll.lat, ll.lng] : null
  }

  place(at) {
    this.stop()
    this.fix = null
    this.target = at
    this.m.setLatLng(at)
    this.onFrame?.(at)
  }

  to(fix, route, reduced) {
    const prev = this.fix
    const target = [fix.lat, fix.lng]
    this.fix = fix
    const from = this.shown()
    if (reduced || !from || metres(from, target) > JUMP_M) { this.place(target); this.fix = fix; return }
    // still on its way to the previous fix: through it, so the path stays between reported points
    const via = this.raf && this.target ? this.target : null
    let path = route ? between(route, from, target) : null
    if (!path) path = via && metres(via, from) > 1 ? [from, via, target] : [from, target]
    const gap = prev && fix.ms && prev.ms ? fix.ms - prev.ms : FIRST_MS
    this.run(path, Math.max(MIN_MS, Math.min(MAX_MS, gap)))
    this.target = target
  }

  run(path, ms) {
    this.stop()
    const t0 = performance.now()
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms)
      const p = pointAlong(path, k)
      this.m.setLatLng(p)
      this.onFrame?.(p)
      this.raf = k < 1 ? requestAnimationFrame(step) : 0
    }
    this.raf = requestAnimationFrame(step)
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }
}
