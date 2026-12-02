// Renderer, sky, sun, haze, ground and hills, post-processing, camera + controls.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { Sky } from 'three/addons/objects/Sky.js'
import { groundMaterial } from './materials.js'
import { makeNoise, clamp, easeInOut, rng } from './geo.js'
import { buildCity } from './city.js'
import { buildLandmarks, specialIds, oldCityOf } from './landmarks.js'
import { RoadNetwork, buildRoadMeshes } from './roads.js'
import { addPlaceLabels } from './markers.js'

const HAZE = new THREE.Color('#cdc4b2')

// final grade in display space: a little contrast and saturation, soft vignette
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uContrast: { value: 1.07 }, uSat: { value: 1.14 }, uVig: { value: 0.32 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uContrast; uniform float uSat; uniform float uVig; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, uSat);
      col = (col - 0.5) * uContrast + 0.5;
      vec2 d = vUv - 0.5;
      col *= 1.0 - uVig * dot(d, d) * 1.7;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
}
// 11:40 in December, Beer Sheva: the sun stands low in the south (~36 deg)
const SUN_DIR = new THREE.Vector3(-0.22, 0.53, 0.82).normalize()

export class World {
  constructor(container) {
    this.container = container
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight)
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false }))
    this.maxPR = Math.min(window.devicePixelRatio || 1, 1.5)
    this.pr = this.maxPR
    renderer.setPixelRatio(this.pr)
    renderer.setSize(w, h)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.0
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap // PCFSoftShadowMap was removed in r18x; PCF + radius gives soft edges
    renderer.domElement.className = 'gl'
    container.appendChild(renderer.domElement)

    const scene = (this.scene = new THREE.Scene())
    this.fog = new THREE.FogExp2(HAZE.clone(), 0.000082)
    this.baseFog = 0.000082
    scene.fog = this.fog
    scene.background = HAZE.clone()

    this.camera = new THREE.PerspectiveCamera(45, w / h, 2, 70000)
    this.camera.position.set(-1900, 2100, 3300)

    this.labels = new CSS2DRenderer()
    this.labels.setSize(w, h)
    this.labels.domElement.className = 'labels'
    container.appendChild(this.labels.domElement)

    const controls = (this.controls = new OrbitControls(this.camera, renderer.domElement))
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.maxPolarAngle = Math.PI * 0.46
    controls.minDistance = 35
    controls.maxDistance = 9500
    controls.screenSpacePanning = false
    controls.zoomToCursor = true
    controls.target.set(550, 0, -250)
    controls.update()

    this._sky()
    this._lights()

    // post: MSAA HDR target -> bloom (HDR threshold: only fire, emergency lights, markers) -> ACES output
    const rt = new THREE.WebGLRenderTarget(w * this.pr, h * this.pr, { type: THREE.HalfFloatType, samples: 4 })
    this.composer = new EffectComposer(renderer, rt)
    this.composer.setPixelRatio(this.pr)
    this.composer.setSize(w, h)
    this.composer.addPass(new RenderPass(scene, this.camera))
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.7, 0.5, 1.05)
    this.composer.addPass(this.bloom)
    this.composer.addPass(new OutputPass())
    this.grade = new ShaderPass(GradeShader)
    this.composer.addPass(this.grade)

    this.fly = null
    this.shake = 0
    this.t = 0
    this.skyLook = false // missile salvo: the camera may look up at the sky (never below the ground)
    this.frameTimes = []
    new ResizeObserver(() => this.resize()).observe(container)
  }

  _sky() {
    const sky = (this.sky = new Sky())
    sky.scale.setScalar(50000)
    const u = sky.material.uniforms
    u.turbidity.value = 8.5
    u.rayleigh.value = 1.35
    u.mieCoefficient.value = 0.0055
    u.mieDirectionalG.value = 0.84
    u.cloudCoverage.value = 0.16
    u.cloudDensity.value = 0.28
    u.cloudElevation.value = 0.55
    u.sunPosition.value.copy(SUN_DIR)
    u.uHaze = { value: this.fog.color }
    u.uScale = { value: 0.62 }
    sky.material.fragmentShader = sky.material.fragmentShader
      .replace('uniform float time;', 'uniform float time;\nuniform vec3 uHaze;\nuniform float uScale;')
      .replace('gl_FragColor = vec4( texColor, 1.0 );', `
        vec3 c = texColor * uScale;
        float m = max( max( c.r, c.g ), c.b );
        if ( m > 0.5 ) c *= ( 0.5 + 0.42 * ( 1.0 - exp( -( m - 0.5 ) / 0.42 ) ) ) / m;
        float hz = 1.0 - smoothstep( -0.03, 0.16, direction.y );
        c = mix( c, uHaze, hz * 0.9 );
        gl_FragColor = vec4( c, 1.0 );`)
    // environment lighting from the sky (no sun disc)
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    const envScene = new THREE.Scene()
    u.showSunDisc.value = 0
    envScene.add(sky)
    this.scene.environment = pmrem.fromScene(envScene, 0.02, 1, 60000).texture
    this.scene.environmentIntensity = 0.62
    u.showSunDisc.value = 1
    this.scene.add(sky)
    this.scene.background = null
  }

  _lights() {
    this.sunDir = SUN_DIR.clone() // the moon at night (night.js)
    const sun = (this.sun = new THREE.DirectionalLight(0xfff0db, 3.1))
    sun.castShadow = true
    sun.shadow.mapSize.set(4096, 4096)
    sun.shadow.bias = -0.00035
    sun.shadow.normalBias = 0.5
    sun.shadow.radius = 2.2
    sun.shadow.camera.near = 10
    sun.shadow.camera.far = 9000
    this.scene.add(sun, sun.target)
    this.hemi = new THREE.HemisphereLight(0xd8e4ef, 0xb59a76, 0.22)
    this.scene.add(this.hemi)
    // two point lights, reserved for the fire and the substation sparks (a fixed count: no shader
    // recompiles; every light costs every pixel). The others are stubs so scenes can still set them.
    this.fireLight = new THREE.PointLight(0xff7a2a, 0, 160, 1.6)
    this.flashLight = new THREE.PointLight(0x9fd8ff, 0, 260, 1.4)
    this.scene.add(this.fireLight, this.flashLight)
    this.fireLight2 = new THREE.Object3D()
    this.fireLight2.intensity = 0
    this.siteLight = new THREE.Object3D()
    this.siteLight.intensity = 0
    // a small pool for the missile salvo (flashes of interceptions and impacts, fires); dark otherwise.
    // Created here and only switched on/off with the scenario (missilerun.js), so that the count of
    // lights, and with it every shader, never changes while a scenario plays. Off: the earthquake as before.
    this.lightPool = [0, 1, 2, 3].map(() => {
      const L = new THREE.PointLight(0xffffff, 0, 0, 2)
      L.visible = false
      this.scene.add(L)
      return L
    })
  }

  populate(layout, map) {
    this.map = map
    this.oldCity = oldCityOf(map)
    const special = specialIds(layout, map)
    this.net = RoadNetwork.fromRoads(map.roads, 1)
    this._ground(map)
    this.scene.add(buildRoadMeshes(map.roads))
    this.city = buildCity(map, this.scene, { special, oldCity: this.oldCity })
    this.lm = buildLandmarks(map, layout, this.scene, { net: this.net, roadIdx: this.city.roadIdx })
    this.placeLabels = addPlaceLabels(this.scene, this.lm.labels)
    return this
  }

  // ground: desert, a soft "city" tint around the real buildings and streets, parks and campuses
  _ground(map) {
    const S = 6400, N = 2048
    const c = document.createElement('canvas')
    c.width = c.height = N
    const ctx = c.getContext('2d')
    const P = (x, z) => [(x / S + 0.5) * N, (z / S + 0.5) * N]
    // desert with large-scale variation
    const nz = document.createElement('canvas')
    nz.width = nz.height = 256
    const nctx = nz.getContext('2d'), img = nctx.createImageData(256, 256)
    const noise = makeNoise(21)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const x = (i / 256 - 0.5) * S, z = (j / 256 - 0.5) * S
      const n1 = noise.fbm(x * 0.0009, z * 0.0009, 4), n2 = noise(x * 0.006, z * 0.006)
      const o = (j * 256 + i) * 4
      img.data[o] = 200 - n1 * 36 + n2 * 10; img.data[o + 1] = 177 - n1 * 34 + n2 * 9; img.data[o + 2] = 136 - n1 * 30 + n2 * 8; img.data[o + 3] = 255
    }
    nctx.putImageData(img, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(nz, 0, 0, N, N)
    // built-up area: footprints and streets, dilated and blurred by down/up-sampling
    const M = 640, mk = document.createElement('canvas')
    mk.width = mk.height = M
    const m = mk.getContext('2d')
    const Q = (x, z) => [(x / S + 0.5) * M, (z / S + 0.5) * M]
    m.fillStyle = m.strokeStyle = 'rgb(176,168,152)'
    m.lineWidth = 3
    m.lineJoin = 'round'
    for (const b of map.buildings) {
      m.beginPath()
      b.pts.forEach((p, i) => { const [x, y] = Q(p.x, p.y); i ? m.lineTo(x, y) : m.moveTo(x, y) })
      m.closePath(); m.fill(); m.stroke()
    }
    m.lineWidth = 2
    for (const r of map.roads) {
      if (r.cls < 1) continue
      m.beginPath()
      r.pts.forEach((p, i) => { const [x, y] = Q(p.x, p.y); i ? m.lineTo(x, y) : m.moveTo(x, y) })
      m.stroke()
    }
    const small = document.createElement('canvas')
    small.width = small.height = 160
    const sctx = small.getContext('2d')
    sctx.imageSmoothingQuality = 'high'
    sctx.drawImage(mk, 0, 0, 160, 160)
    ctx.globalAlpha = 0.85
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(small, 0, 0, N, N)
    ctx.globalAlpha = 0.55
    ctx.drawImage(mk, 0, 0, N, N)
    ctx.globalAlpha = 1
    const poly = (pts, fill, alpha = 1) => {
      ctx.globalAlpha = alpha
      ctx.fillStyle = fill
      ctx.beginPath()
      pts.forEach((p, i) => { const [x, y] = P(p.x, p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y) })
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = 1
    }
    for (const a of map.areas) poly(a.pts, a.kind === 'hospital' ? 'rgb(190,184,172)' : 'rgb(196,188,170)', 0.7)
    const GREEN = { park: 'rgb(112,134,80)', garden: 'rgb(104,130,74)', grass: 'rgb(122,140,84)', recreation_ground: 'rgb(126,138,86)', pitch: 'rgb(98,128,78)', cemetery: 'rgb(140,142,118)' }
    for (const g of map.green) poly(g.pts, GREEN[g.kind] || GREEN.park, 0.92)
    const macro = new THREE.CanvasTexture(c)
    macro.colorSpace = THREE.SRGBColorSpace
    macro.flipY = false
    macro.wrapS = macro.wrapT = THREE.ClampToEdgeWrapping
    macro.anisotropy = 8
    const det = detailTexture()
    det.repeat.set(60000 / 36, 60000 / 36)
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), groundMaterial(det, macro, S))
    ground.receiveShadow = true
    this.scene.add(ground)
    this.ground = ground

    // Negev hills on the horizon
    const hills = new THREE.RingGeometry(6200, 32000, 220, 34)
    hills.rotateX(-Math.PI / 2)
    const hp = hills.attributes.position
    const cols = new Float32Array(hp.count * 3)
    const hn = makeNoise(5)
    const ca = new THREE.Color('#cdb089'), cb = new THREE.Color('#a8885f'), cc = new THREE.Color()
    for (let i = 0; i < hp.count; i++) {
      const x = hp.getX(i), z = hp.getZ(i)
      const r = Math.hypot(x, z)
      const rise = clamp((r - 6200) / 5200, 0, 1)
      const n = hn.fbm(x * 0.00026 + 9, z * 0.00026, 5)
      const ridge = 1 - Math.abs(hn(x * 0.00012, z * 0.00012) * 2 - 1)
      hp.setY(i, Math.pow(rise, 1.6) * (50 + n * 300 + ridge * 230) - 2)
      cc.copy(ca).lerp(cb, clamp(n * 1.2 - 0.2, 0, 1))
      cols.set([cc.r, cc.g, cc.b], i * 3)
    }
    hills.setAttribute('color', new THREE.BufferAttribute(cols, 3))
    hills.computeVertexNormals()
    this.scene.add(new THREE.Mesh(hills, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })))
  }

  // shift the picture left so what the camera looks at is centred in the part not covered by the
  // report log on the right
  setViewShift(px) {
    if (Math.abs((this.viewShift || 0) - px) < 1) return
    this.viewShift = px
    this.resize()
  }

  resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight)
    this.camera.aspect = w / h
    if (this.viewShift) this.camera.setViewOffset(w, h, this.viewShift, 0, w, h)
    else this.camera.clearViewOffset()
    this.camera.updateProjectionMatrix()
    this.renderer.setPixelRatio(this.pr)
    this.renderer.setSize(w, h)
    this.composer.setPixelRatio(this.pr)
    this.composer.setSize(w, h)
    this.bloom.setSize(w * this.pr, h * this.pr)
    this.labels.setSize(w, h)
  }

  flyTo({ pos, target }, dur = 1.8) {
    this.fly = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos.clone(), t1: target.clone(), u: 0, dur }
  }

  get flying() { return !!this.fly }

  setHaze(k) {
    this.fog.density = this.baseFog * k
  }

  update(dt) {
    this.t += dt
    const { camera, controls } = this
    if (this.fly) {
      const f = this.fly
      f.u = Math.min(1, f.u + dt / f.dur)
      const e = easeInOut(f.u)
      // arc the camera up a little on long flights
      const lift = Math.sin(e * Math.PI) * Math.min(600, f.p0.distanceTo(f.p1) * 0.18)
      camera.position.lerpVectors(f.p0, f.p1, e)
      camera.position.y += lift
      controls.target.lerpVectors(f.t0, f.t1, e)
      if (f.u >= 1) this.fly = null
    }
    if (this.skyLook) {
      // look up at the sky as far as the camera stays ~12 m above the ground
      const tg = controls.target, d = Math.max(1, camera.position.distanceTo(tg))
      controls.maxPolarAngle = Math.min(Math.PI * 0.94, Math.acos(clamp((12 - tg.y) / d, -1, 1)))
    }
    controls.update()
    this.sky.material.uniforms.time.value = this.t
    // sun shadow follows what the camera looks at
    const tgt = controls.target
    const dist = camera.position.distanceTo(tgt)
    const half = clamp(dist * 0.7, 260, 2600)
    const sc = this.sun.shadow.camera
    if (Math.abs(sc.right - half) > 1) {
      sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half
      sc.updateProjectionMatrix()
    }
    const step = (half * 2) / 4096
    const cx = Math.round(tgt.x / step) * step, cz = Math.round(tgt.z / step) * step
    this.sun.target.position.set(cx, 0, cz)
    const sd = this.sunDir
    this.sun.position.set(cx + sd.x * 4000, sd.y * 4000, cz + sd.z * 4000)
  }

  render(dt) {
    const { camera } = this
    // camera shake (quake): offset, render, restore
    let saved = null
    if (this.shake > 0.001) {
      saved = { p: camera.position.clone(), q: camera.quaternion.clone() }
      const d = camera.position.distanceTo(this.controls.target)
      const a = this.shake, t = this.t
      const n = (f, ph) => Math.sin(t * f + ph) * 0.6 + Math.sin(t * f * 2.31 + ph * 1.7) * 0.4
      camera.position.x += n(23, 0) * d * 0.006 * a
      camera.position.y += n(19, 2) * d * 0.004 * a
      camera.position.z += n(27, 4) * d * 0.006 * a
      camera.rotateZ(n(17, 1) * 0.012 * a)
      camera.rotateX(n(21, 3) * 0.008 * a)
    }
    this.composer.render(dt)
    this.labels.render(this.scene, camera)
    if (saved) { camera.position.copy(saved.p); camera.quaternion.copy(saved.q) }
    // adaptive resolution, measured on real frame times of a visible page only
    const nowMs = performance.now()
    const ft = this._lastFrame ? (nowMs - this._lastFrame) / 1000 : 0
    this._lastFrame = nowMs
    if (!document.hidden && ft > 0 && ft < 0.2) this.frameTimes.push(ft)
    if (this.frameTimes.length >= 120) {
      const sorted = this.frameTimes.slice().sort((a, b) => a - b)
      const med = sorted[sorted.length >> 1]
      this.frameTimes = []
      if (med > 0.021 && this.pr > 1) { this.pr = Math.max(1, this.pr - 0.25); this.resize() }
      else if (med < 0.0125 && this.pr < this.maxPR) { this.pr = Math.min(this.maxPR, this.pr + 0.25); this.resize() }
    }
  }
}

function detailTexture() {
  const N = 256
  const c = document.createElement('canvas')
  c.width = c.height = N
  const ctx = c.getContext('2d')
  const img = ctx.createImageData(N, N)
  const r = rng(12)
  const g = new Float32Array(32 * 32).map(() => r())
  const at = (i, j) => g[((j + 32) % 32) * 32 + ((i + 32) % 32)]
  const vn = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    return at(xi, yi) * (1 - sx) * (1 - sy) + at(xi + 1, yi) * sx * (1 - sy) + at(xi, yi + 1) * (1 - sx) * sy + at(xi + 1, yi + 1) * sx * sy
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v = vn((i / N) * 8, (j / N) * 8) * 0.5 + vn((i / N) * 32, (j / N) * 32) * 0.3 + r() * 0.2
    const o = (j * N + i) * 4
    const k = Math.round(v * 255)
    img.data[o] = img.data[o + 1] = img.data[o + 2] = k
    img.data[o + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.NoColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = 8
  return t
}
