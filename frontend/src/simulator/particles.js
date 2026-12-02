// Billboard particles (instanced quads, CPU simulated): dust, smoke, fire, sparks, gas.
// Fire and sparks use HDR colours (> 1) so only they reach the bloom threshold.
import * as THREE from 'three'
import { softSprite, smokeSprite } from './textures.js'

const VERT = /* glsl */ `
attribute vec3 iPos;
attribute float iSize;
attribute vec4 iColor;
attribute float iRot;
varying vec2 vUv;
varying vec4 vColor;
varying float vFogDepth;
void main() {
  vUv = position.xy + 0.5;
  vColor = iColor;
#ifndef ADDITIVE
  vColor.rgb *= 0.72 + 0.5 * ( position.y + 0.5 );
#endif
  vec4 mvPosition = modelViewMatrix * vec4( iPos, 1.0 );
  float c = cos( iRot ), s = sin( iRot );
  mvPosition.xy += mat2( c, s, -s, c ) * position.xy * iSize;
  gl_Position = projectionMatrix * mvPosition;
  vFogDepth = -mvPosition.z;
}`

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec3 fogColor;
uniform float fogDensity;
varying vec2 vUv;
varying vec4 vColor;
varying float vFogDepth;
void main() {
  vec4 t = texture2D( map, vUv );
  gl_FragColor = vec4( vColor.rgb * t.rgb, vColor.a * t.a );
  float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
#ifdef ADDITIVE
  gl_FragColor.rgb *= gl_FragColor.a * ( 1.0 - fogFactor );
#else
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
}`

export class Particles {
  constructor(max, { additive = false, map, fog }) {
    this.max = max
    this.n = 0
    const g = new THREE.InstancedBufferGeometry()
    const quad = new THREE.PlaneGeometry(1, 1)
    g.index = quad.index
    g.setAttribute('position', quad.attributes.position)
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage)
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
    this.aRot = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('iPos', this.aPos)
    g.setAttribute('iSize', this.aSize)
    g.setAttribute('iColor', this.aCol)
    g.setAttribute('iRot', this.aRot)
    g.instanceCount = 0
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { map: { value: map }, fogColor: fog.color, fogDensity: fog.density },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      defines: additive ? { ADDITIVE: '' } : {},
    })
    this.mesh = new THREE.Mesh(g, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = additive ? 3 : 2
    // simulation state
    const F = (k) => new Float32Array(max * k)
    this.p = F(3); this.v = F(3); this.age = F(1); this.life = F(1)
    this.s0 = F(1); this.s1 = F(1); this.c0 = F(4); this.c1 = F(4)
    this.drag = F(1); this.grav = F(1); this.rot = F(1); this.rv = F(1); this.turb = F(1)
  }

  spawn(o) {
    if (this.n >= this.max) return
    const i = this.n++
    this.p.set([o.x, o.y, o.z], i * 3)
    this.v.set([o.vx || 0, o.vy || 0, o.vz || 0], i * 3)
    this.age[i] = 0
    this.life[i] = o.life
    this.s0[i] = o.s0; this.s1[i] = o.s1 ?? o.s0
    this.c0.set(o.c0, i * 4); this.c1.set(o.c1 || o.c0, i * 4)
    this.drag[i] = o.drag ?? 0.5
    this.grav[i] = o.grav ?? 0
    this.rot[i] = o.rot ?? Math.random() * 6.28
    this.rv[i] = o.rv ?? (Math.random() - 0.5) * 0.6
    this.turb[i] = o.turb ?? 0
  }

  clear() { this.n = 0; this.mesh.geometry.instanceCount = 0 }

  update(dt, t, wind) {
    const { p, v, age, life } = this
    let n = this.n
    for (let i = 0; i < n; i++) {
      age[i] += dt
      if (age[i] >= life[i]) {
        // swap with the last live particle
        n--
        if (i !== n) this._move(n, i)
        i--
        continue
      }
      const i3 = i * 3
      const k = Math.exp(-this.drag[i] * dt)
      const tb = this.turb[i]
      v[i3] = v[i3] * k + (wind.x + (tb ? Math.sin(p[i3 + 1] * 0.21 + t * 2.1 + i) * tb : 0)) * (1 - k)
      v[i3 + 2] = v[i3 + 2] * k + (wind.z + (tb ? Math.cos(p[i3] * 0.17 + t * 1.7 + i) * tb : 0)) * (1 - k)
      v[i3 + 1] = v[i3 + 1] * (this.grav[i] < 0 ? 1 : k) + this.grav[i] * dt
      p[i3] += v[i3] * dt
      p[i3 + 1] += v[i3 + 1] * dt
      p[i3 + 2] += v[i3 + 2] * dt
      if (p[i3 + 1] < 0.2 && this.grav[i] < 0) { p[i3 + 1] = 0.2; v[i3 + 1] *= -0.3; v[i3] *= 0.6; v[i3 + 2] *= 0.6 }
      this.rot[i] += this.rv[i] * dt
    }
    this.n = n
    const P = this.aPos.array, S = this.aSize.array, C = this.aCol.array, Rt = this.aRot.array
    for (let i = 0; i < n; i++) {
      const u = age[i] / life[i]
      const fade = Math.min(1, u * 8) * (u > 0.55 ? 1 - (u - 0.55) / 0.45 : 1)
      P[i * 3] = p[i * 3]; P[i * 3 + 1] = p[i * 3 + 1]; P[i * 3 + 2] = p[i * 3 + 2]
      S[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(u)
      const a = i * 4
      C[a] = this.c0[a] + (this.c1[a] - this.c0[a]) * u
      C[a + 1] = this.c0[a + 1] + (this.c1[a + 1] - this.c0[a + 1]) * u
      C[a + 2] = this.c0[a + 2] + (this.c1[a + 2] - this.c0[a + 2]) * u
      C[a + 3] = (this.c0[a + 3] + (this.c1[a + 3] - this.c0[a + 3]) * u) * fade
      Rt[i] = this.rot[i]
    }
    this.mesh.geometry.instanceCount = n
    if (n) {
      this.aPos.needsUpdate = this.aSize.needsUpdate = this.aCol.needsUpdate = this.aRot.needsUpdate = true
      this.aPos.addUpdateRange(0, n * 3); this.aSize.addUpdateRange(0, n); this.aCol.addUpdateRange(0, n * 4); this.aRot.addUpdateRange(0, n)
    }
  }

  _move(from, to) {
    const cp = (arr, k) => { for (let j = 0; j < k; j++) arr[to * k + j] = arr[from * k + j] }
    cp(this.p, 3); cp(this.v, 3); cp(this.age, 1); cp(this.life, 1); cp(this.s0, 1); cp(this.s1, 1)
    cp(this.c0, 4); cp(this.c1, 4); cp(this.drag, 1); cp(this.grav, 1); cp(this.rot, 1); cp(this.rv, 1); cp(this.turb, 1)
  }
}

// A set of systems plus continuous emitters
export class FX {
  constructor(scene, fog) {
    const f = { color: { value: fog.color }, density: { value: fog.density } }
    this.fogU = f
    const soft = softSprite(), smoke = smokeSprite()
    this.dust = new Particles(5000, { map: smoke, fog: f })
    this.smoke = new Particles(2600, { map: smoke, fog: f })
    this.gas = new Particles(700, { map: soft, fog: f })
    this.fire = new Particles(1600, { map: soft, fog: f, additive: true })
    this.sparks = new Particles(1400, { map: soft, fog: f, additive: true })
    this.systems = [this.dust, this.smoke, this.gas, this.fire, this.sparks]
    for (const s of this.systems) scene.add(s.mesh)
    this.emitters = new Set()
    this.wind = new THREE.Vector3(2.2, 0, -0.8)
  }

  syncFog(fog) { this.fogU.color.value = fog.color; this.fogU.density.value = fog.density }

  // fn(dt, t) called every frame until it returns false
  add(fn) { this.emitters.add(fn); return fn }
  remove(fn) { this.emitters.delete(fn) }

  update(dt, t) {
    for (const fn of [...this.emitters]) if (fn(dt, t) === false) this.emitters.delete(fn)
    for (const s of this.systems) s.update(dt, t, this.wind)
  }

  clear() {
    this.emitters.clear()
    for (const s of this.systems) s.clear()
  }

  // --- presets ---------------------------------------------------------------------------

  dustPuff(x, z, scale = 1, y = 1) {
    const r = Math.random
    this.dust.spawn({
      x: x + (r() - 0.5) * 8 * scale, y: y + r() * 2, z: z + (r() - 0.5) * 8 * scale,
      vx: (r() - 0.5) * 6 * scale, vy: 1 + r() * 2.5, vz: (r() - 0.5) * 6 * scale,
      life: 6 + r() * 6, s0: 6 * scale, s1: (20 + r() * 12) * scale,
      c0: [0.5, 0.43, 0.34, 0.32], c1: [0.6, 0.54, 0.45, 0.0], drag: 0.6, turb: 1.2,
    })
  }

  dustBurst(x, y, z, n, radius, { up = 6, out = 10, size = 1, tone = 1 } = {}) {
    const r = Math.random
    for (let k = 0; k < n; k++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * radius
      this.dust.spawn({
        x: x + Math.cos(a) * d, y: y + r() * 4, z: z + Math.sin(a) * d,
        vx: Math.cos(a) * out * (0.4 + r()), vy: up * (0.3 + r()), vz: Math.sin(a) * out * (0.4 + r()),
        life: 9 + r() * 10, s0: 7 * size, s1: (26 + r() * 18) * size,
        c0: [0.52 * tone, 0.45 * tone, 0.36 * tone, 0.42], c1: [0.62, 0.57, 0.49, 0], drag: 0.45, grav: 0.3, turb: 1.5,
      })
    }
  }

  flame(x, y, z, scale = 1) {
    const r = Math.random
    this.fire.spawn({
      x: x + (r() - 0.5) * 3.2 * scale, y: y + r() * 1.2, z: z + (r() - 0.5) * 3.2 * scale,
      vx: (r() - 0.5) * 1.2, vy: (3 + r() * 5) * scale, vz: (r() - 0.5) * 1.2,
      life: 0.45 + r() * 0.55, s0: 1.5 * scale, s1: 3.4 * scale,
      c0: [3.6, 1.45, 0.32, 0.6], c1: [1.0, 0.13, 0.02, 0.0], drag: 1.1, turb: 3,
    })
    if (r() < 0.12) {
      this.sparks.spawn({
        x: x + (r() - 0.5) * 3, y: y + 2, z: z + (r() - 0.5) * 3, vx: (r() - 0.5) * 3, vy: 3 + r() * 5, vz: (r() - 0.5) * 3,
        life: 1.2 + r() * 1.8, s0: 0.45, s1: 0.2, c0: [7, 2.6, 0.4, 1], c1: [3, 0.6, 0.05, 0], drag: 0.6, grav: 1.5, turb: 2,
      })
    }
  }

  smokePuff(x, y, z, scale = 1, dark = 1) {
    const r = Math.random
    const g = 0.06 + (1 - dark) * 0.45
    this.smoke.spawn({
      x: x + (r() - 0.5) * 3 * scale, y: y + r() * 2, z: z + (r() - 0.5) * 3 * scale,
      vx: (r() - 0.5) * 1.5, vy: (3.5 + r() * 3) * scale, vz: (r() - 0.5) * 1.5,
      life: 8 + r() * 7, s0: 5 * scale, s1: (32 + r() * 20) * scale,
      c0: [g, g * 0.95, g * 0.9, 0.72], c1: [g + 0.22, g + 0.21, g + 0.2, 0], drag: 0.25, grav: 1.6, turb: 1.4,
    })
  }

  sparkBurst(x, y, z, n = 60) {
    const r = Math.random
    for (let k = 0; k < n; k++) {
      const a = r() * Math.PI * 2, e = r() * 1.2 + 0.2, sp = 6 + r() * 14
      this.sparks.spawn({
        x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp,
        life: 0.5 + r() * 0.9, s0: 0.9, s1: 0.25, c0: [14, 15, 22, 1], c1: [8, 3.5, 0.6, 0.6], drag: 0.4, grav: -9.8, rv: 0,
      })
    }
  }

  gasPuff(x, y, z) {
    const r = Math.random
    this.gas.spawn({
      x: x + (r() - 0.5) * 2, y: y + r(), z: z + (r() - 0.5) * 2,
      vx: (r() - 0.5) * 2, vy: 0.4 + r() * 0.8, vz: (r() - 0.5) * 2,
      life: 6 + r() * 5, s0: 3, s1: 15 + r() * 8, c0: [0.62, 0.72, 0.22, 0.3], c1: [0.72, 0.78, 0.45, 0], drag: 0.8, turb: 0.8,
    })
  }
}
