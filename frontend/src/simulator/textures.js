// Canvas-generated textures (no image files: the page runs offline).
import * as THREE from 'three'
import { rng } from './geo.js'

const canvas = (w, h) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function toTexture(c, { srgb = true, repeat = true, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = aniso
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.needsUpdate = true
  return t
}

// periodic value noise for tileable canvases
function periodicNoise(seed, period) {
  const r = rng(seed)
  const g = new Float32Array(period * period).map(() => r())
  const at = (i, j) => g[((j % period) + period) % period * period + (((i % period) + period) % period)]
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }
}

function noiseFill(ctx, w, h, seed, base, amp, scales = [4, 8, 16, 32, 64]) {
  const img = ctx.getImageData(0, 0, w, h)
  const ns = scales.map((s, i) => [s, periodicNoise(seed + i * 17, s)])
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0, norm = 0, a = 1
      for (const [s, n] of ns) { v += a * n((x / w) * s, (y / h) * s); norm += a; a *= 0.62 }
      v = v / norm - 0.5
      const i = (y * w + x) * 4
      img.data[i] = base[0] + v * amp[0]
      img.data[i + 1] = base[1] + v * amp[1]
      img.data[i + 2] = base[2] + v * amp[2]
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
}

// --- ground --------------------------------------------------------------------------------

export function sandTexture() {
  const c = canvas(512, 512), ctx = c.getContext('2d')
  noiseFill(ctx, 512, 512, 11, [196, 172, 136], [70, 62, 52], [3, 7, 16, 40, 96])
  const r = rng(5)
  for (let i = 0; i < 2600; i++) {
    const x = r() * 512, y = r() * 512, s = r() * 1.6 + 0.4, d = r() < 0.5
    ctx.fillStyle = d ? `rgba(120,96,70,${0.25 + r() * 0.3})` : `rgba(238,224,196,${0.25 + r() * 0.3})`
    ctx.fillRect(x, y, s, s)
  }
  return toTexture(c)
}

export function pavingTexture() {
  const c = canvas(256, 256), ctx = c.getContext('2d')
  noiseFill(ctx, 256, 256, 23, [190, 184, 172], [40, 38, 34], [4, 16, 32])
  ctx.strokeStyle = 'rgba(110,104,96,.35)'
  ctx.lineWidth = 1
  for (let i = 0; i <= 256; i += 16) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke()
  }
  return toTexture(c)
}

// --- roads ---------------------------------------------------------------------------------
// The canvas width spans the road width (W metres); 512 px along the road = REPEAT metres.
export const ROAD_REPEAT = 24

