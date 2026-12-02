// What a salvo looks and sounds like: glowing re-entry trails, Iron Dome launchers and interceptors
// with their white smoke curling up, flashes and smudges of interceptions in the sky, submunitions
// raining down, impacts with a shockwave, a fireball and a column of smoke, damaged buildings,
// lingering fires, unexploded bomblets in the street, falling debris.
//
// Everything follows the simulation (missiles.js): trails are drawn from the exact paths, a flash is
// where and when an interceptor met its threat, a building is damaged because something hit it.
// Trails are GPU ribbons over pre-sampled paths (one draw call per kind of blending, no per-frame
// geometry), heads are instanced sprites, puffs and sparks are pooled particles.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { Particles } from './particles.js'
import { softSprite, smokeSprite, ringTexture } from './textures.js'
import { Debris } from './scenes.js'
import { rubbleGeometry } from './landmarks.js'
import { M } from './materials.js'
import { clamp, hash } from './geo.js'

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// ---- trail styles ---------------------------------------------------------------------------------
// life s, width at birth m, width growth m/sqrt(s), alpha | colour young (HDR), rise m/s | colour old, min px
const STYLE = {
  missileGlow: 0, missileSmoke: 1, icGlow: 2, icSmoke: 3, subGlow: 4, subSmoke: 5, debrisGlow: 6, debrisSmoke: 7,
}
const STYLE_DATA = [
  [[1.1, 3.5, 7, 1], [6.0, 2.4, 0.7, 0], [2.2, 0.35, 0.05, 1.8]],
  [[16, 5, 6.5, 0.32], [0.62, 0.5, 0.42, 0.4], [0.32, 0.34, 0.38, 1.1]],
  [[0.42, 2.2, 4, 1], [9.0, 6.0, 2.6, 0], [3.0, 0.8, 0.12, 2.2]],
  [[24, 3.2, 7.5, 0.58], [1.0, 0.9, 0.78, 1.4], [0.42, 0.44, 0.5, 1.2]],
  [[0.6, 1.6, 3.2, 1], [5.0, 2.0, 0.5, 0], [1.6, 0.25, 0.04, 1.4]],
  [[7, 2, 4.2, 0.24], [0.55, 0.47, 0.4, 0.3], [0.3, 0.31, 0.34, 0.9]],
  [[0.9, 1.2, 2.2, 1], [3.6, 1.2, 0.3, 0], [1.2, 0.18, 0.03, 1.1]],
  [[11, 2, 4, 0.36], [0.2, 0.19, 0.18, 0.2], [0.27, 0.27, 0.29, 0.8]],
]

// the night haze lies low over the city: a line of sight up into the sky crosses only its lower part
const HAZE_GLSL = /* glsl */ `
float hazeDepth( float dist, float y0, float y1 ) {
  float lo = min( y0, y1 ), hi = max( y0, y1 );
  if ( hi - lo < 1.0 ) return lo < 2500.0 ? dist : 0.0;
  return dist * clamp( ( 2500.0 - lo ) / ( hi - lo ), 0.0, 1.0 );
}`

const TRAIL_VERT = /* glsl */ `
uniform float uTime;
uniform sampler2D uTrails;
uniform vec4 uA[8];
uniform vec4 uB[8];
uniform vec4 uC[8];
uniform vec3 uWind;
uniform float uPx;
attribute vec3 aQ;
attribute vec2 aT;
attribute float aId;
attribute float aU;
varying vec4 vCol;
varying vec2 vUv;
varying float vCut;
varying float vDepth;
varying float vAge;
${HAZE_GLSL}
void main() {
  vec4 tr = texelFetch( uTrails, ivec2( int( aId + 0.5 ), 0 ), 0 );
  int st = int( tr.z + 0.5 );
  vec4 A = uA[ st ];
  vec4 B = uB[ st ];
  vec4 C = uC[ st ];
  float head = min( uTime, tr.y );
  float side = float( gl_VertexID % 2 ) * 2.0 - 1.0;
  vec3 p = position;
  float t = aT.x;
  float cut = 0.0;
  if ( t > head ) {
    if ( aT.y <= head && aT.x > aT.y ) { p = mix( aQ, position, ( head - aT.y ) / ( aT.x - aT.y ) ); t = head; }
    else { p = aQ; cut = 1.0; }
  }
  float age = max( uTime - t, 0.0 );
  if ( age > A.x ) { cut = 1.0; p = aQ; }
  float u = clamp( age / A.x, 0.0, 1.0 );
  p += ( uWind + vec3( 0.0, B.w, 0.0 ) ) * age;
  vec3 tang = position - aQ;
  tang = dot( tang, tang ) > 1e-8 ? normalize( tang ) : vec3( 0.0, 1.0, 0.0 );
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  vec3 tv = ( modelViewMatrix * vec4( tang, 0.0 ) ).xyz;
  vec3 sd = cross( tv, normalize( mv.xyz ) );
  sd = dot( sd, sd ) > 1e-8 ? normalize( sd ) : vec3( 1.0, 0.0, 0.0 );
  float dist = max( -mv.z, 1.0 );
  float w = A.y + A.z * sqrt( age );
  w = max( w, C.w * dist * uPx );
  if ( cut > 0.5 ) w = 0.0;
  mv.xyz += sd * side * w * 0.5;
  gl_Position = projectionMatrix * mv;
  vCol = vec4( mix( B.rgb, C.rgb, clamp( u * 1.7, 0.0, 1.0 ) ), A.w * ( 1.0 - u ) * ( 1.0 - u ) );
  vUv = vec2( aU, side * 0.5 + 0.5 );
  vCut = cut;
  vDepth = hazeDepth( dist, cameraPosition.y, ( modelMatrix * vec4( p, 1.0 ) ).y );
  vAge = age;
}`

const TRAIL_FRAG = /* glsl */ `
uniform vec3 fogColor;
uniform float fogDensity;
varying vec4 vCol;
varying vec2 vUv;
varying float vCut;
varying float vDepth;
varying float vAge;
float h1( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float vnoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( h1( i ), h1( i + vec2( 1.0, 0.0 ) ), u.x ), mix( h1( i + vec2( 0.0, 1.0 ) ), h1( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
void main() {
  if ( vCut > 0.001 ) discard;
  float across = 1.0 - abs( vUv.y * 2.0 - 1.0 );
  float fog = 1.0 - exp( - fogDensity * fogDensity * vDepth * vDepth );
#ifdef GLOW
  float a = vCol.a * pow( across, 1.4 );
  gl_FragColor = vec4( vCol.rgb * ( 1.0 - fog ), a );
#else
  float n = vnoise( vec2( vUv.x * 0.03, vUv.y * 2.5 + vAge * 0.25 ) ) * 0.6 + vnoise( vec2( vUv.x * 0.11, vUv.y * 5.0 - vAge * 0.4 ) ) * 0.4;
  float a = vCol.a * smoothstep( 0.0, 0.75, across ) * ( 0.45 + 0.75 * n );
  gl_FragColor = vec4( mix( vCol.rgb, fogColor, fog ), a );
#endif
}`

