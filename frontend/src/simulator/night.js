// Beer Sheva at 21:30, readable: a deep-blue sky with stars and a moon, moonlight from the south-west
// (it lights the side of the city the salvo camera looks at), lit windows, sodium street lamps with pools
// of light on the roads, traffic lights at the junctions of the main roads, the city's glow on the horizon.
// set(true) switches the world to night, set(false) puts the day back exactly as it was.
// cutPower(pred) / setCutLevel(v) / restoreGrid(): the lamps and traffic lights of a part of the city lose
// power (the cyber attack on the grid, blackout.js).
import * as THREE from 'three'
import { M } from './materials.js'
import { softSprite } from './textures.js'
import { CLASSES } from './roads.js'

// a traffic light's lit lens (HDR: it blooms a little); off = black
const LENS = { red: new THREE.Color(5.2, 0.28, 0.16), amber: new THREE.Color(5.2, 2.5, 0.2), green: new THREE.Color(0.25, 4.4, 1.7), off: new THREE.Color(0, 0, 0) }
const LENS_Y = { red: 5.12, amber: 4.76, green: 4.4, off: 4.76 }
const CYCLE = 64 // seconds: green 28, amber 3, red 33 (the cross street the other way round)

const SKY_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4( position, 1.0 );
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  gl_Position.z = gl_Position.w; // always at the far plane
}`
const SKY_FRAG = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uGlow;
uniform vec3 uMoon;
varying vec3 vWorld;
float h3( vec3 p ) { return fract( sin( dot( p, vec3( 127.1, 311.7, 74.7 ) ) ) * 43758.5453 ); }
void main() {
  vec3 d = normalize( vWorld - cameraPosition );
  float h = d.y;
  vec3 col = mix( uHorizon, uTop, smoothstep( -0.02, 0.5, h ) );
  // the city's light on the haze, strongest towards the city centre and low on the horizon
  vec3 toC = normalize( vec3( -cameraPosition.x, 0.0, -cameraPosition.z ) + vec3( 1e-3 ) );
  float towards = 0.55 + 0.45 * max( dot( normalize( vec3( d.x, 0.0, d.z ) ), toC ), 0.0 );
  col += uGlow * exp( -max( h, 0.0 ) * 14.0 ) * towards;
  // stars
  vec3 p = d * 380.0;
  vec3 c = floor( p );
  float r = h3( c );
  if ( r > 0.9955 && h > 0.02 ) {
    vec3 sp = c + 0.5 + ( vec3( h3( c + 1.3 ), h3( c + 2.7 ), h3( c + 5.1 ) ) - 0.5 ) * 0.5;
    float dd = length( p - sp );
    float b = ( r - 0.9955 ) / 0.0045;
    col += vec3( 0.95, 0.97, 1.0 ) * smoothstep( 0.32, 0.0, dd ) * ( 0.25 + 1.6 * b * b ) * smoothstep( 0.02, 0.3, h );
  }
  // the moon and its halo
  float m = dot( d, uMoon );
  col += vec3( 1.0, 0.97, 0.9 ) * smoothstep( 0.99988, 0.99993, m ) * 1.7;
  col += vec3( 0.55, 0.6, 0.75 ) * pow( max( m, 0.0 ), 2000.0 ) * 0.22 + vec3( 0.2, 0.24, 0.32 ) * pow( max( m, 0.0 ), 60.0 ) * 0.08;
  col = mix( col, uHorizon * 0.8, smoothstep( 0.0, -0.1, h ) );
  gl_FragColor = vec4( col, 1.0 );
}`

const MOON_DIR = new THREE.Vector3(-0.38, 0.7, 0.6).normalize()

