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

export const MISSILE_CAMS = [
  ['overview', 'מבט על'],
  ['city', 'העיר בלילה'],
  ['sky', 'השמיים ממזרח'],
  ['dome', 'כיפת ברזל'],
  ['impact', 'אתר הפגיעה'],
]

// the important places of the real city, by their names in the map file (main.js finds them there)
export const PLACES = [
  ['sce', 'סמי שמעון'],
  ['soroka', 'סורוקה'],
  ['bgu', 'אונ׳ בן-גוריון'],
  ['center', 'מרכז העיר'],
  ['oldcity', 'העיר העתיקה'],
  ['power', 'תחנת החשמל'],
  ['industry', 'אזור התעשייה'],
]

const MODES = {
  missiles: { title: 'סימולטור מטח טילים — באר שבע', go: '▶ הפעל מטח טילים', running: '● מטח פעיל', cams: MISSILE_CAMS, places: PLACES },
  quake: { title: 'סימולטור רעידת אדמה — באר שבע', go: '▶ הפעל רעידת אדמה', running: '● רעידת אדמה פעילה', cams: CAMS },
}

export class Hud {
  constructor(root, { api, dashboardHref, mode = 'quake' }) {
    this.handlers = {}
    this.root = root
    this.mode = mode
    root.insertAdjacentHTML('beforeend', `
      <header class="hud-top">
        <div class="brand">
          <span class="logo"></span>
          <div class="brand-t">
            <h1 data-title>${MODES[mode].title}</h1>
            <div class="sub" data-sub>טוען את התרחיש…</div>
          </div>
          <span class="badge-sim" title="כל האירועים, האנשים והמספרים בדויים">סימולציה</span>
          <div class="modepick" data-modepick role="tablist" aria-label="תרחיש">
            <button data-m="missiles" class="${mode === 'missiles' ? 'on' : ''}">טילים</button>
            <button data-m="quake" class="${mode === 'quake' ? 'on' : ''}">רעידת אדמה</button>
          </div>
        </div>
        <div class="top-left">
          <div class="conn" data-conn="connecting" title="${esc(api)}"><i></i><span data-conn-t>מתחבר לשרת…</span></div>
          <a class="dash" href="${esc(dashboardHref)}" target="_blank" rel="noopener">פתח את לוח הבקרה ↗</a>
        </div>
      </header>
      <div class="redalert" data-redalert></div>
      <div class="followchip" data-follow hidden role="status">
        <span class="fl-ic" aria-hidden="true">◎</span>
        <span class="fl-t"><b data-follow-name></b><small data-follow-sub></small></span>
        <button data-follow-stop title="הפסקת המעקב (Esc)" aria-label="הפסקת המעקב">✕</button>
      </div>
      <section class="clock">
        <div class="c-label">שעון התרחיש</div>
        <div class="c-time" data-time>--:--:--</div>
        <div class="c-sub"><span data-tplus>T−00:00</span><span class="c-speed" data-speedlbl>×30</span></div>
        <div class="c-phase" data-phase>מוכן</div>
      </section>
      <aside class="log">
        <div class="log-h"><b>דיווחים שנשלחו לשרת</b><span class="cnt" data-cnt>0/0</span><button class="log-toggle" data-logtoggle title="הסתר/הצג">▾</button></div>
        <div class="log-hint" data-hint>כל דיווח נשלח ל-<code>POST /events</code>; ה-ML מחזיר תקרית, ציון ורמת סיכון.</div>
        <ol data-log></ol>
      </aside>
      <section class="seismo"><canvas data-seis></canvas><div class="s-lbl"><span>סייסמוגרף · מרכז העיר</span><b data-mag></b></div></section>
      <section class="mpanel" data-mpanel>
        <div class="mp-h"><b>כיפת ברזל · המטח</b><span data-mp-seed></span></div>
        <div class="mp-grid">
          <div class="mp-c"><span>איומים שזוהו</span><b data-mp-det>—</b><em data-mp-det2></em></div>
          <div class="mp-c ok"><span>יורטו</span><b data-mp-int>—</b><em data-mp-fired></em></div>
          <div class="mp-c warn"><span>לא יורטו</span><b data-mp-not>—</b><em data-mp-not2></em></div>
          <div class="mp-c bad"><span>פגיעות בקרקע</span><b data-mp-imp>—</b><em data-mp-imp2></em></div>
        </div>
        <div class="mp-bat" data-mp-bat></div>
        <div class="mp-cy" data-cy hidden>
          <button data-cyber disabled title="פקודות ניתוק לתחנות המשנה דרך מערכת הבקרה של חברת החשמל: חצי מהעיר בלי חשמל">⚡ מתקפת סייבר על רשת החשמל</button>
          <span data-cy-s></span>
        </div>
      </section>
      <footer class="bar">
        <button class="go" data-go disabled>${MODES[mode].go}</button>
        <button class="newsalvo" data-new title="מטח אחר: טילים אחרים, יירוטים אחרים, דיווחים אחרים">⟳ מטח חדש</button>
        <div class="seg" data-speed>${[10, 20, 30].map((s) => `<button data-s="${s}" class="${s === 30 ? 'on' : ''}">×${s}</button>`).join('')}</div>
        <button class="reset" data-reset>↺ איפוס</button>
        <span class="sep"></span>
        <div class="seg cams" data-cams></div>
        <div class="seg cams places" data-places role="group" aria-label="מקומות בעיר"></div>
        <button class="tog on" data-auto title="המצלמה עוברת לבד למה שקורה. גרירה, גלגלת או המקשים מכבים אותה, ואתם מזיזים">🎥 אוטומטית</button>
        <button class="tog" data-mute title="קול">🔊</button>
        <span class="movehint" title="גרירה: סיבוב · קליק ימני או Shift+גרירה: הזזה · גלגלת: זום · W A S D או החיצים: תנועה · Q/E: סיבוב · R/F: זום · Shift: מהר">🕹 גרירה · Shift+גרירה · גלגלת · WASD</span>
      </footer>
      <div class="toast" data-toast></div>
      <div class="attrib" data-attrib></div>
    `)
    const $ = (s) => root.querySelector(s)
    this.el = {
      sub: $('[data-sub]'), conn: $('[data-conn]'), connT: $('[data-conn-t]'), time: $('[data-time]'), tplus: $('[data-tplus]'),
      speedLbl: $('[data-speedlbl]'), phase: $('[data-phase]'), log: $('[data-log]'), cnt: $('[data-cnt]'), go: $('[data-go]'),
      speed: $('[data-speed]'), reset: $('[data-reset]'), cams: $('[data-cams]'), places: $('[data-places]'), auto: $('[data-auto]'), mute: $('[data-mute]'),
      seis: $('[data-seis]'), mag: $('[data-mag]'), toast: $('[data-toast]'), logBox: $('.log'), hint: $('[data-hint]'),
      title: $('[data-title]'), modepick: $('[data-modepick]'), newSalvo: $('[data-new]'), redalert: $('[data-redalert]'),
      seismo: $('.seismo'), mpanel: $('[data-mpanel]'), follow: $('[data-follow]'), followName: $('[data-follow-name]'), followSub: $('[data-follow-sub]'), cy: $('[data-cy]'), cyBtn: $('[data-cyber]'), cyS: $('[data-cy-s]'), mp: {
        seed: $('[data-mp-seed]'), det: $('[data-mp-det]'), det2: $('[data-mp-det2]'), int: $('[data-mp-int]'), fired: $('[data-mp-fired]'),
        not: $('[data-mp-not]'), not2: $('[data-mp-not2]'), imp: $('[data-mp-imp]'), imp2: $('[data-mp-imp2]'), bat: $('[data-mp-bat]'),
      },
    }
    const E = this.el
    E.go.addEventListener('click', () => this._emit('start'))
    E.reset.addEventListener('click', () => this._emit('reset'))
    E.newSalvo.addEventListener('click', () => this._emit('newSalvo'))
    E.cyBtn.addEventListener('click', () => this._emit('cyber'))
    root.querySelector('[data-follow-stop]').addEventListener('click', () => this._emit('unfollow'))
    E.speed.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-s]')
      if (!b) return
      this.setSpeed(Number(b.dataset.s))
      this._emit('speed', Number(b.dataset.s))
    })
    E.modepick.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-m]')
      if (b && b.dataset.m !== this.mode) this._emit('mode', b.dataset.m)
    })
    E.cams.addEventListener('click', (e) => { const b = e.target.closest('button[data-cam]'); if (b) this._emit('camera', b.dataset.cam) })
    E.places.addEventListener('click', (e) => { const b = e.target.closest('button[data-cam]'); if (b) this._emit('camera', b.dataset.cam) })
    E.auto.addEventListener('click', () => { E.auto.classList.toggle('on'); this._emit('auto', E.auto.classList.contains('on')) })
    E.mute.addEventListener('click', () => { const m = !E.mute.classList.contains('muted'); E.mute.classList.toggle('muted', m); E.mute.textContent = m ? '🔇' : '🔊'; this._emit('mute', m) })
    root.querySelector('[data-logtoggle]').addEventListener('click', () => { E.logBox.classList.toggle('collapsed'); this._emit('layout') })
    E.log.addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (li) this._emit('focus', li.dataset.id) })
    this.setMode(mode)
  }

  on(name, fn) { this.handlers[name] = fn; return this }

  setAttribution(text) {
    const el = this.root.querySelector('[data-attrib]')
    el.innerHTML = `מפה: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">${esc(text)}</a>`
  }
  _emit(name, ...a) { this.handlers[name]?.(...a) }

  // which scenario the simulator plays: 'missiles' or 'quake'
  setMode(mode) {
    this.mode = mode
    const M = MODES[mode]
    const E = this.el
    this.root.dataset.mode = mode
    E.title.textContent = M.title
    document.title = `Cloud-9 · ${M.title}`
    for (const b of E.modepick.children) b.classList.toggle('on', b.dataset.m === mode)
    E.cams.innerHTML = M.cams.map(([k, l]) => `<button data-cam="${k}">${l}</button>`).join('')
    E.places.innerHTML = (M.places || []).map(([k, l]) => `<button data-cam="${k}">${l}</button>`).join('')
    E.places.hidden = !M.places
    E.seismo.hidden = mode !== 'quake'
    E.mpanel.hidden = mode !== 'missiles'
    E.newSalvo.hidden = mode !== 'missiles'
    this.setAlert(null)
    this.setMissileStats(null)
    this.ready = false
    this.total = 0
    this.setRunState('idle')
  }

  setSpeed(s) { for (const x of this.el.speed.children) x.classList.toggle('on', Number(x.dataset.s) === s) }

  // the automatic camera's button, when the camera changed hands (the user moved it)
  setAuto(on) { this.el.auto.classList.toggle('on', !!on) }

  // the unit the camera follows: { name, sub } or null
  setFollow(f) {
    const E = this.el
    E.follow.hidden = !f
    if (!f) return
    E.followName.textContent = `עוקבים אחרי ${f.name}`
    E.followSub.textContent = f.sub || ''
  }

  setConn(state, text) {
    this.el.conn.dataset.conn = state
    this.el.connT.textContent = text
  }

  setScenario(sc) {
    if (!sc) { this.el.sub.textContent = 'ממתין לשרת כדי לטעון את התרחיש…'; this.ready = false; this.el.go.disabled = true; return }
    const mag = sc.events.find((e) => e.raw?.magnitude)?.raw?.magnitude
    this.el.sub.textContent = `${mag ? `M${mag} · ` : ''}${sc.events.length} דיווחים · ${sc.city?.name || ''}`
    this.ready = true
    this.el.go.disabled = this.runState === 'running'
    this.total = sc.events.length
    this.setCount(0)
  }

  // the missile scenario: what the salvo is, and the seed that makes it
  setSalvo(P, seed, cityName) {
    if (!P) { this.setScenario(null); return }
    const n = P.salvo.missiles, sp = P.salvo.splitting, nb = P.iron_dome.batteries.length
    this.el.sub.textContent = `מטח #${seed} · ${n} טילים (${sp} מתפצלים) · ${nb} סוללות כיפת ברזל · ${cityName || ''}`
    this.ready = true
    this.el.go.disabled = this.runState === 'running'
    this.total = 0
    this.setCount(0)
  }

  setRunState(s) {
    this.runState = s
    const go = this.el.go
    const M = MODES[this.mode]
    go.classList.toggle('running', s === 'running')
    if (s === 'running') { go.textContent = M.running; go.disabled = true }
    else if (s === 'done') { go.textContent = '▶ הפעל שוב'; go.disabled = false }
    else { go.textContent = M.go; go.disabled = !this.ready }
  }

  setClock(time, tplus, phase, speed) {
    this.el.time.textContent = time
    this.el.tplus.textContent = tplus
    if (phase != null) this.el.phase.textContent = phase
    if (speed != null) this.el.speedLbl.textContent = speed
  }

  setCount(n, total = this.total) { this.el.cnt.textContent = total ? `${n}/${total}` : `${n}` }

  clearLog() {
    this.el.log.innerHTML = ''
    this.el.hint.style.display = ''
    this.setCount(0)
    this.el.mag.textContent = ''
  }

  // red alert banner: 'red' (sirens), 'over' (all down, reports still coming), 'done' (every report sent), null (hidden)
  setAlert(state) {
    this.alertState = state
    const el = this.el.redalert
    el.dataset.state = state === 'done' ? 'over' : state || ''
    el.textContent = {
      red: 'צבע אדום · באר שבע · היכנסו למרחב המוגן',
      over: 'המטח הסתיים · ממתינים לדיווחים מהשטח',
      done: 'המטח הסתיים · כל הדיווחים מהשטח נשלחו',
    }[state] || ''
  }

  // the cyber attack on the power grid: null (none in this scenario), 'idle' (no salvo), 'armed' (can be
  // launched now), 'hit' (half of the city is dark); text: the line under the button
  setCyber(state, text = '') {
    const E = this.el
    E.cy.hidden = !state
    if (!state) return
    E.cy.dataset.state = state
    E.cyBtn.disabled = state !== 'armed'
    E.cyBtn.textContent = state === 'hit' ? '⚡ רשת החשמל הותקפה' : '⚡ מתקפת סייבר על רשת החשמל'
    E.cyS.textContent = text
  }

  setMissileStats(s) {
    const mp = this.el.mp
    if (!s) {
      for (const k of ['det', 'int', 'not', 'imp']) mp[k].textContent = '—'
      for (const k of ['det2', 'fired', 'not2', 'imp2']) mp[k].textContent = ''
      mp.bat.innerHTML = ''
      return
    }
    mp.seed.textContent = `מטח #${s.seed}`
    mp.det.textContent = s.detected.missiles + s.detected.subs
    mp.det2.textContent = `${s.detected.missiles} טילים · ${s.detected.subs} תת-חימושים`
    mp.int.textContent = s.intercepted
    mp.fired.textContent = `${s.fired} מיירטים שוגרו`
    mp.not.textContent = s.notIntercepted.open + s.notIntercepted.missed
    mp.not2.textContent = `שטח פתוח ${s.notIntercepted.open} · לא יורטו ${s.notIntercepted.missed}`
    mp.imp.textContent = s.impacts.built + s.impacts.open + s.impacts.duds
    mp.imp2.textContent = `בשטח בנוי ${s.impacts.built} · בשטח פתוח ${s.impacts.open} · לא התפוצצו ${s.impacts.duds}`
    const html = s.batteries.map((b) => {
      const pr = Math.round((b.ready / b.cap) * 100), ps = Math.round((b.spare / b.cap) * 100)
      return `<div class="mb${b.ready ? '' : ' empty'}"><span class="mb-n">${esc(b.name)}</span><span class="mb-bar"><i style="width:${pr}%"></i><s style="width:${ps}%"></s></span><span class="mb-v">${b.ready}+${b.spare}${b.reloading ? ' · טוען' : ''}</span></div>`
    }).join('')
    if (html !== this._batHtml) { mp.bat.innerHTML = html; this._batHtml = html }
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
    if (!w || !h) return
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