// Ribbons along pre-sampled paths. A trail appears up to the current time, its glow and smoke age and
// fade, drift with the wind; its end can be moved when the object dies (intercepted, split, landed).
class TrailBatch {
  constructor(scene, { maxVerts, maxTrails = 1024, glow = false, fogU, wind }) {
    this.maxVerts = maxVerts
    this.maxTrails = maxTrails
    this.nv = 0
    this.ni = 0
    this.nt = 0
    const g = new THREE.BufferGeometry()
    const dyn = (arr, k) => new THREE.BufferAttribute(arr, k).setUsage(THREE.DynamicDrawUsage)
    this.P = dyn(new Float32Array(maxVerts * 3), 3)
    this.Q = dyn(new Float32Array(maxVerts * 3), 3)
    this.T = dyn(new Float32Array(maxVerts * 2), 2)
    this.Id = dyn(new Float32Array(maxVerts), 1)
    this.U = dyn(new Float32Array(maxVerts), 1)
    this.I = dyn(new Uint32Array(maxVerts * 3), 1)
    g.setAttribute('position', this.P)
    g.setAttribute('aQ', this.Q)
    g.setAttribute('aT', this.T)
    g.setAttribute('aId', this.Id)
    g.setAttribute('aU', this.U)
    g.setIndex(this.I)
    g.setDrawRange(0, 0)
    this.tex = new THREE.DataTexture(new Float32Array(maxTrails * 4), maxTrails, 1, THREE.RGBAFormat, THREE.FloatType)
    this.tex.needsUpdate = true
    const A = [], B = [], C = []
    for (const [a, b, c] of STYLE_DATA) { A.push(new THREE.Vector4(...a)); B.push(new THREE.Vector4(...b)); C.push(new THREE.Vector4(...c)) }
    this.uniforms = {
      uTime: { value: 0 }, uTrails: { value: this.tex }, uA: { value: A }, uB: { value: B }, uC: { value: C },
      uWind: { value: wind }, uPx: { value: 0.001 }, fogColor: fogU.color, fogDensity: fogU.density,
    }
    this.mat = new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending, defines: glow ? { GLOW: '' } : {},
    })
    this.mesh = new THREE.Mesh(g, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = glow ? 6 : 5
    scene.add(this.mesh)
  }

  // sample pos(t) from t0 to t1 every `step` seconds; returns the trail id (or -1 when full)
  add(path, t0, t1, step, style) {
    const n = Math.max(2, Math.ceil((t1 - t0) / step) + 1)
    if (this.nt >= this.maxTrails || this.nv + n * 2 > this.maxVerts) return -1
    const id = this.nt++
    const v0 = this.nv
    const P = this.P.array, Q = this.Q.array, T = this.T.array, Id = this.Id.array, U = this.U.array, I = this.I.array
    const p = { x: 0, y: 0, z: 0 }
    let px = 0, py = 0, pz = 0, pt = t0, u = 0
    for (let i = 0; i < n; i++) {
      const t = i === n - 1 ? t1 : t0 + i * step
      path.pos(t, p)
      if (i === 0) {
        const q = path.pos(t0 + step * 0.25, { x: 0, y: 0, z: 0 })
        px = p.x - (q.x - p.x) * 0.05; py = p.y - (q.y - p.y) * 0.05; pz = p.z - (q.z - p.z) * 0.05; pt = t0 - step
      }
      u += Math.hypot(p.x - px, p.y - py, p.z - pz)
      for (let s = 0; s < 2; s++) {
        const k = v0 + i * 2 + s
        P[k * 3] = p.x; P[k * 3 + 1] = p.y; P[k * 3 + 2] = p.z
        Q[k * 3] = px; Q[k * 3 + 1] = py; Q[k * 3 + 2] = pz
        T[k * 2] = t; T[k * 2 + 1] = pt
        Id[k] = id
        U[k] = u
      }
      px = p.x; py = p.y; pz = p.z; pt = t
    }
    const i0 = this.ni
    for (let i = 0; i < n - 1; i++) {
      const a = v0 + i * 2
      I[this.ni++] = a; I[this.ni++] = a + 1; I[this.ni++] = a + 2
      I[this.ni++] = a + 1; I[this.ni++] = a + 3; I[this.ni++] = a + 2
    }
    this.nv += n * 2
    for (const [attr, k] of [[this.P, 3], [this.Q, 3], [this.T, 2], [this.Id, 1], [this.U, 1]]) {
      attr.addUpdateRange(v0 * k, n * 2 * k)
      attr.needsUpdate = true
    }
    this.I.addUpdateRange(i0, this.ni - i0)
    this.I.needsUpdate = true
    this.mesh.geometry.setDrawRange(0, this.ni)
    const d = this.tex.image.data
    d[id * 4] = t0; d[id * 4 + 1] = t1; d[id * 4 + 2] = style; d[id * 4 + 3] = 0
    this.tex.needsUpdate = true
    return id
  }

  setEnd(id, t) {
    if (id < 0) return
    const d = this.tex.image.data
    if (t < d[id * 4 + 1]) { d[id * 4 + 1] = t; this.tex.needsUpdate = true }
  }

  clear() {
    this.nv = this.ni = this.nt = 0
    this.mesh.geometry.setDrawRange(0, 0)
    this.tex.image.data.fill(0)
    this.tex.needsUpdate = true
  }

  dispose(scene) {
    scene.remove(this.mesh)
    this.mesh.geometry.dispose(); this.mat.dispose(); this.tex.dispose()
  }
}

