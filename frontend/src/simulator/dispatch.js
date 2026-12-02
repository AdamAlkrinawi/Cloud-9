// Decision -> action: when the commander approves a task in the dashboard and a resource is
// assigned (state.tasks[].resource_id), that resource's vehicle drives there along the roads.
// Nothing moves without an approved task.
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { Vehicle, VEHICLE, routeRibbon } from './vehicles.js'
import { toLocal, clamp } from './geo.js'
import { SCENARIO_ID } from './reports.js'

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

export class Dispatch {
  constructor({ world, scenes, sound, note, focus, stations, follow = false }) {
    Object.assign(this, { world, scenes, sound, note, focus })
    // inside the dashboard a unit's vehicle does not drive a trip of its own: it goes where the unit's tracker reports
    // (resources[].position, drawn by statemarks.js), so the 3D world and the dashboard's map show one and the same unit
    this.followTracker = follow
    this.scenarioId = SCENARIO_ID // the scenario the simulator plays (main.js switches it with the picker)
    this.resolver = null // who clears a site when its task is done (default: the earthquake scenes)
    this.net = world.net
    this.scene = world.scene
    this.units = new Map()
    this.noted = new Set()
    this.timers = []
    for (const s of stations) {
      if (!VEHICLE[s.type]) continue
      const v = new Vehicle(s.type, this.scene)
      const home = this.net.parkingPose(s.x, s.z)
      v.setPose(home.x, home.z, home.heading)
      this.units.set(s.id, { id: s.id, type: s.type, name: s.name || s.id, v, home, taskId: null, state: 'home' })
    }
  }

  reset() {
    for (const u of this.units.values()) this._home(u, true)
    this.noted.clear()
    this.timers = []
  }

  onState(state) {
    if (!state || state.scenario_id !== this.scenarioId) return
    const res = Object.fromEntries((state.resources || []).map((r) => [r.id, r]))
    const evs = Object.fromEntries((state.events || []).map((e) => [e.id, e]))
    const svc = Object.fromEntries((state.services || []).map((s) => [s.id, s]))
    const active = new Map()
    for (const t of state.tasks || []) if (t.resource_id && t.status !== 'cancelled') active.set(t.resource_id, t)
    for (const [rid, task] of active) {
      const u = this.units.get(rid)
      if (!u) {
        if (!this.noted.has(task.id + rid)) {
          this.noted.add(task.id + rid)
          this.note(`✔ משימה ${task.id} אושרה: ${task.title} — ${res[rid]?.name || rid} (בלי מיקום על המפה)`, 'task')
        }
        continue
      }
      if (res[rid]?.name) u.name = res[rid].name
      if (u.taskId !== task.id) this._go(u, task, evs, svc)
      if (task.status === 'done' && !u.resolved) {
        u.resolved = true
        ;(this.resolver || this.scenes).resolve({ eventIds: task.event_ids || [], serviceId: task.action?.service_id, resourceType: u.type })
        this.note(`✓ משימה ${task.id} הושלמה: ${task.title}`, 'done')
        if (res[rid]?.status === 'available') this.timers.push({ left: 9, fn: () => { if (u.taskId === task.id) this._home(u, false) } })
      }
    }
    for (const u of this.units.values()) if (u.taskId && !active.has(u.id)) this._home(u, !state.tasks?.length)
  }

  _dest(task, evs, svc) {
    const sid = task.action?.service_id
    if (sid && svc[sid]?.location) return { ...toLocal(svc[sid].location), what: svc[sid].name }
    for (const id of task.event_ids || []) {
      const e = evs[id]
      if (e?.location) return { ...toLocal(e.location), what: id }
    }
    return null
  }