export class NightLook {
  constructor(world) {
    this.world = world
    this.on = false
    this.day = null
    this.colors = { top: new THREE.Color(0.012, 0.026, 0.075), horizon: new THREE.Color(0.05, 0.075, 0.14), glow: new THREE.Color(0.12, 0.08, 0.045) }
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(40000, 48, 24),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, depthTest: false,
        uniforms: { uTop: { value: this.colors.top }, uHorizon: { value: this.colors.horizon }, uGlow: { value: this.colors.glow.clone() }, uMoon: { value: MOON_DIR } },
      }),
    )
    sky.frustumCulled = false
    sky.renderOrder = -10
    sky.visible = false
    sky.name = 'night-sky'
    world.scene.add(sky)
    this.sky = sky
    this.lamps = null
  }

  // lamp heads from the instanced lamp posts of the city (city.js lampGeometry: head at (2.2, 8.82, 0))
  _buildLamps() {
    const heads = []
    const m = new THREE.Matrix4(), v = new THREE.Vector3()
    for (const o of this.world.city.group.children) {
      if (!o.isInstancedMesh || o.material !== M.pole) continue
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m)
        heads.push(v.set(2.2, 8.7, 0).applyMatrix4(m).clone())
      }
    }
    const g = new THREE.Group()
    g.name = 'street-lamps'
    // the bulbs (bright enough to bloom a little)
    const bulb = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 3.1, 1.2) }), heads.length)
    // the pools of light on the road under them
    const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: softSprite(), color: new THREE.Color(0.75, 0.46, 0.17), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
    }), heads.length)
    pool.renderOrder = 1
    const q = new THREE.Quaternion(), s = new THREE.Vector3()
    const lit = new THREE.Color(1, 1, 1) // per lamp: white = lit, black = no power (cutPower)
    heads.forEach((p, i) => {
      m.compose(p, q, s.set(1, 1, 1)); bulb.setMatrixAt(i, m)
      m.compose(v.set(p.x, 0.25, p.z), q, s.set(34, 1, 34)); pool.setMatrixAt(i, m)
      bulb.setColorAt(i, lit); pool.setColorAt(i, lit)
    })
    for (const x of [bulb, pool]) { x.computeBoundingSphere(); g.add(x) }
    this.bulbs = bulb
    this.pools = pool
    this.heads = heads
    this._buildSignals(g)
    this.world.scene.add(g)
    g.visible = false
    this.lamps = g
    this.lampCount = heads.length
  }

  // traffic lights at the junctions of the main roads (OSM tertiary and up): an OSM node where two
  // different roads (two names) meet with three arms or more. Not where a road just goes on (a new OSM
  // way, a new name), not where a carriageway splits, and not at roundabouts, which have no lights (Beer
  // Sheva has many: rings named "כיכר ...", or short unnamed ring segments). Dual carriageways cross at up
  // to four nodes: one junction, at their middle. Two posts on opposite corners, each with one lit lens
  // that cycles red, green, amber.
  _buildSignals(g) {
    const at = new Map()
    for (const r of this.world.map.roads) {
      if (r.cls < 2 || !r.keys) continue
      for (let i = 0; i < r.pts.length; i++) {
        let n = at.get(r.keys[i])
        if (!n) at.set(r.keys[i], (n = { x: r.pts[i].x, z: r.pts[i].y, ways: [], arms: 0, dir: 0 }))
        if (!n.ways.length) { const j = i > 0 ? i - 1 : i + 1; n.dir = Math.atan2(r.pts[i].y - r.pts[j].y, r.pts[i].x - r.pts[j].x) }
        const arms = (i > 0 ? 1 : 0) + (i < r.pts.length - 1 ? 1 : 0)
        n.ways.push({ r, arms })
        n.arms += arms
      }
    }
    const junction = (n) => n.arms >= 3 && !n.ways.some((w) => /^כיכר/.test(w.r.name)) && new Set(n.ways.map((w) => w.r.name).filter(Boolean)).size >= 2
    const nodes = []
    for (const c of [...at.values()].filter(junction).sort((a, b) => b.arms - a.arms)) {
      let n = nodes.find((q) => Math.hypot(q.x0 - c.x, q.z0 - c.z) < 45)
      if (!n) nodes.push((n = { x0: c.x, z0: c.z, dir: c.dir, parts: [], byName: new Map(), w: 0 }))
      n.parts.push(c)
      for (const { r, arms } of c.ways) {
        if (r.name) n.byName.set(r.name, (n.byName.get(r.name) || 0) + arms)
        n.w = Math.max(n.w, CLASSES[r.cls].width)
      }
    }
    // every street near a junction (the posts stand on none of them)
    const boxes = this.world.map.roads.map((r) => {
      const b = { r, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
      for (const p of r.pts) { b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x); b.z0 = Math.min(b.z0, p.y); b.z1 = Math.max(b.z1, p.y) }
      return b
    })
    for (const n of nodes) {
      n.x = n.parts.reduce((s, p) => s + p.x, 0) / n.parts.length
      n.z = n.parts.reduce((s, p) => s + p.z, 0) / n.parts.length
      // the roads that cross first (most arms), not a road that only changes its name there
      n.names = [...n.byName.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
      // the two posts: on opposite corners, past the carriageways (dual carriageways: past all of them),
      // turned until neither stands on a street (roads do not always cross square)
      const ux = Math.cos(n.dir), uz = Math.sin(n.dir)
      let ea = 0, eb = 0
      for (const p of n.parts) {
        const dx = p.x - n.x, dz = p.z - n.z
        ea = Math.max(ea, Math.abs(dx * ux + dz * uz)); eb = Math.max(eb, Math.abs(dz * ux - dx * uz))
      }
      const da = ea + n.w / 2 + 2.4, db = eb + n.w / 2 + 2.4, rad = Math.hypot(da, db)
      const toSeg = (x, z, a, b) => {
        const vx = b.x - a.x, vz = b.y - a.y
        const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.y) * vz) / (vx * vx + vz * vz || 1)))
        return Math.hypot(a.x + t * vx - x, a.y + t * vz - z)
      }
      const segs = [], R = rad + 20
      for (const { r, x0, x1, z0, z1 } of boxes) {
        if (x0 > n.x + R || x1 < n.x - R || z0 > n.z + R || z1 < n.z - R) continue
        for (let i = 1; i < r.pts.length; i++) {
          if (toSeg(n.x, n.z, r.pts[i - 1], r.pts[i]) < R) segs.push([r.pts[i - 1], r.pts[i], CLASSES[r.cls].width / 2])
        }
      }
      const clear = (x, z) => {
        let c = Infinity
        for (const [a, b, hw] of segs) c = Math.min(c, toSeg(x, z, a, b) - hw)
        return c
      }
      let best = null
      for (let k = 0; k < 12 && !(best && best.c >= 2); k++) {
        const th = n.dir + Math.atan2(db, da) + (k * Math.PI) / 12
        const cx = Math.cos(th) * rad, cz = Math.sin(th) * rad
        const c = Math.min(clear(n.x + cx, n.z + cz), clear(n.x - cx, n.z - cz))
        if (!best || c > best.c) best = { c, cx, cz }
      }
      n.corner = [best.cx, best.cz]
      delete n.parts; delete n.byName
    }
    const posts = []
    nodes.forEach((n, ni) => {
      const phase = (((ni * 2654435761) >>> 0) % 1000) / 1000 * CYCLE
      for (const sg of [1, -1]) {
        const x = n.x + sg * n.corner[0], z = n.z + sg * n.corner[1]
        // the lens faces the junction
        const fx = n.x - x, fz = n.z - z, fl = Math.hypot(fx, fz) || 1
        posts.push({ node: ni, x, z, lx: x + (fx / fl) * 0.22, lz: z + (fz / fl) * 0.22, yaw: Math.atan2(fx, fz), shift: sg > 0 ? 0 : CYCLE / 2, phase, state: null })
      }
    })
    const n = posts.length
    const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.1, 4.3, 6).translate(0, 2.15, 0), M.pole, n)
    const head = new THREE.InstancedMesh(new THREE.BoxGeometry(0.38, 1.12, 0.3).translate(0, 4.76, 0), new THREE.MeshStandardMaterial({ color: 0x23272b, roughness: 0.6, metalness: 0.3 }), n)
    const lens = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.15, 0), new THREE.MeshBasicMaterial({ color: 0xffffff }), n)
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), Y = new THREE.Vector3(0, 1, 0)
    posts.forEach((s, i) => {
      m.compose(p.set(s.x, 0, s.z), q.setFromAxisAngle(Y, s.yaw), one)
      pole.setMatrixAt(i, m); head.setMatrixAt(i, m)
      m.compose(p.set(s.lx, LENS_Y.amber, s.lz), q.identity(), one); lens.setMatrixAt(i, m)
      lens.setColorAt(i, LENS.off)
    })
    for (const x of [pole, head, lens]) { x.computeBoundingSphere(); g.add(x) }
    this.signals = { nodes, posts, lens, t: 0, next: 0 }
  }

  // per frame at night: the traffic lights change (a few times a second is enough)
  update(dt) {
    const S = this.signals
    if (!S || !this.on) return
    S.t += dt
    if (S.t < S.next) return
    S.next = S.t + 0.25
    const cut = this.cut
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1)
    let dirty = false
    S.posts.forEach((s, i) => {
      let st
      if (cut && cut.level < 0.5 && cut.signals.has(s.node)) st = 'off'
      else {
        const u = (S.t + s.phase + s.shift) % CYCLE
        st = u < 28 ? 'green' : u < 31 ? 'amber' : 'red'
      }
      if (st === s.state) return
      s.state = st
      S.lens.setColorAt(i, LENS[st])
      m.compose(p.set(s.lx, LENS_Y[st], s.lz), q, one)
      S.lens.setMatrixAt(i, m)
      dirty = true
    })
    if (dirty) { S.lens.instanceColor.needsUpdate = true; S.lens.instanceMatrix.needsUpdate = true }
  }

  // the junctions with traffic lights where pred(x, z): { x, z, names (the roads that meet there) }
  junctions(pred) {
    if (!this.lamps) this._buildLamps()
    return this.signals.nodes.filter((n) => pred(n.x, n.z))
  }

  // ---- the power grid: pred(x, z) true where the power is cut. setCutLevel(1) lit ... 0 dark (a flicker
  // goes in between); restoreGrid() puts every lamp and traffic light back.
  cutPower(pred) {
    if (!this.lamps) this._buildLamps()
    this.restoreGrid()
    const lamps = []
    this.heads.forEach((h, i) => { if (pred(h.x, h.z)) lamps.push(i) })
    const signals = new Set()
    this.signals.nodes.forEach((n, i) => { if (pred(n.x, n.z)) signals.add(i) })
    this.cut = { lamps, signals, level: 1 }
    return { lamps: lamps.length, signals: signals.size, nodes: this.signals.nodes.filter((n, i) => signals.has(i)) }
  }

  setCutLevel(v) {
    const c = this.cut
    if (!c || c.level === v) return
    c.level = v
    const col = new THREE.Color(v, v, v)
    for (const i of c.lamps) { this.bulbs.setColorAt(i, col); this.pools.setColorAt(i, col) }
    this.bulbs.instanceColor.needsUpdate = true
    this.pools.instanceColor.needsUpdate = true
    // the city's light on the haze: a little less of it while half the city is dark
    this.sky.material.uniforms.uGlow.value.copy(this.colors.glow).multiplyScalar(0.62 + 0.38 * v)
    if (this.signals) this.signals.next = 0
  }

  restoreGrid() {
    if (!this.cut) return
    this.setCutLevel(1)
    this.cut = null
    this.sky.material.uniforms.uGlow.value.copy(this.colors.glow)
  }

  set(on) {
    if (on === this.on) return
    const w = this.world
    if (!this.day) {
      this.day = {
        exposure: w.renderer.toneMappingExposure,
        sunColor: w.sun.color.clone(), sunI: w.sun.intensity, sunDir: w.sunDir.clone(),
        hemiSky: w.hemi.color.clone(), hemiGround: w.hemi.groundColor.clone(), hemiI: w.hemi.intensity,
        fog: w.fog.color.clone(), baseFog: w.baseFog, env: w.scene.environmentIntensity,
        bloom: w.bloom.strength, bloomR: w.bloom.radius,
        facades: [],
      }
      w.scene.traverse((o) => {
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
        for (const mt of mats) if (mt.userData?.u?.uBay && !this.day.facades.some((f) => f.m === mt)) this.day.facades.push({ m: mt, e: mt.emissiveIntensity })
      })
    }
    if (on && !this.lamps) this._buildLamps()
    const D = this.day
    this.on = on
    w.sky.visible = !on
    this.sky.visible = on
    this.lamps.visible = on
    if (on) {
      w.renderer.toneMappingExposure = 1.25
      w.sun.color.set(0xb4c8ff)
      w.sun.intensity = 0.8
      w.sunDir.copy(MOON_DIR)
      w.hemi.color.set(0x5a74b0)
      w.hemi.groundColor.set(0x2a2216)
      w.hemi.intensity = 1.0
      w.fog.color.copy(this.colors.horizon)
      w.baseFog = 0.000058
      w.setHaze(1)
      w.scene.environmentIntensity = 0.1
      w.bloom.strength = 0.85
      w.bloom.radius = 0.6
      for (const f of D.facades) f.m.emissiveIntensity = 1.9
    } else {
      this.restoreGrid()
      w.renderer.toneMappingExposure = D.exposure
      w.sun.color.copy(D.sunColor)
      w.sun.intensity = D.sunI
      w.sunDir.copy(D.sunDir)
      w.hemi.color.copy(D.hemiSky)
      w.hemi.groundColor.copy(D.hemiGround)
      w.hemi.intensity = D.hemiI
      w.fog.color.copy(D.fog)
      w.baseFog = D.baseFog
      w.setHaze(1)
      w.scene.environmentIntensity = D.env
      w.bloom.strength = D.bloom
      w.bloom.radius = D.bloomR
      for (const f of D.facades) f.m.emissiveIntensity = f.e
    }
  }
}