// ---- glowing heads (instanced billboards rebuilt every frame) ------------------------------------
const SPRITE_VERT = /* glsl */ `
attribute vec4 iPos; // xyz, min size in px
attribute vec4 iCol;
attribute float iSize;
uniform float uPx;
varying vec2 vUv;
varying vec4 vCol;
varying float vDepth;
${HAZE_GLSL}
void main() {
  vUv = position.xy + 0.5;
  vCol = iCol;
  vec4 mv = modelViewMatrix * vec4( iPos.xyz, 1.0 );
  float dist = max( -mv.z, 1.0 );
  float s = max( iSize, iPos.w * dist * uPx );
  mv.xy += position.xy * s;
  gl_Position = projectionMatrix * mv;
  vDepth = hazeDepth( dist, cameraPosition.y, ( modelMatrix * vec4( iPos.xyz, 1.0 ) ).y );
}`
const SPRITE_FRAG = /* glsl */ `
uniform sampler2D map;
uniform float fogDensity;
varying vec2 vUv;
varying vec4 vCol;
varying float vDepth;
void main() {
  float fog = 1.0 - exp( - fogDensity * fogDensity * vDepth * vDepth ) * 1.0;
  vec4 t = texture2D( map, vUv );
  gl_FragColor = vec4( vCol.rgb * ( 1.0 - fog * 0.85 ), vCol.a * t.a );
}`

class Sprites {
  constructor(scene, max, map, fogU) {
    this.max = max
    this.n = 0
    const g = new THREE.InstancedBufferGeometry()
    const quad = new THREE.PlaneGeometry(1, 1)
    g.index = quad.index
    g.setAttribute('position', quad.attributes.position)
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('iPos', this.pos)
    g.setAttribute('iCol', this.col)
    g.setAttribute('iSize', this.size)
    g.instanceCount = 0
    this.uniforms = { map: { value: map }, uPx: { value: 0.001 }, fogDensity: fogU.density }
    this.mat = new THREE.ShaderMaterial({ vertexShader: SPRITE_VERT, fragmentShader: SPRITE_FRAG, uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
    this.mesh = new THREE.Mesh(g, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 7
    scene.add(this.mesh)
  }
  begin() { this.n = 0 }
  push(x, y, z, size, minPx, r, g, b, a = 1) {
    if (this.n >= this.max) return
    const i = this.n++
    const P = this.pos.array, C = this.col.array
    P[i * 4] = x; P[i * 4 + 1] = y; P[i * 4 + 2] = z; P[i * 4 + 3] = minPx
    C[i * 4] = r; C[i * 4 + 1] = g; C[i * 4 + 2] = b; C[i * 4 + 3] = a
    this.size.array[i] = size
  }
  end() {
    const n = this.n
    this.mesh.geometry.instanceCount = n
    if (!n) return
    this.pos.addUpdateRange(0, n * 4); this.col.addUpdateRange(0, n * 4); this.size.addUpdateRange(0, n)
    this.pos.needsUpdate = this.col.needsUpdate = this.size.needsUpdate = true
  }
}

// ---- the Iron Dome batteries ---------------------------------------------------------------------
const OLIVE = new THREE.MeshStandardMaterial({ color: 0x59603e, roughness: 0.8, metalness: 0.2 })
const DARK = new THREE.MeshStandardMaterial({ color: 0x23261d, roughness: 0.7, metalness: 0.3 })
const PAD = new THREE.MeshStandardMaterial({ color: 0xb9a582, roughness: 1 })
const BOX = new THREE.BoxGeometry(1, 1, 1)

function box(parent, mat, w, h, d, x, y, z) {
  const m = new THREE.Mesh(BOX, mat)
  m.scale.set(w, h, d)
  m.position.set(x, y, z)
  m.castShadow = m.receiveShadow = true
  parent.add(m)
  return m
}

// one battery: a gravel pad, a radar facing the threat axis, a control shelter, launchers on trailers
function buildBattery(b, launcherPos, facing) {
  const g = new THREE.Group()
  g.name = 'battery-' + b.id
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), PAD)
  pad.scale.set(150, 1, 110)
  pad.position.set(b.x, 0.08, b.z)
  pad.rotation.y = facing
  pad.receiveShadow = true
  g.add(pad)
  const launchers = []
  for (const lp of launcherPos) {
    const u = new THREE.Group()
    u.position.set(lp.x, 0, lp.z)
    u.rotation.y = facing
    box(u, DARK, 2.5, 0.9, 7.5, 0, 1.0, 0) // trailer
    const pivot = new THREE.Group()
    pivot.position.set(0, 1.6, -2.6)
    pivot.rotation.x = 0.9 // raised ~52 degrees, the box opens towards the threat (local +z)
    box(pivot, OLIVE, 2.5, 2.4, 4.4, 0, 1.2, 2.2)
    const face = box(pivot, DARK, 2.2, 2.1, 0.12, 0, 1.2, 4.42)
    face.castShadow = false
    u.add(pivot)
    g.add(u)
    launchers.push({ group: u, pivot })
  }
  // radar: a flat panel on a mast, and the control shelter
  const off = (dx, dz) => ({ x: b.x + Math.cos(facing) * dx + Math.sin(facing) * dz, z: b.z - Math.sin(facing) * dx + Math.cos(facing) * dz })
  const rp = off(-38, -32)
  const radar = new THREE.Group()
  radar.position.set(rp.x, 0, rp.z)
  radar.rotation.y = facing
  box(radar, DARK, 2.6, 1.1, 8, 0, 1.0, 0)
  box(radar, OLIVE, 0.5, 6, 0.5, 0, 4.4, -1.5)
  const panel = box(radar, OLIVE, 5.4, 4.2, 0.6, 0, 8.6, -1.2)
  panel.rotation.x = -0.25
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.4, 0.3) }))
  lamp.position.set(0, 11, -1.4)
  radar.add(lamp)
  g.add(radar)
  const cp = off(-48, 20)
  const ctrl = new THREE.Group()
  ctrl.position.set(cp.x, 0, cp.z)
  ctrl.rotation.y = facing
  box(ctrl, OLIVE, 2.6, 2.6, 6.2, 0, 2.2, 0)
  box(ctrl, DARK, 2.6, 0.9, 7, 0, 0.6, 0)
  g.add(ctrl)
  return { group: g, launchers, lamp, radarPos: new THREE.Vector3(rp.x, 11, rp.z) }
}

// ---- building damage on the merged city meshes -------------------------------------------------
class Damage {
  constructor(world) {
    this.world = world
    this.city = world.city
    this.items = []
    this.clutter = this.city.group.children.filter((o) => o.isInstancedMesh && o.geometry.attributes.aSway)
  }