  _go(u, task, evs, svc) {
    this._clearTrip(u)
    u.taskId = task.id
    u.resolved = false
    const d = this._dest(task, evs, svc)
    if (!d) {
      this.note(`✔ משימה ${task.id} אושרה: ${task.title} — ${u.name} (ליעד אין מיקום פיזי)`, 'task')
      return
    }
    if (this.followTracker) {
      const spec = VEHICLE[u.type]
      u.v.lights = true
      u.state = 'enroute'
      u.siren = this.sound.siren(u.type === 'security_patrol' ? 'yelp' : 'wail')
      this.note(`${spec.icon} ${u.name} יוצא אל ${d.what} · משימה ${task.id}`, 'go')
      return
    }
    const from = { x: u.v.group.position.x, z: u.v.group.position.z }
    // park behind vehicles that are already at the scene
    let path = null
    for (let k = 0; k < 6; k++) {
      path = this.net.route(from, d, { stopShort: 7 + k * 11 })
      if (!path) break
      const end = path.pts[path.pts.length - 1]
      if (!this._occupied(end.x, end.y, u)) break
    }
    if (!path) { this.note(`משימה ${task.id}: אין דרך פתוחה אל היעד`, 'warn'); return }
    const spec = VEHICLE[u.type]
    // the demo compresses the drive into ~15-25 s; the ETA shown is for a real 50 km/h drive
    const vmax = clamp(path.length / 11, 22, 160)
    const etaMin = Math.max(1, Math.round(path.length / (50 / 3.6) / 60))
    u.v.lights = true
    u.state = 'enroute'
    u.ribbon = routeRibbon(path, spec.route)
    this.scene.add(u.ribbon)
    u.siren = this.sound.siren(u.type === 'security_patrol' ? 'yelp' : 'wail')
    const el = document.createElement('div')
    el.className = 'unit'
    const target = task.action?.service_id && d.what ? d.what : (task.event_ids || [])[0] || d.what
    el.innerHTML = `<span class="u-ic">${spec.icon}</span><span class="u-n">${esc(u.name)}</span><span class="u-to">→ ${esc(target)}</span><span class="u-eta">~${etaMin} דק׳</span>`
    u.label = new CSS2DObject(el)
    u.label.position.set(0, 16, 0)
    u.label.center.set(0.5, 1)
    u.v.group.add(u.label)
    const ids = (task.event_ids || []).join(', ')
    const toText = task.action?.service_id && d.what ? `${d.what}${ids ? ` (${ids})` : ''}` : ids || d.what
    this.note(`${spec.icon} ${u.name} יוצא אל ${toText} · משימה ${task.id} · כ-${etaMin} דק׳ נסיעה`, 'go')
    this.focus?.(path)
    u.v.drive(path, {
      vmax,
      onArrive: () => {
        u.state = 'onscene'
        u.siren?.stop(); u.siren = null
        el.querySelector('.u-eta').textContent = 'במקום'
        el.classList.add('arrived')
        this._fadeRibbon(u)
        this.note(`${spec.icon} ${u.name} הגיע אל ${target}`, 'arrive')
      },
    })
  }

  _occupied(x, z, self) {
    const near = (v) => {
      const p = v.path ? v.path.pts[v.path.pts.length - 1] : null
      const px = p ? p.x : v.group.position.x, pz = p ? p.y : v.group.position.z
      return Math.hypot(px - x, pz - z) < 8
    }
    for (const v of this.scenes.vehicles) if (near(v)) return true
    for (const o of this.units.values()) if (o !== self && o.taskId && near(o.v)) return true
    return false
  }

  _fadeRibbon(u) {
    const r = u.ribbon
    if (!r) return
    let a = r.material.opacity
    const tick = () => {
      a -= 0.03
      if (a <= 0 || u.ribbon !== r) { this.scene.remove(r); r.geometry.dispose(); r.material.dispose(); if (u.ribbon === r) u.ribbon = null; return }
      r.material.opacity = a
      requestAnimationFrame(tick)
    }
    tick()
  }

  _clearTrip(u) {
    u.siren?.stop(); u.siren = null
    if (u.ribbon) { this.scene.remove(u.ribbon); u.ribbon = null }
    if (u.label) { u.v.group.remove(u.label); u.label.element.remove(); u.label = null }
  }

  // a unit's tracker reported a position (inside the dashboard): its vehicle is there, facing the way it moves
  follow(id, x, z, heading, phase) {
    const u = this.units.get(id)
    if (!u || !this.followTracker) return
    u.v.setPose(x, z, heading)
    if ((phase === 'arrived' || phase === 'on_scene' || phase === 'idle') && u.siren) { u.siren.stop(); u.siren = null }
  }

  _home(u, instant) {
    this._clearTrip(u)
    u.taskId = null
    u.resolved = false
    u.v.lights = false
    if (instant) { u.v.setPose(u.home.x, u.home.z, u.home.heading); u.state = 'home'; return }
    if (this.followTracker) { u.state = 'home'; return }      // its tracker brings it back
    const path = this.net.route({ x: u.v.group.position.x, z: u.v.group.position.z }, { x: u.home.x, z: u.home.z })
    if (!path) { u.v.setPose(u.home.x, u.home.z, u.home.heading); return }
    u.state = 'returning'
    u.v.drive(path, { vmax: clamp(path.length / 18, 18, 90), onArrive: () => { u.state = 'home'; u.v.group.rotation.y = u.home.heading } })
  }

  update(dt, t, camera) {
    for (const tm of this.timers) if ((tm.left -= dt) <= 0) tm.fn()
    this.timers = this.timers.filter((tm) => tm.left > 0)
    for (const u of this.units.values()) {
      u.v.update(dt, t)
      if (u.siren) {
        const d = camera.position.distanceTo(u.v.group.position)
        u.siren.setLevel(clamp(1.2 - d / 2600, 0.12, 1))
      }
      if (u.ribbon && u.state === 'enroute') u.ribbon.material.opacity = 0.42 + 0.18 * Math.sin(t * 5)
    }
  }
}

