// Overlay HUD (Hebrew, right-to-left).
import { LEVEL, FLAG_HE, levelOf } from './markers.js'

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

export const CAMS = [
  ['overview', 'מבט על'],
  ['sce', 'סמי שמעון'],
  ['bet', 'שכונה ב׳'],
  ['oldcity', 'העיר העתיקה'],
  ['soroka', 'סורוקה'],
  ['ramot', 'רמות'],
  ['rager', 'שד׳ רגר'],
  ['school', 'בי״ס מצפה'],
]

export class Hud {
  constructor(root, { api, dashboardHref }) {
    this.handlers = {}
    this.root = root
    root.insertAdjacentHTML('beforeend', `
      <header class="hud-top">
        <div class="brand">
          <span class="logo"></span>
          <div class="brand-t">
            <h1>סימולטור רעידת אדמה — באר שבע</h1>
            <div class="sub" data-sub>טוען את התרחיש…</div>
          </div>
          <span class="badge-sim" title="כל האירועים, האנשים והמספרים בדויים">סימולציה</span>
        </div>
        <div class="top-left">
          <div class="conn" data-conn="connecting" title="${esc(api)}"><i></i><span data-conn-t>מתחבר לשרת…</span></div>
          <a class="dash" href="${esc(dashboardHref)}" target="_blank" rel="noopener">פתח את לוח הבקרה ↗</a>
        </div>
      </header>
      <section class="clock">
        <div class="c-label">שעון התרחיש</div>
        <div class="c-time" data-time>--:--:--</div>
        <div class="c-sub"><span data-tplus>T−00:00</span><span class="c-speed" data-speedlbl>×10</span></div>
        <div class="c-phase" data-phase>מוכן</div>
      </section>
      <aside class="log">
        <div class="log-h"><b>דיווחים שנשלחו לשרת</b><span class="cnt" data-cnt>0/0</span><button class="log-toggle" data-logtoggle title="הסתר/הצג">▾</button></div>
        <div class="log-hint" data-hint>כל דיווח נשלח ל-<code>POST /events</code>; ה-ML מחזיר תקרית, ציון ורמת סיכון.</div>
        <ol data-log></ol>
      </aside>
      <section class="seismo"><canvas data-seis></canvas><div class="s-lbl"><span>סייסמוגרף · מרכז העיר</span><b data-mag></b></div></section>
      <footer class="bar">
        <button class="go" data-go disabled>▶ הפעל רעידת אדמה</button>
        <div class="seg" data-speed>${[5, 10, 20].map((s) => `<button data-s="${s}" class="${s === 10 ? 'on' : ''}">×${s}</button>`).join('')}</div>
        <button class="reset" data-reset>↺ איפוס</button>
        <span class="sep"></span>
        <div class="seg cams" data-cams>${CAMS.map(([k, l]) => `<button data-cam="${k}">${l}</button>`).join('')}</div>
        <button class="tog on" data-auto title="המצלמה עוברת לאתר של כל דיווח">🎥 אוטומטית</button>
        <button class="tog" data-mute title="קול">🔊</button>
      </footer>
      <div class="toast" data-toast></div>
      <div class="attrib" data-attrib></div>
    `)
    const $ = (s) => root.querySelector(s)
    this.el = {
      sub: $('[data-sub]'), conn: $('[data-conn]'), connT: $('[data-conn-t]'), time: $('[data-time]'), tplus: $('[data-tplus]'),
      speedLbl: $('[data-speedlbl]'), phase: $('[data-phase]'), log: $('[data-log]'), cnt: $('[data-cnt]'), go: $('[data-go]'),
      speed: $('[data-speed]'), reset: $('[data-reset]'), cams: $('[data-cams]'), auto: $('[data-auto]'), mute: $('[data-mute]'),
      seis: $('[data-seis]'), mag: $('[data-mag]'), toast: $('[data-toast]'), logBox: $('.log'), hint: $('[data-hint]'),
    }
    const E = this.el
    E.go.addEventListener('click', () => this._emit('start'))
    E.reset.addEventListener('click', () => this._emit('reset'))
    E.speed.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-s]')
      if (!b) return
      for (const x of E.speed.children) x.classList.toggle('on', x === b)
      this._emit('speed', Number(b.dataset.s))
    })
    E.cams.addEventListener('click', (e) => { const b = e.target.closest('button[data-cam]'); if (b) this._emit('camera', b.dataset.cam) })
    E.auto.addEventListener('click', () => { E.auto.classList.toggle('on'); this._emit('auto', E.auto.classList.contains('on')) })
    E.mute.addEventListener('click', () => { const m = !E.mute.classList.contains('muted'); E.mute.classList.toggle('muted', m); E.mute.textContent = m ? '🔇' : '🔊'; this._emit('mute', m) })
    root.querySelector('[data-logtoggle]').addEventListener('click', () => { E.logBox.classList.toggle('collapsed'); this._emit('layout') })
    E.log.addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (li) this._emit('focus', li.dataset.id) })
  }

  on(name, fn) { this.handlers[name] = fn; return this }

  setAttribution(text) {
    const el = this.root.querySelector('[data-attrib]')
    el.innerHTML = `מפה: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">${esc(text)}</a>`
  }
  _emit(name, ...a) { this.handlers[name]?.(...a) }

  setConn(state, text) {
    this.el.conn.dataset.conn = state
    this.el.connT.textContent = text
  }

  setScenario(sc) {
    if (!sc) { this.el.sub.textContent = 'ממתין לשרת כדי לטעון את התרחיש…'; this.el.go.disabled = true; return }
    const mag = sc.events.find((e) => e.raw?.magnitude)?.raw?.magnitude
    this.el.sub.textContent = `${mag ? `M${mag} · ` : ''}${sc.events.length} דיווחים · ${sc.city?.name || ''}`
    this.el.go.disabled = false
    this.total = sc.events.length
    this.setCount(0)
  }

  setRunState(s) {
    this.runState = s
    const go = this.el.go
    go.classList.toggle('running', s === 'running')
    if (s === 'running') { go.textContent = '● רעידת אדמה פעילה'; go.disabled = true }
    else if (s === 'done') { go.textContent = '▶ הפעל שוב'; go.disabled = false }
    else { go.textContent = '▶ הפעל רעידת אדמה'; go.disabled = !this.total }
  }

  setClock(time, tplus, phase, speed) {
    this.el.time.textContent = time
    this.el.tplus.textContent = tplus
    if (phase != null) this.el.phase.textContent = phase
    if (speed != null) this.el.speedLbl.textContent = speed
  }

  setCount(n) { this.el.cnt.textContent = `${n}/${this.total || 0}` }

  clearLog() {
    this.el.log.innerHTML = ''
    this.el.hint.style.display = ''
    this.setCount(0)
    this.el.mag.textContent = ''
  }

  addReport(ev, source, clock) {
    this.el.hint.style.display = 'none'
    const li = document.createElement('li')
    li.className = 'row pending'
    li.dataset.id = ev.id
    li.innerHTML = `<div class="r-top"><span class="r-t">${esc(clock)}</span><b class="r-id">${esc(ev.id)}</b><span class="r-src">${esc(source)}</span><span class="r-st"><i class="spin"></i>נשלח…</span></div>
      <div class="r-title" title="${esc(ev.title)}">${esc(ev.title)}</div><div class="r-ml"></div>`
    this.el.log.prepend(li)
    const st = li.querySelector('.r-st'), ml = li.querySelector('.r-ml')
    return {
      queued: () => { st.innerHTML = '<i class="spin"></i>ממתין לשרת'; li.classList.add('queued') },
      result: (e) => {
        li.classList.remove('pending', 'queued')
        const lvl = levelOf(e.risk)
        li.style.setProperty('--lvl', lvl ? LEVEL[lvl].color : '#8fdcff')
        li.dataset.level = lvl || ''
        st.innerHTML = '✓ התקבל'
        const score = e.risk?.score != null ? Math.round(e.risk.score) : '—'
        const flags = (e.confidence?.flags || []).map((f) => `<span class="chip warn">${esc(FLAG_HE[f] || f)}</span>`).join('')
        const dup = (e.duplicate_of || []).length ? `<span class="chip">כפילות של ${esc(e.duplicate_of.join(', '))}</span>` : ''
        ml.innerHTML = `<span class="ml-main">${esc(e.id)} → ${e.incident_id ? `תקרית ${esc(e.incident_id)} · ` : ''}ציון ${score} · <b>${lvl ? LEVEL[lvl].he : ''}</b></span>${flags}${dup}`
        if (e.risk?.explanation) ml.title = e.risk.explanation
      },
      error: (msg) => {
        li.classList.remove('pending', 'queued')
        li.classList.add('error')
        st.textContent = '✕ לא נשלח'
        ml.textContent = msg
      },
    }
  }

  note(text, kind = 'info') {
    const li = document.createElement('li')
    li.className = 'note ' + kind
    li.textContent = text
    this.el.log.prepend(li)
  }

  setMagnitude(m) { this.el.mag.textContent = m ? `M${m}` : '' }

  // how much of the 3D view the log covers on the right (0 when collapsed or on narrow screens)
  logCover() {
    const b = this.el.logBox
    if (b.classList.contains('collapsed') || window.innerWidth < 900) return 0
    return b.offsetWidth + 16
  }

  drawSeismo(trace, active) {
    const c = this.el.seis
    const w = c.clientWidth, h = c.clientHeight
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const ctx = c.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.strokeStyle = 'rgba(255,255,255,.08)'
    ctx.lineWidth = 1
    for (let y = 0; y <= h; y += h / 4) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke() }
    ctx.strokeStyle = active ? '#ff8a3d' : '#7dd3fc'
    ctx.lineWidth = 1.3
    ctx.beginPath()
    const n = trace.length
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w
      const y = h / 2 - Math.max(-1, Math.min(1, trace[i])) * (h / 2 - 2)
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
    }
    ctx.stroke()
  }

  toast(text, ms = 3200) {
    const t = this.el.toast
    t.textContent = text
    t.classList.add('on')
    clearTimeout(this._tt)
    this._tt = setTimeout(() => t.classList.remove('on'), ms)
  }
}