  // level 2: blackened, windows out, the roof edge broken; level 3: the upper part collapsed
  apply(b, level, seed) {
    if (!b || this.items.some((i) => i.b === b)) return null
    const item = { b, level, rubble: null, clutter: [] }
    if (b.range && b.layer && this.city.layers[b.layer]) {
      const g = this.city.layers[b.layer].mesh.geometry
      const pos = g.attributes.position, col = g.attributes.color, pw = g.attributes.aPower
      const s = b.range.start, e = b.range.end
      item.geo = { g, s, e, pos: pos.array.slice(s * 3, e * 3), col: col.array.slice(s * 3, e * 3), pw: pw.array.slice(s, e) }
      const keep = level >= 3 ? 0.3 + 0.3 * hash(seed, 1.7) : 0.86 + 0.08 * hash(seed, 2.3)
      const P = pos.array, C = col.array, W = pw.array
      const soot = level >= 3 ? 0.24 : 0.42
      for (let i = s; i < e; i++) {
        const y = P[i * 3 + 1]
        if (y > 0.5) {
          const jag = 0.62 + 0.76 * hash(P[i * 3] * 0.37 + seed, P[i * 3 + 2] * 0.41)
          P[i * 3 + 1] = Math.min(y, Math.max(2.2, b.h * keep * jag))
        }
        // soot darkens more towards the top
        const k = soot + (1 - soot) * clamp(1 - y / Math.max(4, b.h), 0, 1) * 0.35
        C[i * 3] *= k; C[i * 3 + 1] *= k; C[i * 3 + 2] *= k
        W[i] = 0
      }
      for (const [a, n] of [[pos, 3], [col, 3], [pw, 1]]) { a.addUpdateRange(s * n, (e - s) * n); a.needsUpdate = true }
      b.damaged = level
    }
    // roof clutter of that building would float: hide it
    const m4 = new THREE.Matrix4(), zero = new THREE.Matrix4().makeScale(0, 0, 0)
    for (const mesh of this.clutter) {
      const sw = mesh.geometry.attributes.aSway.array
      for (let i = 0; i < mesh.count; i++) {
        if (Math.abs(sw[i * 4] - b.cx) < 0.01 && Math.abs(sw[i * 4 + 1] - b.cz) < 0.01) {
          mesh.getMatrixAt(i, m4)
          item.clutter.push({ mesh, i, m: m4.clone() })
          mesh.setMatrixAt(i, zero)
          mesh.instanceMatrix.needsUpdate = true
        }
      }
    }
    if (level >= 3) {
      const r = Math.sqrt(b.area) * 0.62 + 4
      const mesh = new THREE.Mesh(rubbleGeometry(r, Math.min(9, 2.5 + b.h * 0.18), seed), M.rubble)
      mesh.position.set(b.cx, 0, b.cz)
      mesh.rotation.y = hash(seed, 9.1) * 6.28
      mesh.castShadow = mesh.receiveShadow = true
      this.world.scene.add(mesh)
      item.rubble = mesh
    }
    this.items.push(item)
    return item
  }

  topOf(b) { return b.damaged >= 3 ? Math.max(3, b.h * 0.42) : b.h }

  clear() {
    for (const it of this.items) {
      if (it.geo) {
        const { g, s, e } = it.geo
        const pos = g.attributes.position, col = g.attributes.color, pw = g.attributes.aPower
        pos.array.set(it.geo.pos, s * 3); col.array.set(it.geo.col, s * 3); pw.array.set(it.geo.pw, s)
        for (const [a, n] of [[pos, 3], [col, 3], [pw, 1]]) { a.addUpdateRange(s * n, (e - s) * n); a.needsUpdate = true }
      }
      for (const c of it.clutter) { c.mesh.setMatrixAt(c.i, c.m); c.mesh.instanceMatrix.needsUpdate = true }
      if (it.rubble) { this.world.scene.remove(it.rubble); it.rubble.geometry.dispose() }
      it.b.damaged = 0
    }
    this.items = []
  }
}

// ---- the effects ----------------------------------------------------------------------------------
export class MissileFX {
  constructor({ world, fx, sound }) {
    this.world = world
    this.fx = fx
    this.sound = sound
    this.scene = world.scene
    this.map = world.map
    const fogU = fx.fogU
    this.wind = new THREE.Vector3(5, 0, -2)
    this.glowTrails = new TrailBatch(this.scene, { maxVerts: 150000, glow: true, fogU, wind: this.wind })
    this.smokeTrails = new TrailBatch(this.scene, { maxVerts: 150000, glow: false, fogU, wind: this.wind })
    const soft = softSprite(), smoke = smokeSprite()
    this.heads = new Sprites(this.scene, 900, soft, fogU)
    this.glow = new Particles(2600, { additive: true, map: soft, fog: fogU })
    this.puffs = new Particles(2600, { map: smoke, fog: fogU })
    this.glow.mesh.renderOrder = 8
    for (const s of [this.glow, this.puffs]) this.scene.add(s.mesh)
    this.debris = new Debris(this.scene, 900)
    this.damage = new Damage(world)
    this._initRings()
    this.uxo = []
    this.fires = []
    this.flashes = []
    this.labels = []
    this.batteries = null
    this.visible = true
    this.vt = 0
  }

  // ---- batteries (built once from the scenario's attack section)
  buildBatteries(P) {
    if (this.batteries) return
    const facing = Math.atan2(Math.sin((P.salvo.from_bearing_deg * Math.PI) / 180), -Math.cos((P.salvo.from_bearing_deg * Math.PI) / 180))
    this.batteries = P.iron_dome.batteries.map((b) => {
      const n = b.launchers
      const pos = [...Array(n)].map((_, i) => { const off = (i - (n - 1) / 2) * 28; return { x: b.x + off, z: b.z + off * 0.4 } })
      const m = buildBattery(b, pos, facing)
      this.scene.add(m.group)
      const el = document.createElement('div')
      el.className = 'battery-label'
      el.innerHTML = `<b>כיפת ברזל</b><span>${esc(b.name)}</span><em data-r></em>`
      const lbl = new CSS2DObject(el)
      lbl.position.set(b.x, 70, b.z)
      lbl.center.set(0.5, 1)
      this.scene.add(lbl)
      return { ...m, id: b.id, b, label: lbl, el, rounds: el.querySelector('[data-r]') }
    })
  }

  setRounds(battery) {
    const B = this.batteries?.find((x) => x.id === battery.id)
    if (!B) return
    const ready = battery.launchers.reduce((s, l) => s + l.ready, 0)
    const reloading = battery.launchers.some((l) => l.reloadUntil > -Infinity)
    B.rounds.textContent = `${ready} מוכנים · ${battery.spare} ברזרבה${reloading ? ' · טוען' : ''}`
    B.el.classList.toggle('empty', ready === 0)
  }

  setVisible(on) {
    this.visible = on
    for (const B of this.batteries || []) { B.group.visible = on; B.label.visible = on }
  }

