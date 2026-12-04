// Synthesised sound (WebAudio, no audio files). Created only after the user's first click.
export class Sound {
  constructor() {
    this.ctx = null
    this.muted = false
    this.sirens = new Set()
  }

  init() {
    return  // no sound in Cloud-9: the world plays silent
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return }
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return
    const ctx = (this.ctx = new AC())
    this.master = ctx.createGain()
    this.master.gain.value = this.muted ? 0 : 0.9
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -16
    comp.ratio.value = 4
    this.master.connect(comp).connect(ctx.destination)
    const len = ctx.sampleRate * 4
    this.brown = ctx.createBuffer(1, len, ctx.sampleRate)
    this.white = ctx.createBuffer(1, len, ctx.sampleRate)
    const b = this.brown.getChannelData(0), w = this.white.getChannelData(0)
    let last = 0
    for (let i = 0; i < len; i++) {
      const r = Math.random() * 2 - 1
      w[i] = r
      last = (last + 0.02 * r) / 1.02
      b[i] = last * 3.5
    }
  }

  get ready() { return !!this.ctx }

  setMuted(m) {
    this.muted = m
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05)
  }

  _noise(buf, loop = true) {
    const s = this.ctx.createBufferSource()
    s.buffer = buf
    s.loop = loop
    s.playbackRate.value = 0.8 + Math.random() * 0.4
    return s
  }

  rumble(duration = 9) {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime
    const env = (g, peak, attack = 0.7, hold = 1.8) => {
      g.gain.setValueAtTime(0.0001, t0)
      g.gain.exponentialRampToValueAtTime(peak, t0 + attack)
      g.gain.setValueAtTime(peak, t0 + attack + hold)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration)
    }
    // deep rumble
    const n = this._noise(this.brown)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 120; lp.Q.value = 0.8
    const g = ctx.createGain(); env(g, 1.4)
    n.connect(lp).connect(g).connect(this.master)
    n.start(t0); n.stop(t0 + duration + 0.2)
    // sub tone
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 36
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.7
    const lg = ctx.createGain(); lg.gain.value = 7
    lfo.connect(lg).connect(o.frequency)
    const og = ctx.createGain(); env(og, 0.5, 0.9, 1.6)
    o.connect(og).connect(this.master)
    o.start(t0); lfo.start(t0); o.stop(t0 + duration); lfo.stop(t0 + duration)
    // rattle of windows and objects
    const r = this._noise(this.white)
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 1.2
    const rg = ctx.createGain(); env(rg, 0.06, 0.5, 2.2)
    const am = ctx.createOscillator(); am.type = 'square'; am.frequency.value = 13
    const amg = ctx.createGain(); amg.gain.value = 0.04
    am.connect(amg).connect(rg.gain)
    r.connect(bp).connect(rg).connect(this.master)
    r.start(t0); am.start(t0); r.stop(t0 + duration * 0.8); am.stop(t0 + duration * 0.8)
    // cracks and thuds
    for (let k = 0; k < 9; k++) this.crack(t0 + 0.4 + Math.random() * duration * 0.55, 0.3 + Math.random() * 0.5)
  }

  crack(when, vol = 0.5) {
    if (!this.ctx) return
    const ctx = this.ctx
    const s = this._noise(this.white, false)
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 300 + Math.random() * 900; bp.Q.value = 0.9
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, when)
    g.gain.exponentialRampToValueAtTime(vol, when + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.25 + Math.random() * 0.4)
    s.connect(bp).connect(g).connect(this.master)
    s.start(when); s.stop(when + 0.8)
  }

  boom(vol = 1) {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime
    const o = ctx.createOscillator(); o.type = 'sine'
    o.frequency.setValueAtTime(70, t0); o.frequency.exponentialRampToValueAtTime(28, t0 + 1.2)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.9 * vol, t0 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.8)
    o.connect(g).connect(this.master); o.start(t0); o.stop(t0 + 2)
    const n = this._noise(this.brown, false)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(0.0001, t0); ng.gain.exponentialRampToValueAtTime(1.2 * vol, t0 + 0.05); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.6)
    n.connect(lp).connect(ng).connect(this.master); n.start(t0); n.stop(t0 + 3)
    for (let k = 0; k < 6; k++) this.crack(t0 + 0.1 + Math.random() * 1.2, 0.25 * vol)
  }

  zap() {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime
    for (let k = 0; k < 5; k++) {
      const t = t0 + k * 0.18 + Math.random() * 0.1
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 90 + Math.random() * 60
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16)
      o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.2)
      this.crack(t, 0.35)
    }
  }

  // the grid goes down: the transformers' hum winds down, the relays clunk
  powerDown() {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime
    const o = ctx.createOscillator(); o.type = 'sawtooth'
    o.frequency.setValueAtTime(100, t0); o.frequency.exponentialRampToValueAtTime(24, t0 + 2.4)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 480
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.14, t0 + 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.6)
    o.connect(lp).connect(g).connect(this.master); o.start(t0); o.stop(t0 + 2.7)
    for (let k = 0; k < 3; k++) this.crack(t0 + 0.08 + k * 0.34 + Math.random() * 0.1, 0.4)
  }

  carAlarms(delay = 1) {
    if (!this.ctx) return
    const ctx = this.ctx
    for (let k = 0; k < 3; k++) {
      const t0 = ctx.currentTime + delay + k * 0.7
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 900 + k * 230
      const gate = ctx.createOscillator(); gate.type = 'square'; gate.frequency.value = 2.2 + k * 0.6
      const gg = ctx.createGain(); gg.gain.value = 0.006
      gate.connect(gg)
      const g = ctx.createGain(); g.gain.value = 0.006
      gg.connect(g.gain)
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200
      o.connect(lp).connect(g).connect(this.master)
      o.start(t0); gate.start(t0); o.stop(t0 + 6); gate.stop(t0 + 6)
    }
  }

  ping(high = false) {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime
    ;[0, 0.09].forEach((dt, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = (high ? 990 : 740) * (i ? 1.5 : 1)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(0.05, t0 + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.22)
      o.connect(g).connect(this.master); o.start(t0 + dt); o.stop(t0 + dt + 0.3)
    })
  }

  // returns a handle with setLevel(0..1) and stop()
  siren(kind = 'wail') {
    if (!this.ctx || this.sirens.size >= 3) return null
    const ctx = this.ctx, t0 = ctx.currentTime
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = kind === 'yelp' ? 1050 : 900
    const lfo = ctx.createOscillator(); lfo.type = kind === 'yelp' ? 'triangle' : 'sine'; lfo.frequency.value = kind === 'yelp' ? 3.2 : 0.32
    const lg = ctx.createGain(); lg.gain.value = kind === 'yelp' ? 320 : 380
    lfo.connect(lg).connect(o.frequency)
    const g = ctx.createGain(); g.gain.value = 0
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600
    o.connect(lp).connect(g).connect(this.master)
    o.start(t0); lfo.start(t0)
    const h = {
      setLevel: (v) => g.gain.setTargetAtTime(0.03 * v, ctx.currentTime, 0.2),
      stop: () => {
        g.gain.setTargetAtTime(0, ctx.currentTime, 0.3)
        o.stop(ctx.currentTime + 1.5); lfo.stop(ctx.currentTime + 1.5)
        this.sirens.delete(h)
      },
    }
    this.sirens.add(h)
    return h
  }

  // the city's air-raid siren, rising and falling (several sirens across the city, slightly out of step)
  airRaid() {
    if (!this.ctx) return null
    const ctx = this.ctx, t0 = ctx.currentTime
    const out = ctx.createGain()
    out.gain.setValueAtTime(0.0001, t0)
    out.gain.exponentialRampToValueAtTime(0.05, t0 + 1.2)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1900
    out.connect(lp).connect(this.master)
    const nodes = []
    ;[[0, 1, 0.0], [0.9, 0.985, 0.35], [2.1, 1.012, 0.6]].forEach(([delay, detune, pan]) => {
      const o = ctx.createOscillator(); o.type = 'sawtooth'
      const o2 = ctx.createOscillator(); o2.type = 'triangle'
      const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 0.125
      const depth = ctx.createGain(); depth.gain.value = 190 * detune
      const base = 470 * detune
      o.frequency.value = base; o2.frequency.value = base * 2
      lfo.connect(depth); depth.connect(o.frequency)
      const d2 = ctx.createGain(); d2.gain.value = 380 * detune
      lfo.connect(d2).connect(o2.frequency)
      const g = ctx.createGain(); g.gain.value = 0.5 - pan * 0.4
      const g2 = ctx.createGain(); g2.gain.value = 0.12
      o.connect(g); o2.connect(g2).connect(g)
      g.connect(out)
      const ts = t0 + delay
      o.start(ts); o2.start(ts); lfo.start(ts)
      nodes.push(o, o2, lfo)
    })
    const h = {
      stop: (fade = 2.5) => {
        const t = ctx.currentTime
        out.gain.cancelScheduledValues(t)
        out.gain.setValueAtTime(Math.max(0.0001, out.gain.value), t)
        out.gain.exponentialRampToValueAtTime(0.0001, t + fade)
        for (const n of nodes) { try { n.stop(t + fade + 0.1) } catch { /* already stopped */ } }
        this.sirens.delete(h)
      },
    }
    this.sirens.add(h)
    return h
  }

  // the motor of an interceptor leaving its launcher: a tearing whoosh
  launch(delay = 0, vol = 1) {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime + delay
    const n = this._noise(this.white, false)
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.7
    bp.frequency.setValueAtTime(260, t0); bp.frequency.exponentialRampToValueAtTime(1400, t0 + 0.5); bp.frequency.exponentialRampToValueAtTime(500, t0 + 2.6)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.5 * vol, t0 + 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.8)
    n.connect(bp).connect(g).connect(this.master); n.start(t0); n.stop(t0 + 3)
    const b = this._noise(this.brown, false)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160
    const bg = ctx.createGain()
    bg.gain.setValueAtTime(0.0001, t0); bg.gain.exponentialRampToValueAtTime(0.9 * vol, t0 + 0.03); bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9)
    b.connect(lp).connect(bg).connect(this.master); b.start(t0); b.stop(t0 + 1)
  }

  // a boom heard `delay` seconds from now: 'intercept' (sharp, high in the sky), 'impact' (heavy),
  // 'small' (a bomblet), 'pop' (a carrier opening)
  boomAt(delay = 0, vol = 1, kind = 'impact') {
    if (!this.ctx) return
    const ctx = this.ctx, t0 = ctx.currentTime + delay
    const K = {
      intercept: { f0: 95, f1: 34, dur: 1.6, body: 0.8, crack: 0.5, lp: 900 },
      impact: { f0: 62, f1: 22, dur: 3.2, body: 1.3, crack: 0.35, lp: 420 },
      small: { f0: 120, f1: 45, dur: 0.9, body: 0.45, crack: 0.35, lp: 1200 },
      pop: { f0: 150, f1: 70, dur: 0.6, body: 0.3, crack: 0.45, lp: 1500 },
    }[kind] || {}
    const o = ctx.createOscillator(); o.type = 'sine'
    o.frequency.setValueAtTime(K.f0, t0); o.frequency.exponentialRampToValueAtTime(K.f1, t0 + K.dur * 0.6)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.85 * vol * K.body, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + K.dur)
    o.connect(g).connect(this.master); o.start(t0); o.stop(t0 + K.dur + 0.1)
    const n = this._noise(this.brown, false)
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = K.lp
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(0.0001, t0); ng.gain.exponentialRampToValueAtTime(1.1 * vol * K.body, t0 + 0.03); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + K.dur * 1.3)
    n.connect(lp).connect(ng).connect(this.master); n.start(t0); n.stop(t0 + K.dur * 1.3 + 0.1)
    this.crack(t0, K.crack * vol)
    if (kind === 'impact') for (let k = 0; k < 5; k++) this.crack(t0 + 0.15 + Math.random() * 1.4, 0.2 * vol)
  }

  stopAll() { for (const s of [...this.sirens]) s.stop() }
}