export function roadTexture(kind, W) {
  const c = canvas(256, 512), ctx = c.getContext('2d')
  const old = kind === 'oldstreet'
  noiseFill(ctx, 256, 512, kind.length * 31, old ? [176, 162, 140] : [96, 95, 93], old ? [44, 40, 34] : [36, 36, 34], [4, 12, 32, 64])
  const px = 256 / W, py = 512 / ROAD_REPEAT
  const X = (m) => m * px
  const solid = (m, col = 'rgba(236,236,228,.92)', wM = 0.16) => { ctx.fillStyle = col; ctx.fillRect(X(m) - (wM * px) / 2, 0, Math.max(1.5, wM * px), 512) }
  const dashed = (m, dash = 4, gap = 8, col = 'rgba(236,236,228,.9)') => {
    ctx.fillStyle = col
    for (let y = 0; y < ROAD_REPEAT; y += dash + gap) ctx.fillRect(X(m) - Math.max(1.5, 0.15 * px) / 2, y * py, Math.max(1.5, 0.15 * px), dash * py)
  }
  if (old) {
    ctx.strokeStyle = 'rgba(90,80,66,.35)'
    for (let y = 0; y < 512; y += 10) for (let x = (y / 10) % 2 ? 0 : 7; x < 256; x += 14) ctx.strokeRect(x, y, 14, 10)
    return toTexture(c)
  }
  // wear: darker tyre tracks
  ctx.fillStyle = 'rgba(30,30,32,.18)'
  const lanes = kind === 'boulevard' ? [2.9, 7.7, 12.5, 21.4, 26.2, 31] : kind === 'avenue' || kind === 'highway' ? [W * 0.13, W * 0.37, W * 0.63, W * 0.87] : [W * 0.3, W * 0.7]
  for (const l of lanes) { ctx.fillRect(X(l - 0.9), 0, 0.5 * px, 512); ctx.fillRect(X(l + 0.5), 0, 0.5 * px, 512) }
  if (kind === 'boulevard') {
    solid(0.8); solid(W - 0.8)
    dashed(0.5 + 4.83); dashed(0.5 + 9.66)
    dashed(19 + 4.83); dashed(19 + 9.66)
    solid(14.6, 'rgba(232,196,72,.9)'); solid(19.4, 'rgba(232,196,72,.9)')
  } else if (kind === 'avenue' || kind === 'highway') {
    solid(0.7); solid(W - 0.7)
    dashed(W * 0.25); dashed(W * 0.75)
    solid(W / 2 - 0.25, kind === 'highway' ? 'rgba(232,196,72,.92)' : undefined); solid(W / 2 + 0.25, kind === 'highway' ? 'rgba(232,196,72,.92)' : undefined)
  } else if (kind === 'street') {
    dashed(W / 2, 3, 6)
    solid(2.3, 'rgba(236,236,228,.55)', 0.12); solid(W - 2.3, 'rgba(236,236,228,.55)', 0.12)
  }
  return toTexture(c)
}

export function asphaltPlain() {
  const c = canvas(256, 256), ctx = c.getContext('2d')
  noiseFill(ctx, 256, 256, 77, [94, 93, 91], [34, 34, 32], [4, 12, 32])
  return toTexture(c)
}

export function zebraTexture() {
  const c = canvas(256, 64), ctx = c.getContext('2d')
  ctx.fillStyle = 'rgba(0,0,0,0)'
  ctx.clearRect(0, 0, 256, 64)
  ctx.fillStyle = 'rgba(240,240,232,.92)'
  for (let x = 4; x < 256; x += 21) ctx.fillRect(x, 4, 11, 56)
  return toTexture(c, { repeat: false })
}

// --- facades -------------------------------------------------------------------------------
// 512x512 = 8 bays x 8 floors. Walls are near-white so the per-building tint sets the colour.
export const FACADE_CELLS = 8

