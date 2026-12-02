// The earthquake: a seismic wave front sweeps the city from the east, buildings sway with a
// decaying amplitude, the camera shakes, dust is kicked up, windows flicker, haze thickens.
import * as THREE from 'three'
import { shared, quakeU } from './materials.js'
import { clamp } from './geo.js'

const V = 3000 // visual wave speed, m/s
const R0 = 11000 // the front starts just beyond the eastern edge of the city

export class Quake {
  constructor({ world, fx, sound, traffic, epicenter }) {
    Object.assign(this, { world, fx, sound, traffic })
    this.E = new THREE.Vector2(epicenter.x, epicenter.z)
    this.active = false
    this.t = 0
    this.dust = 0
    this.seis = new Float32Array(600)
    this.seisHead = 0
    // buildings sorted by distance to the epicentre, for dust along the wave front
    const b = world.city.buildings.map((x) => ({ x: x.cx, z: x.cz, h: x.h, d: Math.hypot(x.cx - this.E.x, x.cz - this.E.y) }))
    this.byDist = b.sort((p, q) => p.d - q.d)
    this._ring()
  }

  _ring() {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uR: { value: 0 }, uA: { value: 0 }, uE: { value: this.E } },
      vertexShader: 'varying vec2 vXZ; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vXZ = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `
        uniform float uR; uniform float uA; uniform vec2 uE; varying vec2 vXZ;
        void main(){
          float x = distance(vXZ, uE) - uR;
          float lead = exp(-pow(x / 38.0, 2.0));
          float trail = x < 0.0 ? exp(x / 650.0) * (0.55 + 0.45 * sin(x * 0.04)) : 0.0;
          float a = (lead * 0.78 + trail * 0.2) * uA;
          vec3 col = mix(vec3(0.86, 0.76, 0.6), vec3(1.0, 0.9, 0.72) * 1.9, lead);
          gl_FragColor = vec4(col, a);
        }`,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -40,
    })
    const m = new THREE.Mesh(new THREE.PlaneGeometry(14000, 12000).rotateX(-Math.PI / 2), mat)
    m.position.set(500, 0.8, 0)
    m.visible = false
    m.renderOrder = 1
    this.world.scene.add(m)
    this.ringMesh = m
  }

  start() {
    this.active = true
    this.t = 0
    this.ringMesh.visible = true
    this.stoppedTraffic = false
    this.alarms = false
    setTimeout(() => this.sound.rumble(10), 350)
  }

  reset() {
    this.active = false
    this.t = 0
    this.dust = 0
    this.ringMesh.visible = false
    this.world.shake = 0
    this.world.setHaze(1)
    shared.uGlobalPower.value = 1
    quakeU.uQT.value = -1
    this.seis.fill(0)
  }

  // shaking envelope 0..1 at a place, t seconds after the quake started
  env(x, z, t = this.t) {
    const tau = t - (Math.hypot(x - this.E.x, z - this.E.y) - R0) / V
    if (tau <= 0) return 0
    return (1 - Math.exp(-tau * 5)) * Math.exp(-tau * 0.36)
  }

  get front() { return R0 + V * this.t }

  update(dt) {
    // seismograph trace (centre of the city) keeps scrolling even when idle
    const amp = this.active ? this.env(0, 0) + this._p(0, 0) : 0
    const noise = Math.sin(this.t * 31) * 0.6 + Math.sin(this.t * 47 + 1) * 0.4
    const sample = amp * noise * (0.7 + Math.random() * 0.3) + (Math.random() - 0.5) * 0.02
    this.seis[this.seisHead] = sample
    this.seisHead = (this.seisHead + 1) % this.seis.length
    if (!this.active) {
      // the dust in the air settles after the shaking
      if (this.dust > 0) { this.dust = Math.max(0, this.dust - dt / 60); this.world.setHaze(1 + this.dust * 0.55) }
      return
    }
    this.t += dt
    const t = this.t
    const w = this.world
    const tg = w.controls.target
    w.shake = clamp(this.env(tg.x, tg.z) * 1.15 + this._p(tg.x, tg.z) * 0.5, 0, 1.2)
    quakeU.uQT.value = t // buildings sway in the vertex shader (materials.js)
    // wave ring
    const R = this.front
    this.ringMesh.material.uniforms.uR.value = R
    this.ringMesh.material.uniforms.uA.value = clamp(1.4 - (t - 2.6) * 0.5, 0, 1) * clamp(t * 3, 0, 1)
    // dust along the front
    if (R < 18500) {
      for (let k = 0; k < 7; k++) {
        const b = this._nearFront(R)
        if (b) this.fx.dustPuff(b.x + (Math.random() - 0.5) * 20, b.z + (Math.random() - 0.5) * 20, 0.8 + b.h / 40)
      }
    }
    // dust near the camera target while shaking hard
    const e = this.env(tg.x, tg.z)
    if (e > 0.25 && Math.random() < e * 0.9) {
      const r = Math.min(700, w.camera.position.distanceTo(tg) * 0.5)
      this.fx.dustPuff(tg.x + (Math.random() - 0.5) * r, tg.z + (Math.random() - 0.5) * r, 0.9)
    }
    this.dust = Math.min(1, this.dust + e * dt * 0.35)
    if (t > 12) this.dust = Math.max(0, this.dust - dt / 60)
    w.setHaze(1 + this.dust * 0.55)
    // windows flicker
    shared.uGlobalPower.value = e > 0.05 && Math.random() < e * 0.6 ? 0.15 + Math.random() * 0.4 : 1
    if (!this.stoppedTraffic && this.env(0, 0) > 0.1) { this.stoppedTraffic = true; this.traffic.stopAll() }
    if (!this.alarms && t > 4) { this.alarms = true; this.sound.carAlarms(0.2) }
    if (t > 7) this.ringMesh.visible = false
    if (t > 16) { this.active = false; w.shake = 0; shared.uGlobalPower.value = 1; quakeU.uQT.value = -1 }
  }

  // weak P-wave tremor that arrives before the main shaking
  _p(x, z) {
    const tau = this.t - (Math.hypot(x - this.E.x, z - this.E.y) - R0) / (V * 1.7) + 0.6
    if (tau <= 0) return 0
    return 0.18 * (1 - Math.exp(-tau * 3)) * Math.exp(-tau * 0.8)
  }

  _nearFront(R) {
    const a = this.byDist
    let lo = 0, hi = a.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].d < R - 60) lo = m + 1; else hi = m }
    let hi2 = lo
    while (hi2 < a.length && a[hi2].d < R + 60) hi2++
    if (hi2 <= lo) return null
    return a[lo + Math.floor(Math.random() * (hi2 - lo))]
  }

  // samples for the HUD seismograph (oldest first)
  trace() {
    const n = this.seis.length, out = new Float32Array(n)
    for (let i = 0; i < n; i++) out[i] = this.seis[(this.seisHead + i) % n]
    return out
  }
}
