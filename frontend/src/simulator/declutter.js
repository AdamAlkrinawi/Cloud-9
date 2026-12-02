// Labels in the 3D view never pile up (missile salvo). A few times a second the labels on screen are
// placed one by one, the most important first; a label that would overlap one already placed, or a HUD
// panel, or is not wholly on screen, is faded out. During the salvo only a few neighbourhood names are kept,
// and only a few threat labels ("T5 · צפי פגיעה ... · יירוט") at a time.
// The earthquake does not use this: its labels stay as they were.
import * as THREE from 'three'

const v = new THREE.Vector3()
const vp = new THREE.Matrix4()
const HUD = '.hud-top .brand, .hud-top .top-left, .clock, .log, .mpanel, .bar, .redalert, .toast.on'

export class Declutter {
  constructor(world, root) {
    this.world = world
    this.root = root
    this.sizes = new Map() // element -> [w, h]
    this.hidden = new Set()
    this.shown = new Set()
    this.frame = 0
  }

  // how much a label matters (higher first); -1: not now
  _prio(el, salvo) {
    const c = el.classList
    // what the system knows (statemarks.js, inside the dashboard): above everything; quiet sites and free units give way
    if (c.contains('s3') || c.contains('s3c-at')) return 200
    if (c.contains('s3u')) return c.contains('is-busy') ? 130 : 66
    if (c.contains('s3s')) return c.contains('is-quiet') ? 44 : 125
    if (c.contains('s3l')) return 95
    if (c.contains('mlabel')) return c.contains('leak') ? 110 : c.contains('uxo') ? 105 : 100
    if (c.contains('unit')) return 96
    if (c.contains('mk')) return (c.contains('fresh') ? 90 : 60) + ({ critical: 8, high: 5, medium: 2 }[el.dataset.level] || 0)
    if (c.contains('zone-label')) return 92
    if (c.contains('power-label')) return 88
    if (c.contains('battery-label')) return 72
    if (c.contains('place')) {
      if (c.contains('hidden')) return -1
      if (salvo) return c.contains('district') ? 20 : -1
      if (c.contains('district')) return 34
      if (c.contains('major')) return 30
      if (c.contains('landmark')) return 18
      return 12
    }
    return 50
  }

  update({ salvo = false, maxPlaces = 6, maxThreats = 4 } = {}) {
    const world = this.world
    const cam = world.camera
    const W = world.renderer.domElement.clientWidth, H = world.renderer.domElement.clientHeight
    if (!W || !H) return
    this.frame++
    // what is on screen
    const items = []
    world.scene.traverseVisible((o) => {
      if (!o.isCSS2DObject) return
      const el = o.element
      if (el.style.display === 'none') return
      const prio = this._prio(el, salvo)
      v.setFromMatrixPosition(o.matrixWorld)
      items.push({ o, el, prio: prio < 0 ? prio : prio + (this.shown.has(el) ? 4 : 0), wx: v.x, wy: v.y, wz: v.z })
    })
    // sizes, every pass (a label's text changes, e.g. a battery's rounds): read together, then written
    // together, so it is one layout at most (about 0.1 ms for 50 labels)
    const remeasure = this.frame % 5 === 1
    for (const it of items) {
      const w = it.el.offsetWidth, h = it.el.offsetHeight
      if (w && h) this.sizes.set(it.el, [w, h])
    }
    const placed = []
    if (remeasure || !this.hud) {
      this.hud = [...this.root.querySelectorAll(HUD)].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height)
    }
    for (const r of this.hud) placed.push([r.left, r.top, r.right, r.bottom])
    vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    items.sort((a, b) => b.prio - a.prio)
    const show = new Set()
    let places = 0, threats = 0
    const pad = 7
    for (const it of items) {
      if (it.prio < 0) continue
      const cl = it.el.classList
      // an incident's badge and the ML's callout are never faded: they are placed first, and the rest keep off them
      const keep = cl.contains('s3') || cl.contains('s3c-at')
      const isPlace = cl.contains('place')
      // a threat's predicted impact ("T5 · ... · יירוט"): a few at a time; a leak or a dud always counts
      const isThreat = cl.contains('mlabel') && !cl.contains('leak') && !cl.contains('uxo')
      if (salvo && isPlace && places >= maxPlaces) continue
      if (isThreat && threats >= maxThreats) continue
      const sz = this.sizes.get(it.el)
      if (keep) show.add(it.el)
      if (!sz) continue
      v.set(it.wx, it.wy, it.wz).applyMatrix4(vp)
      if (v.z < -1 || v.z > 1) continue
      const px = (v.x * 0.5 + 0.5) * W, py = (-v.y * 0.5 + 0.5) * H
      const x0 = px - it.o.center.x * sz[0], y0 = py - it.o.center.y * sz[1]
      const box = [x0 - pad, y0 - pad, x0 + sz[0] + pad, y0 + sz[1] + pad]
      // not wholly on screen, with a margin for the camera moving until the next pass: leave it out
      // (a label cut by the window edge is worse than none)
      const m = 10
      if (!keep && (x0 < m || y0 < m || x0 + sz[0] > W - m || y0 + sz[1] > H - m)) continue
      if (!keep && placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue
      placed.push(box)
      show.add(it.el)
      if (isPlace) places++
      if (isThreat) threats++
    }
    // apply: fade out what is not shown, back in what is
    for (const it of items) {
      const hide = !show.has(it.el)
      if (hide !== this.hidden.has(it.el)) {
        it.el.classList.toggle('dc-hide', hide)
        if (hide) this.hidden.add(it.el)
        else this.hidden.delete(it.el)
      }
    }
    this.shown = show
    // forget elements that left the scene
    if (this.frame % 50 === 0) {
      for (const el of this.sizes.keys()) if (!el.isConnected) this.sizes.delete(el)
      for (const el of this.hidden) if (!el.isConnected) this.hidden.delete(el)
    }
  }

  // every label back as it was
  clear() {
    for (const el of this.hidden) el.classList.remove('dc-hide')
    this.hidden.clear()
    this.shown = new Set()
  }
}