export function facadeTextures(style, seed = 1) {
  const S = 512, C = S / FACADE_CELLS
  const map = canvas(S, S), em = canvas(S, S), ro = canvas(S, S)
  const m = map.getContext('2d'), e = em.getContext('2d'), g = ro.getContext('2d')
  const r = rng(seed * 97 + style.length)
  const wall = style === 'stone' ? [236, 226, 206] : style === 'tower' ? [226, 228, 230] : [240, 236, 228]
  noiseFill(m, S, S, seed * 13, wall, style === 'stone' ? [26, 24, 22] : [14, 14, 14], [8, 32, 64])
  e.fillStyle = '#000'; e.fillRect(0, 0, S, S)
  g.fillStyle = 'rgb(235,235,235)'; g.fillRect(0, 0, S, S)

  const glass = (x, y, w, h, tone = 0) => {
    const gr = m.createLinearGradient(x, y, x + w * 0.4, y + h)
    gr.addColorStop(0, `rgb(${92 + tone},${110 + tone},${128 + tone})`)
    gr.addColorStop(0.45, `rgb(${46 + tone},${58 + tone},${72 + tone})`)
    gr.addColorStop(1, `rgb(${34 + tone},${42 + tone},${52 + tone})`)
    m.fillStyle = gr
    m.fillRect(x, y, w, h)
    g.fillStyle = 'rgb(46,46,46)'
    g.fillRect(x, y, w, h)
  }
  const lit = (x, y, w, h, p = 0.22, cool = false) => {
    if (r() > p) return
    const k = 0.55 + r() * 0.45
    e.fillStyle = cool ? `rgb(${200 * k},${214 * k},${230 * k})` : `rgb(${255 * k},${196 * k},${120 * k})`
    e.fillRect(x + 1, y + 1, w - 2, h - 2)
  }

  for (let fy = 0; fy < FACADE_CELLS; fy++) {
    for (let bx = 0; bx < FACADE_CELLS; bx++) {
      const x0 = bx * C, y0 = fy * C
      if (style === 'shikun') {
        m.fillStyle = 'rgba(150,140,124,.35)'; m.fillRect(x0, y0 + C - 3, C, 3) // slab line
        const balcony = r() < 0.28
        if (balcony) {
          m.fillStyle = 'rgba(120,110,98,.55)'; m.fillRect(x0 + 6, y0 + 10, C - 12, C - 16)
          glass(x0 + 14, y0 + 13, C - 28, 34)
          lit(x0 + 14, y0 + 13, C - 28, 34)
          m.fillStyle = 'rgba(60,60,62,.85)'
          for (let k = 0; k < 3; k++) m.fillRect(x0 + 6, y0 + C - 22 + k * 5, C - 12, 1.6)
          m.fillRect(x0 + 6, y0 + C - 24, C - 12, 2.5)
        } else {
          const wx = x0 + 19, wy = y0 + 14, ww = 26, wh = 26
          m.fillStyle = 'rgb(248,248,246)'; m.fillRect(wx - 2, wy - 2, ww + 4, wh + 4)
          glass(wx, wy, ww, wh)
          lit(wx, wy, ww, wh)
          const shutter = r()
          if (shutter < 0.45) {
            const hh = wh * (0.3 + r() * 0.7)
            m.fillStyle = 'rgb(214,212,206)'; m.fillRect(wx, wy, ww, hh)
            m.fillStyle = 'rgba(150,148,142,.6)'
            for (let k = 2; k < hh; k += 3) m.fillRect(wx, wy + k, ww, 1)
            g.fillStyle = 'rgb(200,200,200)'; g.fillRect(wx, wy, ww, hh)
            e.fillStyle = '#000'; e.fillRect(wx, wy, ww, hh)
          }
          if (r() < 0.22) { m.fillStyle = 'rgb(232,232,228)'; m.fillRect(wx + 3, wy + wh + 5, 18, 10); m.fillStyle = 'rgba(120,120,120,.6)'; m.fillRect(wx + 5, wy + wh + 7, 14, 1) }
        }
      } else if (style === 'modern') {
        m.fillStyle = 'rgba(170,168,160,.55)'; m.fillRect(x0, y0 + C - 6, C, 6)
        glass(x0 + 8, y0 + 8, C - 16, C - 22, 6)
        lit(x0 + 8, y0 + 8, C - 16, C - 22, 0.2)
        m.fillStyle = 'rgba(250,250,250,.9)'; m.fillRect(x0 + C / 2 - 1, y0 + 8, 2, C - 22)
        if ((bx + fy) % 2 === 0) {
          m.fillStyle = 'rgba(170,200,214,.45)'; m.fillRect(x0, y0 + C - 20, C, 14)
          m.fillStyle = 'rgba(250,250,250,.95)'; m.fillRect(x0, y0 + C - 21, C, 2)
        }
      } else if (style === 'stone') {
        m.fillStyle = 'rgba(150,126,92,.25)'
        for (let k = 6; k < C; k += 8) m.fillRect(x0, y0 + k, C, 1)
        for (let k = 0; k < C; k += 8) for (let q = (k / 8) % 2 ? 6 : 14; q < C; q += 16) m.fillRect(x0 + q, y0 + k, 1, 8)
        if (r() < 0.62) {
          const wx = x0 + 22, wy = y0 + 12, ww = 20, wh = 36
          m.fillStyle = 'rgb(120,100,78)'
          m.beginPath(); m.moveTo(wx - 2, wy + wh + 1); m.lineTo(wx - 2, wy + 8); m.arc(wx + ww / 2, wy + 8, ww / 2 + 2, Math.PI, 0); m.lineTo(wx + ww + 2, wy + wh + 1); m.fill()
          glass(wx, wy + 2, ww, wh - 2, -6)
          lit(wx, wy + 2, ww, wh - 2, 0.25)
          if (r() < 0.5) {
            const col = r() < 0.5 ? 'rgb(72,104,96)' : 'rgb(78,96,120)'
            m.fillStyle = col; m.fillRect(wx, wy + 2, ww, wh - 2)
            m.fillStyle = 'rgba(0,0,0,.25)'; for (let k = 4; k < wh; k += 4) m.fillRect(wx, wy + k, ww, 1)
            e.fillStyle = '#000'; e.fillRect(wx, wy, ww, wh)
            g.fillStyle = 'rgb(210,210,210)'; g.fillRect(wx, wy, ww, wh)
          }
        }
      } else if (style === 'tower') {
        glass(x0 + 2, y0 + 4, C - 4, C - 14, 10)
        lit(x0 + 2, y0 + 4, C - 4, C - 14, 0.34, true)
        m.fillStyle = 'rgba(222,224,226,.95)'; m.fillRect(x0, y0 + C - 10, C, 10)
        m.fillStyle = 'rgba(200,202,206,.9)'; m.fillRect(x0, y0, 3, C)
      } else {
        // office / commercial ribbon windows
        m.fillStyle = 'rgba(160,156,150,.4)'; m.fillRect(x0, y0 + C - 4, C, 4)
        glass(x0, y0 + 14, C, 30, 4)
        lit(x0, y0 + 14, C, 30, 0.25, true)
        m.fillStyle = 'rgba(240,240,240,.9)'; m.fillRect(x0 + C - 2, y0 + 14, 2, 30)
      }
    }
  }
  return {
    map: toTexture(map),
    emissive: toTexture(em),
    rough: toTexture(ro, { srgb: false }),
  }
}