  // ---- rings: predicted impact points and shockwaves
  _initRings() {
    const tex = ringTexture()
    this.rings = []
    for (let i = 0; i < 80; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false }))
      m.visible = false
      m.renderOrder = 4
      this.scene.add(m)
      this.rings.push({ m, kind: null })
    }
  }

  _ring(kind, x, z, opts) {
    const r = this.rings.find((q) => !q.m.visible) || this.rings.reduce((a, q) => (q.age > a.age ? q : a))
    r.m.visible = true
    r.kind = kind
    r.age = 0
    r.m.position.set(x, kind === 'shock' ? 1.5 : 1.1, z)
    Object.assign(r, opts)
    r.m.material.color.setRGB(...(opts.color || [1, 1, 1]))
    return r
  }

  _updateRings(dt) {
    for (const r of this.rings) {
      if (!r.m.visible) continue
      r.age += dt
      if (r.kind === 'shock') {
        const u = r.age / r.life
        r.m.scale.setScalar(r.r0 + (r.r1 - r.r0) * (1 - Math.pow(1 - Math.min(1, u), 2.2)))
        r.m.material.opacity = Math.max(0, 1 - u) * r.a
        if (u >= 1) r.m.visible = false
      } else {
        // a predicted impact point: pulses until its threat is gone, then fades
        const fade = r.until != null ? Math.max(0, 1 - (r.age - r.until) / 2) : 1
        const pulse = 0.75 + 0.25 * Math.sin(r.age * 5)
        r.m.scale.setScalar(r.size * (r.engage ? 0.85 + 0.15 * Math.sin(r.age * 5) : 1))
        r.m.material.opacity = fade * (r.engage ? pulse : 0.55)
        if (fade <= 0) { r.m.visible = false; r.label && this._dropLabel(r.label); r.label = null }
      }
    }
  }

  _label(text, cls, x, y, z) {
    const el = document.createElement('div')
    el.className = 'mlabel ' + cls
    el.textContent = text
    const o = new CSS2DObject(el)
    o.position.set(x, y, z)
    o.center.set(0.5, 1)
    this.scene.add(o)
    this.labels.push(o)
    return o
  }

  _dropLabel(o) {
    this.scene.remove(o)
    o.element.remove()
    this.labels = this.labels.filter((l) => l !== o)
  }

  // ---- point lights from the world's pool
  _flash(x, y, z, intensity, decay, color) {
    let best = null
    for (const L of this.world.lightPool) if (!L.userData.fire && (!best || L.intensity < best.intensity)) best = L
    if (!best) return
    best.position.set(x, y, z)
    best.color.set(color)
    best.intensity = intensity
    best.userData.decay = decay
  }

  _updateLights(dt, t) {
    for (const L of this.world.lightPool) {
      if (L.userData.fire) {
        const f = L.userData.fire
        if (f.strength <= 0.01) { L.userData.fire = null; L.intensity = 0; continue }
        L.intensity = f.light * f.strength * (0.75 + 0.25 * Math.sin(t * 13 + f.seed) * Math.sin(t * 7.3 + f.seed * 2))
      } else if (L.intensity > 0) {
        L.intensity *= Math.exp(-dt * (L.userData.decay || 8))
        if (L.intensity < 1) L.intensity = 0
      }
    }
  }

  // ---- sounds come later the further away they are (compressed speed of sound)
  _sound(fn, x, y, z, base = 1) {
    if (!this.sound.ready) return
    const d = this.world.camera.position.distanceTo(new THREE.Vector3(x, y, z))
    fn(d / 900, clamp(base * (1.35 - d / 9000), 0.12, 1))
  }

  // ---- battle events
  attach(battle) {
    this.battle = battle
    const glowStyle = { warhead: STYLE.missileGlow, bus: STYLE.missileGlow, submunition: STYLE.subGlow }
    const smokeStyle = { warhead: STYLE.missileSmoke, bus: STYLE.missileSmoke, submunition: STYLE.subSmoke }
    const trails = (o, path, t0, t1, kind) => {
      o.fxGlow = this.glowTrails.add(path, t0, t1, kind === 'submunition' ? 0.04 : 0.05, glowStyle[kind])
      o.fxSmoke = this.smokeTrails.add(path, t0, t1, kind === 'submunition' ? 0.08 : 0.1, smokeStyle[kind])
    }
    const endTrails = (o, t) => { this.glowTrails.setEnd(o.fxGlow ?? -1, t); this.smokeTrails.setEnd(o.fxSmoke ?? -1, t) }
    battle.on({
      enter: (th) => trails(th, th.path, th.tEnter, th.kind === 'bus' ? th.tSplit : th.tImpact, th.kind),
      decide: (th) => this._decision(th),
      launch: (ic) => {
        ic.fxGlow = this.glowTrails.add(ic.path, ic.tLaunch, ic.tHit, 0.03, STYLE.icGlow)
        ic.fxSmoke = this.smokeTrails.add(ic.path, ic.tLaunch, ic.tHit, 0.06, STYLE.icSmoke)
        this._launch(ic)
      },
      intercept: (ic, th, at) => {
        endTrails(th, ic.tHit)
        this._airburst(at.x, at.y, at.z, 1, true)
        this._endDecision(th)
        this._sound((d, v) => this.sound.boomAt?.(d, v, 'intercept'), at.x, at.y, at.z, 1)
      },
      miss: (ic, th, at) => {
        const v = th.path.vel(ic.tHit, {})
        const k = 30 / Math.max(1, Math.hypot(v.x, v.y, v.z))
        this._airburst(at.x - v.x * k, at.y - v.y * k + 20, at.z - v.z * k, 0.7, false)
        this._sound((d, vol) => this.sound.boomAt?.(d, vol * 0.8, 'intercept'), at.x, at.y, at.z, 0.8)
      },
      selfdestruct: (ic, at) => {
        this._airburst(at.x, at.y, at.z, 0.4, false)
        this._sound((d, v) => this.sound.boomAt?.(d, v * 0.5, 'intercept'), at.x, at.y, at.z, 0.5)
      },
      split: (bus, subs, at) => {
        endTrails(bus, bus.tSplit)
        for (const s of subs) trails(s, s.path, s.tEnter, s.tImpact, 'submunition')
        this._pop(at.x, at.y, at.z)
        this._endDecision(bus)
        this._sound((d, v) => this.sound.boomAt?.(d, v * 0.6, 'pop'), at.x, at.y, at.z, 0.6)
      },
      impact: (th, f) => {
        endTrails(th, th.tImpact)
        this._endDecision(th)
        this._impact(th, f)
      },
      debrisStart: (d) => {
        d.fxGlow = this.glowTrails.add(d.path, d.tStart, d.tLand, 0.06, STYLE.debrisGlow)
        if (d.heavy) d.fxSmoke = this.smokeTrails.add(d.path, d.tStart, d.tLand, 0.12, STYLE.debrisSmoke)
      },
      debris: (d, f) => this._debrisLand(d, f),
      leak: (th) => this._leak(th),
      reloaded: ({ battery }) => this.setRounds(battery),
    })
    for (const b of battle.batteries) this.setRounds(b)
  }

  _decision(th) {
    const big = th.kind !== 'submunition'
    const r = this._ring('pred', th.pred.x, th.pred.z, {
      size: big ? 190 : 70, engage: th.decision === 'engage', until: null,
      color: th.decision === 'engage' ? [2.6, 0.35, 0.3] : [0.55, 0.75, 0.9],
    })
    th.fxRing = r
    if (big) {
      const text = th.decision === 'engage'
        ? `${th.id} · צפי פגיעה בשטח בנוי · יירוט`
        : `${th.id} · צפי נפילה בשטח פתוח · ללא יירוט`
      r.label = this._label(text, th.decision === 'engage' ? 'engage' : 'ignore', th.pred.x, 40, th.pred.z)
    } else if (th.decision === 'ignore' && !this._openSubLabel) {
      // one label for the submunitions left alone (there are many)
      this._openSubLabel = true
      r.label = this._label('תת-חימושים בשטח פתוח · ללא יירוט', 'ignore', th.pred.x, 30, th.pred.z)
    }
  }

  _endDecision(th) {
    const r = th.fxRing
    if (r && r.until == null) r.until = r.age
  }

  _leak(th) {
    const r = th.fxRing
    if (r?.label && th.kind !== 'submunition') {
      r.label.element.textContent = `${th.id} · ${th.leak === 'saturated' ? 'אין מיירטים פנויים' : th.leak === 'missed' ? 'היירוט נכשל' : 'מחוץ לטווח היירוט'}`
      r.label.element.classList.add('leak')
    }
  }

  _launch(ic) {
    const { x, z } = ic.from
    const R = Math.random
    // the flash and the cloud of the motor at the launcher
    this._flash(x, 16, z, 3e4, 9, 0xffd8a0)
    for (let k = 0; k < 10; k++) {
      this.glow.spawn({ x: x + (R() - 0.5) * 4, y: 3 + R() * 4, z: z + (R() - 0.5) * 4, vx: (R() - 0.5) * 6, vy: 4 + R() * 8, vz: (R() - 0.5) * 6, life: 0.25 + R() * 0.3, s0: 6, s1: 16, c0: [9, 6, 3, 1], c1: [3, 0.8, 0.1, 0], drag: 2 })
    }
    for (let k = 0; k < 16; k++) {
      const a = R() * Math.PI * 2, sp = 4 + R() * 10
      this.puffs.spawn({ x: x + (R() - 0.5) * 6, y: 1 + R() * 3, z: z + (R() - 0.5) * 6, vx: Math.cos(a) * sp, vy: 1 + R() * 3, vz: Math.sin(a) * sp, life: 9 + R() * 9, s0: 8, s1: 34 + R() * 18, c0: [0.3, 0.28, 0.26, 0.55], c1: [0.15, 0.155, 0.17, 0], drag: 0.8, grav: 0.4, turb: 1.2 })
    }
    this._sound((d, v) => this.sound.launch?.(d, v), x, 5, z, 1)
    // recoil of the launcher box
    const B = this.batteries?.find((b) => b.id === ic.battery.id)
    const L = B?.launchers[ic.launcher.i]
    if (L) L.kick = 1
    if (B) this.setRounds(ic.battery)
  }

  // an interceptor exploding next to its target (kill = the threat breaks up)
  _airburst(x, y, z, s, kill) {
    const R = Math.random
    this._flash(x, y, z, 6e6 * s, 10, 0xffe2b0)
    this.glow.spawn({ x, y, z, life: 0.35, s0: 60 * s, s1: 420 * s, c0: [14, 11, 8, 1], c1: [4, 1.6, 0.4, 0], drag: 0 })
    for (let k = 0; k < 18 * s; k++) {
      const a = R() * Math.PI * 2, e = (R() - 0.3) * 2, sp = 30 + R() * 60
      this.glow.spawn({ x, y, z, vx: Math.cos(a) * sp, vy: e * sp * 0.5, vz: Math.sin(a) * sp, life: 0.5 + R() * 0.7, s0: 30 * s, s1: 90 * s, c0: [6, 2.6, 0.7, 0.9], c1: [1.2, 0.25, 0.04, 0], drag: 2.2 })
    }
    // the smudge it leaves in the sky
    for (let k = 0; k < 16 * s + 4; k++) {
      const a = R() * Math.PI * 2, sp = 8 + R() * 22
      this.puffs.spawn({ x: x + (R() - 0.5) * 30 * s, y: y + (R() - 0.5) * 30 * s, z: z + (R() - 0.5) * 30 * s, vx: Math.cos(a) * sp, vy: (R() - 0.5) * sp, vz: Math.sin(a) * sp, life: 22 + R() * 20, s0: 40 * s, s1: (150 + R() * 90) * s, c0: kill ? [0.1, 0.095, 0.095, 0.75] : [0.14, 0.135, 0.13, 0.6], c1: [0.11, 0.12, 0.14, 0], drag: 0.35, turb: 2 })
    }
    // burning fragments raining down
    for (let k = 0; k < (kill ? 46 : 18) * s; k++) {
      const a = R() * Math.PI * 2, e = R() * 1.3 - 0.5, sp = 20 + R() * 70
      this.glow.spawn({ x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp, life: 1.6 + R() * 2.6, s0: 9, s1: 3, c0: [9, 4, 1, 1], c1: [3, 0.5, 0.05, 0], drag: 0.5, grav: -9.8 })
    }
  }

  // an electric arc (the cyber attack opens a substation's breakers under load, blackout.js): a
  // blue-white blink that reads from far away, and sparks
  arc(x, y, z, s = 1) {
    this._flash(x, y + 4, z, 1.6e4 * s, 16, 0x9fd8ff)
    this.glow.spawn({ x, y, z, life: 0.14, s0: 6 * s, s1: 30 * s, c0: [3.6, 5.8, 12, 1], c1: [0.8, 1.6, 4, 0], drag: 0 })
    this.fx.sparkBurst(x, y, z, Math.round(40 * s))
  }

  // a carrier opening: a sharp pop
  _pop(x, y, z) {
    const R = Math.random
    this._flash(x, y, z, 3e6, 12, 0xffd0a0)
    this.glow.spawn({ x, y, z, life: 0.3, s0: 50, s1: 260, c0: [12, 8, 5, 1], c1: [3, 1, 0.2, 0], drag: 0 })
    for (let k = 0; k < 10; k++) {
      const a = R() * Math.PI * 2
      this.puffs.spawn({ x: x + (R() - 0.5) * 20, y: y + (R() - 0.5) * 20, z: z + (R() - 0.5) * 20, vx: Math.cos(a) * 12, vy: (R() - 0.5) * 8, vz: Math.sin(a) * 12, life: 18 + R() * 12, s0: 40, s1: 140, c0: [0.12, 0.115, 0.11, 0.55], c1: [0.11, 0.115, 0.13, 0], drag: 0.4, turb: 2 })
    }
  }

  // ---- on the ground
  _impact(th, f) {
    const x = f.x, z = f.z
    const R = Math.random
    const big = th.kind === 'warhead'
    if (!f.exploded) {
      // a dud: a thud, a little dust, and the bomblet lies there
      for (let k = 0; k < 6; k++) this.fx.dustPuff(x + (R() - 0.5) * 3, z + (R() - 0.5) * 3, 0.5)
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 1.3, 10).rotateZ(Math.PI / 2), DARK)
      mesh.position.set(x, 0.24, z)
      mesh.rotation.y = R() * 6.28
      mesh.castShadow = true
      this.scene.add(mesh)
      this.uxo.push({ mesh, x, z, seed: R() * 10, label: this._label('תת-חימוש שלא התפוצץ', 'uxo', x, 18, z) })
      return
    }
    const s = big ? 1 : 0.38
    const b = f.building && this.map.byId.get(f.building.id)
    const hitY = f.hit === 'direct' && b ? Math.min(b.h, 6 + b.h * 0.6) : 2
    // flash, fireball, shockwave
    this._flash(x, hitY + (big ? 45 : 30), z, big ? 6e5 : 1.2e5, 6, 0xffc070)
    this.glow.spawn({ x, y: hitY + 10, z, life: 0.4, s0: 40 * s, s1: 260 * s, c0: [16, 11, 7, 1], c1: [5, 1.8, 0.4, 0], drag: 0 })
    for (let k = 0; k < 40 * s + 6; k++) {
      const a = R() * Math.PI * 2, e = R() * 1.2, sp = (10 + R() * 30) * s
      this.glow.spawn({ x: x + (R() - 0.5) * 8 * s, y: hitY + R() * 8, z: z + (R() - 0.5) * 8 * s, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 8 * s, vz: Math.sin(a) * Math.cos(e) * sp, life: 0.7 + R() * 1.1, s0: 18 * s, s1: 55 * s, c0: [8, 3.6, 1, 1], c1: [1.4, 0.3, 0.05, 0], drag: 1.6, grav: 6 })
    }
    this._ring('shock', x, z, { r0: 10, r1: big ? 520 : 150, life: big ? 1.3 : 0.8, a: big ? 1 : 0.7, color: [2.2, 1.9, 1.5] })
    // dust thrown out along the ground, then a mushroom of smoke
    for (let k = 0; k < 30 * s + 8; k++) {
      const a = (k / (30 * s + 8)) * Math.PI * 2 + R() * 0.2, sp = (40 + R() * 50) * s
      this.puffs.spawn({ x: x + Math.cos(a) * 10, y: 3 + R() * 4, z: z + Math.sin(a) * 10, vx: Math.cos(a) * sp, vy: 2 + R() * 4, vz: Math.sin(a) * sp, life: 10 + R() * 10, s0: 14 * s, s1: (60 + R() * 40) * s, c0: [0.22, 0.19, 0.16, 0.6], c1: [0.15, 0.14, 0.13, 0], drag: 1.1, turb: 1.5 })
    }
    for (let k = 0; k < 26 * s + 6; k++) {
      this.puffs.spawn({ x: x + (R() - 0.5) * 20 * s, y: hitY + R() * 10, z: z + (R() - 0.5) * 20 * s, vx: (R() - 0.5) * 8, vy: (14 + R() * 26) * s, vz: (R() - 0.5) * 8, life: 26 + R() * 18, s0: 20 * s, s1: (90 + R() * 70) * s, c0: [0.08, 0.072, 0.068, 0.82], c1: [0.12, 0.12, 0.135, 0], drag: 0.28, turb: 1.6 })
    }
    this.debris.burst(x, hitY, z, big ? 70 : 14, { spread: big ? 14 : 5, speed: big ? 16 : 8, size: big ? [0.5, 2.2] : [0.3, 1], tag: 'missile' })
    this._sound((d, v) => this.sound.boomAt?.(d, v, big ? 'impact' : 'small'), x, 10, z, big ? 1.2 : 0.7)
    // what it did to the building
    if (b && f.damage >= 2) this.damage.apply(b, f.damage >= 3 && f.collapse ? 3 : 2, b.id % 997)
    // a fire that keeps burning; smoke from the site for a while either way
    const fy = b && f.hit === 'direct' ? this.damage.topOf(b) : 1
    const fire = { x, y: fy, z, scale: big ? 2.2 : 1, strength: f.fire ? 1 : 0, smoke: big ? 1 : 0.5, seed: R() * 10, light: big ? 2.5e4 : 8e3, eventKey: `${f.missile}|${Math.round(x)}|${Math.round(z)}`, area: f.area, t: 0 }
    if (b && f.hit === 'direct') { fire.spots = this._fireSpots(b, fy) }
    this.fires.push(fire)
    if (f.fire) this._fireLight(fire)
  }

  _fireSpots(b, y) {
    const pts = []
    const n = Math.min(5, 1 + Math.floor(b.area / 250))
    for (let i = 0; i < n; i++) {
      const p = b.pts[Math.floor((i / n) * b.pts.length)]
      pts.push({ x: b.cx + (p.x - b.cx) * 0.6, y, z: b.cz + (p.y - b.cz) * 0.6 })
    }
    return pts
  }

  _fireLight(fire) {
    const pool = this.world.lightPool
    const busy = pool.filter((L) => L.userData.fire).length
    if (busy >= 2) return
    const L = pool.find((q) => !q.userData.fire && q.intensity < 10) || pool.find((q) => !q.userData.fire)
    if (!L) return
    L.userData.fire = fire
    L.color.set(0xff7a2a)
    L.position.set(fire.x, fire.y + 18, fire.z)
  }

  _debrisLand(d, f) {
    const { x, z } = d.land
    const R = Math.random
    const s = d.heavy ? 1 : 0.5
    for (let k = 0; k < 5 * s + 2; k++) this.fx.dustPuff(x + (R() - 0.5) * 6, z + (R() - 0.5) * 6, 0.7 * s)
    if (d.heavy) {
      this.debris.burst(x, 1, z, 5, { spread: 3, speed: 4, size: [0.4, 1.2], tag: 'missile' })
      this.fx.sparkBurst(x, 1.5, z, 20)
      if (f.fire) this.fires.push({ x, y: 1, z, scale: 0.7, strength: 0.7, smoke: 0.4, seed: R() * 10, light: 3e3, t: 0 })
      this._sound((dd, v) => this.sound.boomAt?.(dd, v * 0.35, 'small'), x, 2, z, 0.4)
    }
  }

  // a fire team finished at a site: the fire there goes out
  extinguishNear(x, z, r = 250) {
    for (const f of this.fires) if (Math.hypot(f.x - x, f.z - z) < r) f.out = true
  }

  // a sapper took the bomblet away
  clearUxoNear(x, z, r = 120) {
    for (const u of this.uxo) {
      if (u.gone || Math.hypot(u.x - x, u.z - z) > r) continue
      u.gone = true
      this.scene.remove(u.mesh)
      if (u.label) this._dropLabel(u.label)
    }
  }

  // ---- per frame
  update(dt, vt, camera) {
    this.vt = vt
    const t = performance.now() / 1000
    const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, this.world.renderer.domElement.clientHeight)
    for (const b of [this.glowTrails, this.smokeTrails]) { b.uniforms.uTime.value = vt; b.uniforms.uPx.value = px }
    this.heads.uniforms.uPx.value = px
    this.heads.begin()
    const B = this.battle
    const p = { x: 0, y: 0, z: 0 }
    if (B) {
      for (const th of B.threats) {
        if (th.state !== 'flying' || vt < th.tEnter) continue
        th.path.pos(vt, p)
        if (th.kind === 'submunition') {
          this.heads.push(p.x, p.y, p.z, 2.5, 2.2, 7, 4.2, 2.2)
          this.heads.push(p.x, p.y, p.z, 14, 6, 1.8, 0.6, 0.15, 0.8)
        } else {
          this.heads.push(p.x, p.y, p.z, 6, 3.2, 14, 10, 7)
          this.heads.push(p.x, p.y, p.z, 46, 12, 3.4, 1.4, 0.4, 0.75)
        }
      }
      for (const ic of B.interceptors) {
        if (ic.state !== 'flying') continue
        ic.path.pos(vt, p)
        const burn = ic.path.burn(vt)
        this.heads.push(p.x, p.y, p.z, 4, 3, 16, 13, 9)
        this.heads.push(p.x, p.y, p.z, 30, 10 * burn, 3.4 * burn, 2.4 * burn, 1.1 * burn, 0.85)
      }
      for (const d of B.debris) {
        if (d.state !== 'falling') continue
        const u = (vt - d.tStart) / Math.max(0.1, d.tLand - d.tStart)
        if (u > 0.75) continue
        d.path.pos(vt, p)
        const fl = 0.7 + 0.3 * Math.sin(t * 31 + d.tLand * 7)
        this.heads.push(p.x, p.y, p.z, d.heavy ? 3 : 1.5, d.heavy ? 2 : 1.3, 5 * fl * (1 - u), 1.8 * fl * (1 - u), 0.4 * (1 - u))
      }
    }
    for (const u of this.uxo) if (!u.gone && Math.sin(t * 6 + u.seed) > 0.2) this.heads.push(u.x, 1.6, u.z, 1.6, 3, 7, 0.35, 0.25)
    if (this.visible) for (const bt of this.batteries || []) if (Math.sin(t * 2.4 + bt.b.x) > 0.6) this.heads.push(bt.radarPos.x, bt.radarPos.y, bt.radarPos.z, 2.5, 3.5, 7, 0.4, 0.3)
    this.heads.end()
    // launcher recoil
    for (const bt of this.batteries || []) for (const L of bt.launchers) if (L.kick) { L.kick = Math.max(0, L.kick - dt * 2.5); L.pivot.position.z = -2.6 - Math.sin(L.kick * Math.PI) * 0.35 }
    // fires and smoke columns
    for (const f of this.fires) {
      f.t += dt
      if (f.out) f.strength = Math.max(0, f.strength - dt / 4)
      if (f.strength > 0.02) {
        const spots = f.spots || [f]
        const rate = 55 * f.scale * f.strength
        let n = rate * dt
        while (n > 0) {
          if (n < 1 && Math.random() > n) break
          const sp = spots[Math.floor(Math.random() * spots.length)]
          this.fx.flame(sp.x, sp.y, sp.z, f.scale * (0.8 + Math.random() * 0.5))
          n--
        }
      }
      const smokeRate = (f.strength * 3 + f.smoke * Math.max(0.15, 1 - f.t / 90)) * 1.6
      if (Math.random() < smokeRate * dt) this.fx.smokePuff(f.x + (Math.random() - 0.5) * 8, f.y + 2, f.z + (Math.random() - 0.5) * 8, 1.3 * f.scale, f.strength > 0.1 ? 1 : 0.5)
    }
    this._updateRings(dt)
    this._updateLights(dt, t)
    this.glow.update(dt, t, this.wind)
    this.puffs.update(dt, t, this.wind)
    this.debris.update(dt)
  }

  // everything from the last salvo goes away; the city is whole again
  reset() {
    this.battle = null
    this.glowTrails.clear()
    this.smokeTrails.clear()
    this.heads.begin(); this.heads.end()
    this.glow.clear(); this.puffs.clear()
    this.debris.clear()
    this.damage.clear()
    for (const u of this.uxo) { this.scene.remove(u.mesh); u.mesh.geometry.dispose() }
    this.uxo = []
    this.fires = []
    for (const r of this.rings) { r.m.visible = false; r.label = null }
    for (const o of [...this.labels]) this._dropLabel(o)
    this._openSubLabel = false
    for (const L of this.world.lightPool) { L.intensity = 0; L.userData.fire = null }
    for (const bt of this.batteries || []) { bt.rounds.textContent = ''; bt.el.classList.remove('empty'); for (const L of bt.launchers) { L.kick = 0; L.pivot.position.z = -2.6 } }
  }
}
