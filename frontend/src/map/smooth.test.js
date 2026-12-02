// The smooth unit movement (smooth.js): between two reported fixes the marker follows the route, and it never
// shows a point past the newest fix.   cd frontend && npx vitest run src/map
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Glider, ahead, between, locate, metres, pointAlong } from './smooth'

// a street in Beer Sheva going east, then north (lat, lng)
const ROUTE = [[31.25, 34.79], [31.25, 34.792], [31.25, 34.794], [31.252, 34.794], [31.254, 34.794]]
// where a point is along the route, in metres from its start (for "not past")
const along = (p) => {
  const at = locate(ROUTE, p)
  let m = 0
  for (let i = 0; i < at.i; i++) m += metres(ROUTE[i], ROUTE[i + 1])
  return m + at.t * metres(ROUTE[at.i], ROUTE[at.i + 1])
}

describe('the route between two fixes', () => {
  it('follows the streets, both ends included', () => {
    const a = [31.25, 34.791], b = [31.251, 34.794]
    expect(between(ROUTE, a, b)).toEqual([a, ROUTE[1], ROUTE[2], b])
  })
  it('is not used backwards or off the route', () => {
    expect(between(ROUTE, [31.251, 34.794], [31.25, 34.791])).toBeNull()
    expect(between(ROUTE, [31.25, 34.791], [31.26, 34.80])).toBeNull()
  })
  it('the line ahead starts at the unit', () => {
    expect(ahead(ROUTE, [31.25, 34.793])).toEqual([[31.25, 34.793], ROUTE[2], ROUTE[3], ROUTE[4]])
  })
  it('a point along a path never goes past its end', () => {
    const path = [[31.25, 34.79], [31.25, 34.792]]
    expect(pointAlong(path, 0.5)[1]).toBeCloseTo(34.791, 6)
    expect(pointAlong(path, 1.7)).toEqual(path[1])
  })
})

describe('the glider', () => {
  let frames = [], now = 0
  const run = (until) => { while (frames.length && now < until) { now += 16; const f = frames.shift(); f(now) } }
  vi.stubGlobal('requestAnimationFrame', (f) => { frames.push(f); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  afterEach(() => { frames = []; now = 0 })

  const marker = () => {
    const drawn = []
    return { drawn, ll: null, getLatLng() { return this.ll && { lat: this.ll[0], lng: this.ll[1] } }, setLatLng(p) { this.ll = p; drawn.push(p) } }
  }

  it('moves along the route between fixes and never shows a point past the newest one', () => {
    const m = marker()
    const g = new Glider(m)
    g.place(ROUTE[0])                                            // at its base, the start of the route
    const fixes = [[31.25, 34.7915], [31.25, 34.7935], [31.2515, 34.794], [31.2535, 34.794]]
    let newest = 0
    fixes.forEach((p, n) => {
      g.to({ lat: p[0], lng: p[1], ms: 1000 * (n + 1) }, ROUTE, false)
      newest = along(p)
      run(now + (n === 1 ? 400 : 1100))                            // the second fix comes before the move to it ends
      m.drawn.forEach((q) => {
        expect(locate(ROUTE, q).d).toBeLessThan(1)               // on the streets of the route
        expect(along(q)).toBeLessThanOrEqual(newest + 0.5)       // never past the newest fix
      })
    })
    run(now + 2000)
    expect(m.ll).toEqual(fixes[3])                               // and it gets there
    const steps = m.drawn.map(along)
    expect(steps.every((d, i) => i === 0 || d >= steps[i - 1] - 0.5)).toBe(true)   // always forward
    expect(m.drawn.length).toBeGreaterThan(fixes.length * 10)    // many frames, not one jump per fix
  })

  it('jumps instead of gliding when asked for no motion, or when the fix is far away', () => {
    const m = marker()
    const g = new Glider(m)
    g.place(ROUTE[0])
    g.to({ lat: 31.25, lng: 34.7915, ms: 1000 }, ROUTE, true)
    expect(frames.length).toBe(0)
    expect(m.ll).toEqual([31.25, 34.7915])
    g.to({ lat: 31.30, lng: 34.85, ms: 2000 }, null, false)       // 7 km away: a new world, not a drive
    expect(frames.length).toBe(0)
    expect(m.ll).toEqual([31.30, 34.85])
  })
})