// --- signs, decals, sprites -----------------------------------------------------------------

export function textTexture(text, { w = 512, h = 128, bg = 'rgba(0,0,0,0)', color = '#fff', font = 'bold 72px Arial, sans-serif' } = {}) {
  const c = canvas(w, h), ctx = c.getContext('2d')
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = color; ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.direction = 'rtl'
  ctx.fillText(text, w / 2, h / 2 + 4)
  return toTexture(c, { repeat: false })
}

export function helipadTexture() {
  const c = canvas(256, 256), ctx = c.getContext('2d')
  ctx.fillStyle = '#3d4248'; ctx.fillRect(0, 0, 256, 256)
  ctx.strokeStyle = '#f2f2ee'; ctx.lineWidth = 10
  ctx.beginPath(); ctx.arc(128, 128, 108, 0, Math.PI * 2); ctx.stroke()
  ctx.fillStyle = '#f2f2ee'
  ctx.fillRect(84, 66, 22, 124); ctx.fillRect(150, 66, 22, 124); ctx.fillRect(100, 118, 56, 20)
  return toTexture(c, { repeat: false })
}

export function courtTexture() {
  const c = canvas(512, 256), ctx = c.getContext('2d')
  ctx.fillStyle = '#4f7a63'; ctx.fillRect(0, 0, 512, 256)
  ctx.fillStyle = '#b5583c'; ctx.fillRect(24, 24, 464, 208)
  ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 4
  ctx.strokeRect(24, 24, 464, 208)
  ctx.beginPath(); ctx.moveTo(256, 24); ctx.lineTo(256, 232); ctx.stroke()
  ctx.beginPath(); ctx.arc(256, 128, 36, 0, Math.PI * 2); ctx.stroke()
  ctx.beginPath(); ctx.arc(24, 128, 70, -Math.PI / 2, Math.PI / 2); ctx.stroke()
  ctx.beginPath(); ctx.arc(488, 128, 70, Math.PI / 2, Math.PI * 1.5); ctx.stroke()
  return toTexture(c, { repeat: false })
}

export function crackTexture(seed = 3) {
  const c = canvas(512, 256), ctx = c.getContext('2d')
  ctx.clearRect(0, 0, 512, 256)
  const r = rng(seed)
  ctx.strokeStyle = 'rgba(28,22,18,.95)'
  ctx.lineCap = 'round'
  const crack = (x, y, a, len, w) => {
    ctx.lineWidth = w
    ctx.beginPath(); ctx.moveTo(x, y)
    for (let i = 0; i < len; i++) {
      a += (r() - 0.5) * 0.9
      x += Math.cos(a) * 9; y += Math.sin(a) * 9
      ctx.lineTo(x, y)
      if (r() < 0.12 && w > 1.2) { ctx.stroke(); crack(x, y, a + (r() - 0.5) * 2, len / 2, w * 0.6); ctx.beginPath(); ctx.moveTo(x, y) }
    }
    ctx.stroke()
  }
  for (let i = 0; i < 5; i++) crack(40 + r() * 430, 10 + r() * 40, Math.PI / 2 + (r() - 0.5), 22, 4)
  return toTexture(c, { repeat: false })
}

export function fenceTexture() {
  const c = canvas(128, 64), ctx = c.getContext('2d')
  ctx.clearRect(0, 0, 128, 64)
  ctx.strokeStyle = 'rgba(160,166,170,.95)'; ctx.lineWidth = 1.4
  for (let i = -64; i < 192; i += 8) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 64, 64); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(i, 64); ctx.lineTo(i + 64, 0); ctx.stroke()
  }
  ctx.fillStyle = 'rgba(120,126,130,1)'; ctx.fillRect(0, 0, 128, 3); ctx.fillRect(0, 0, 3, 64)
  return toTexture(c)
}

// soft radial sprite for dust / glow
export function softSprite() {
  const c = canvas(128, 128), ctx = c.getContext('2d')
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.35, 'rgba(255,255,255,.55)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128)
  return toTexture(c, { srgb: false, repeat: false })
}

// lumpy smoke puff
export function smokeSprite() {
  const c = canvas(128, 128), ctx = c.getContext('2d')
  const r = rng(9)
  for (let i = 0; i < 26; i++) {
    const a = r() * Math.PI * 2, d = r() * 26, x = 64 + Math.cos(a) * d, y = 64 + Math.sin(a) * d, rad = 18 + r() * 22
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
    g.addColorStop(0, 'rgba(255,255,255,.22)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128)
  }
  return toTexture(c, { srgb: false, repeat: false })
}

// vertical fade for light beams (bright at the bottom)
export function beamTexture() {
  const c = canvas(4, 256), ctx = c.getContext('2d')
  const g = ctx.createLinearGradient(0, 0, 0, 256)
  g.addColorStop(0, 'rgba(255,255,255,0)')
  g.addColorStop(0.55, 'rgba(255,255,255,.35)')
  g.addColorStop(1, 'rgba(255,255,255,1)')
  ctx.fillStyle = g; ctx.fillRect(0, 0, 4, 256)
  return toTexture(c, { srgb: false, repeat: false })
}

// ring sprite for flat pulses on the ground
export function ringTexture() {
  const c = canvas(256, 256), ctx = c.getContext('2d')
  const g = ctx.createRadialGradient(128, 128, 60, 128, 128, 128)
  g.addColorStop(0, 'rgba(255,255,255,0)')
  g.addColorStop(0.72, 'rgba(255,255,255,.15)')
  g.addColorStop(0.9, 'rgba(255,255,255,1)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256)
  return toTexture(c, { srgb: false, repeat: false })
}

// leafy speckles (grey: the per-tree tint gives the green)
export function foliageTexture() {
  const c = canvas(256, 256), ctx = c.getContext('2d')
  ctx.fillStyle = 'rgb(150,150,150)'; ctx.fillRect(0, 0, 256, 256)
  const r = rng(17)
  for (let i = 0; i < 2600; i++) {
    const x = r() * 256, y = r() * 256, rad = 2 + r() * 6, v = Math.floor(90 + r() * 165)
    ctx.fillStyle = `rgba(${v},${v},${v},${0.35 + r() * 0.4})`
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill()
  }
  return toTexture(c)
}
