import { useEffect, useRef, useState } from 'react'
import { toWorld } from '../map/worldLink'
import { shortUnit } from '../util'
import { Icon } from './icons'

// The demo for the judges ("סיור הדגמה"): the system walks itself through a missile salvo on Beer Sheva, clicking the
// same buttons a commander would. A small box says where it is about to click and why, a ring marks the spot, a
// cursor moves there and clicks. Nothing is staged: the salvo runs in the 3D world, its reports reach the server, the
// ML and the local AI do what they do; the tour only waits for things to happen, and clicks.
// About 70 seconds. Start: "סיור הדגמה" in the top bar, or ?tour in the address. Space: pause. → or ←: next. Esc: stop.

const STOP = Symbol('stop')
const HOLD = 3000              // reading time before a click
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

const $ = (sel) => document.querySelector(sel)
const withText = (sel, text, root = document) => [...root.querySelectorAll(sel)].find((el) => el.textContent.includes(text)) || null
const navItem = (label) => [...document.querySelectorAll('.nav__item')].find((b) => b.querySelector('.nav__label')?.textContent.trim() === label) || null
const frame = () => document.querySelector('iframe.map__world')
const world = () => frame()?.contentWindow || null
const w$ = (sel) => { try { return frame()?.contentDocument?.querySelector(sel) || null } catch { return null } }

// where an element is on the dashboard's screen (an element inside the 3D world: plus where the world's frame is)
function rectOf(el) {
  if (!el?.isConnected) return null
  const r = el.getBoundingClientRect()
  if (el.ownerDocument !== document) {
    const f = frame()?.getBoundingClientRect()
    if (!f) return null
    return { left: r.left + f.left, top: r.top + f.top, width: r.width, height: r.height }
  }
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

// a click as a person makes it: the 3D world's markers listen to pointerdown, buttons to click
function realClick(el) {
  if (!el) return
  const win = el.ownerDocument.defaultView
  if (el.matches?.('.s3, .s3u, .s3s')) el.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  else el.click()
}

// typing into a React input, letter by letter
async function typeInto(input, text, sleep) {
  const set = Object.getOwnPropertyDescriptor(input.ownerDocument.defaultView.HTMLInputElement.prototype, 'value').set
  for (let i = 1; i <= text.length; i++) {
    set.call(input, text.slice(0, i))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await sleep(55)
  }
}

// the steps: what the box says, where it clicks, and what it waits for. About a minute: the 3D world fills the screen
// and its camera never stands still (the director films the salvo, then a slow orbit, a flight, a chase); the
// dashboard comes in only for the decision. The world runs fast while the salvo falls, at a pace you can follow
// while the ambulance drives.
function steps() {
  const st = (ctx) => ctx.state()
  const moving = (s) => (s.tasks || []).filter((t) => t.field?.unit_id && ['dispatched', 'en_route'].includes(t.field.phase))
  // the unit to follow: one on the road (en route), an ambulance first, about 2 km from the scene: a drive you can see,
  // that ends with the arrival inside the step
  const toFollow = (s) => {
    const type = (t) => s.resources.find((r) => r.id === t.field.unit_id)?.type
    const rank = (t) => (t.field.phase === 'en_route' ? 2 : 0) + (type(t) === 'ambulance' ? 1 : 0)
    const off = (t) => Math.abs((t.field.remaining_km ?? 2) - 2)
    return [...moving(s)].sort((a, b) => rank(b) - rank(a) || off(a) - off(b))[0] || null
  }
  const phaseOf = (ctx) => st(ctx).tasks.find((t) => t.field?.unit_id === ctx.data.unit)?.field?.phase
  // a unit's chip in the 3D world, when it is on the screen
  const chipOf = (ctx, id) => {
    const name = shortUnit(st(ctx).resources.find((r) => r.id === id)?.name || '')
    const doc = frame()?.contentDocument
    const el = name && doc && [...doc.querySelectorAll('.s3u')].find((x) => x.querySelector('.s3u__tag b')?.textContent === name)
    if (!el || el.style.display === 'none') return null
    const r = el.getBoundingClientRect(), W = doc.documentElement.clientWidth, H = doc.documentElement.clientHeight
    return r.width && r.left > 0 && r.top > 0 && r.right < W && r.bottom < H ? el : null
  }
  return [
    {
      title: 'Cloud-9 · מרכז שליטה עירוני',
      text: 'באר שבע האמיתית בתלת-ממד. העולם המדומה הוא התסריט היחיד: המערכת יודעת רק את מה שמדווח לה. מפעילים מטח טילים.',
      ready: () => !!w$('[data-go]') && !w$('#boot'), waitText: 'העולם התלת-ממדי נטען…', timeout: 60000,
      before: (ctx) => { ctx.full(true); ctx.world({ type: 'view', name: 'city' }); ctx.world({ type: 'cinema', on: true }) },
      target: () => w$('[data-go]'),
      act: (ctx, el) => {
        // the missiles at a pace you can watch (the battle in the sky ×2.5), the reports fast once the sky is quiet.
        // The world's own director films it: ten seconds of missiles, the impact area, the first report from above.
        ctx.pace({ speed: 30, sky: 2.5, after: 60 })
        ctx.world({ type: 'auto', on: true })
        if (!/פעיל/.test(el.textContent)) ctx.click(el)
      },
      hold: 2600, after: 1500,
    },
    {
      title: 'כיפת ברזל מיירטת',
      text: 'כל פס אור הוא מיירט שסוללה החליטה לשגר. מה שלא יורט נופל בעיר, ושם יתחילו הדיווחים: מוקד 106, מד״א, רשתות, חיישנים.',
      hold: 12500,
    },
    {
      title: 'הדיווח הראשון, מלמעלה',
      text: 'הדיווח הראשון מהשטח נוחת, והמצלמה מעליו. האירוע מרחף מעל המקום: הטבעת היא ציון הסיכון של ה-ML, ×N כמה דיווחים חוברו אליו.',
      ready: (ctx) => st(ctx).events.some((e) => e.location), waitText: 'פגיעות בעיר. הדיווחים מהשטח בדרך…', timeout: 22000,
      hold: 4000,
    },
    {
      title: 'ה-ML עושה סדר',
      text: (ctx) => `${st(ctx).events.length} דיווחים בתוך שניות. מודל קישור מאומן איחד אותם ל-${st(ctx).incidents.length} אירועים, לפי מקום, זמן ותוכן.`,
      before: async (ctx) => { ctx.world({ type: 'auto', on: false }); ctx.full(false); await ctx.sleep(500) },
      target: () => withText('.stage', 'אירועים'),
      act: (ctx, el) => { if (!el.classList.contains('is-open')) ctx.click(el) },
      hold: 1600, after: 1900,
    },
    {
      title: 'החמור ביותר',
      text: 'לפי ציון הסיכון של ה-ML, שאומן על קריאות 911 אמיתיות. לחיצה פותחת את כרטיס ההחלטה, והמצלמה טסה אליו.',
      target: () => $('.sheet__list .row__main'),
      act: async (ctx, el) => {
        await ctx.click(el)
        await ctx.sleep(450)
        $('.sheet__head .iconbtn')?.click()
      },
      hold: 1400, after: 2300,
    },
    {
      title: 'ה-AI ממליץ, המפקד מחליט',
      text: 'AI מקומי מסביר מה קודם (חיי אדם קודם), וכל מספר שלו נבדק מול המצב. לחיצה אחת מעבירה למד״א, והיחידה הקרובה יוצאת.',
      target: () => $('.card__act .btn--go:not(:disabled)'),
      act: (ctx, el) => { ctx.pace({ speed: 45 }); ctx.click(el) },
      hold: 2600, after: 800,
    },
    {
      title: 'שליחה אוטומטית',
      text: 'בעומס, המערכת שולחת לבד כל הצעה, חיי אדם קודם. ההדלקה היא האישור של המפקד.',
      target: () => $('.hudbtn--auto'),
      act: (ctx, el) => { if (!el.classList.contains('is-on')) ctx.click(el) },
      hold: 1600, after: 700,
    },
    {
      title: 'מה ייפול הבא',
      text: 'מתקפת סייבר הפילה את החשמל במזרח העיר. ה-ML מחשב את שרשרת התלויות: בסגול, מה צפוי ליפול הבא, ובעוד כמה דקות.',
      before: (ctx) => { ctx.close(); ctx.full(true); ctx.world({ type: 'view', name: 'power' }); ctx.world({ type: 'cinema', on: true }) },
      hold: 3800,
    },
    {
      title: 'עוקבים אחרי אמבולנס',
      text: 'המצלמה צמודה אליו מאחור, על רחובות אמיתיים, לפי דיווחי ה-GPS שלו.',
      ready: (ctx) => st(ctx).tasks.some((t) => t.field?.phase === 'en_route'), waitText: 'יחידה יוצאת לדרך…', timeout: 6000,
      target: (ctx) => {
        const pick = toFollow(st(ctx))
        if (!pick) return null
        ctx.data.unit = pick.field.unit_id
        return chipOf(ctx, ctx.data.unit) || frame()
      },
      act: (ctx, el) => {
        ctx.world({ type: 'cinema', on: false })
        if (el.matches?.('.s3u')) ctx.click(el)
        else ctx.world({ type: 'follow', unitId: ctx.data.unit })
      },
      hold: 1200, after: 4200,
      afterUntil: (ctx) => ['arrived', 'on_scene'].includes(phaseOf(ctx)),
      afterMax: 5000,
    },
    {
      title: 'הגיע',
      text: 'דיווח בקשר שהגיע, וה-AI סיווג את ההודעה. המצלמה עולה ומראה את הבניין; המפקד מאשר בלחיצה.',
      ready: (ctx) => ['arrived', 'on_scene'].includes(phaseOf(ctx)), timeout: 1500,
      hold: 2900,
      optionalReady: true,
    },
    {
      title: 'זה Cloud-9',
      text: 'העולם הוא התסריט · ה-ML מאחד, מדרג וצופה · ה-AI המקומי ממליץ, וכל מספר נבדק · המפקד מחליט, או שולח אוטומטית · היחידות על רחובות אמיתיים, ב-GPS.',
      before: (ctx) => { ctx.world({ type: 'view', name: 'city' }); ctx.world({ type: 'cinema', on: true }) },
      hold: 5200,
    },
  ]
}

export default function DemoTour({ state, onEnd, onPrepare, onClosePanels, onFullMap }) {
  const stateRef = useRef(state)
  stateRef.current = state
  const ctl = useRef({ paused: false, skip: false, stop: false })
  const [view, setView] = useState({ i: 0, n: 1, title: '', text: '', waiting: '', hold: 0, key: 0 })
  const [paused, setPaused] = useState(false)
  const target = useRef(null)
  const ring = useRef(null)
  const cursor = useRef(null)
  const box = useRef(null)

  // keep the ring, the cursor and the box on the target, every frame (panels open, the 3D world moves)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const r = rectOf(target.current)
      const W = window.innerWidth, H = window.innerHeight
      if (ring.current) {
        ring.current.style.opacity = r ? '1' : '0'
        if (r) Object.assign(ring.current.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` })
      }
      const cx = r ? r.left + r.width / 2 : W / 2, cy = r ? r.top + r.height / 2 : H * 0.55
      if (cursor.current) cursor.current.style.transform = `translate(${Math.round(cx)}px, ${Math.round(cy)}px)`
      // the box stays in one place: centred, above the 3D world's own bar at the bottom
      if (box.current) {
        const bw = box.current.offsetWidth, bh = box.current.offsetHeight
        box.current.style.transform = `translate(${Math.round((W - bw) / 2)}px, ${Math.round(H - bh - 150)}px)`
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  // the run
  useEffect(() => {
    const c = ctl.current
    const sleep = async (ms) => {
      let left = ms
      while (left > 0) {
        if (c.stop) throw STOP
        if (c.skip) return
        await pause(100)
        if (!c.paused) left -= 100
      }
    }
    const until = async (fn, ms) => {
      const t0 = Date.now()
      while (Date.now() - t0 < ms) {
        if (c.stop) throw STOP
        if (c.skip) return false
        try { if (fn()) return true } catch { /* not there yet */ }
        await pause(250)
      }
      return false
    }
    const press = async (el) => {
      cursor.current?.classList.remove('is-press'); void cursor.current?.offsetWidth; cursor.current?.classList.add('is-press')
      await pause(260)
      realClick(el)
    }
    const ctx = {
      state: () => stateRef.current, sleep, until, click: press, data: {}, close: () => onClosePanels?.(),
      pace: (p) => toWorld({ type: 'pace', ...p }),
      world: (msg) => toWorld(msg),
      full: (on) => onFullMap?.(on),
    }
    const list = steps()
    ;(async () => {
      try {
        onPrepare?.()
        for (let i = 0; i < list.length; i++) {
          const s = list[i]
          c.skip = false
          target.current = null
          const text = () => (typeof s.text === 'function' ? s.text(ctx) : s.text)
          if (s.before) await s.before(ctx)
          if (s.ready && !s.ready(ctx)) {
            if (s.waitText) setView({ i, n: list.length, title: s.title, text: '', waiting: s.waitText, hold: 0, key: i * 10 })
            const ok = await until(() => s.ready(ctx), s.timeout || 60000)
            if (!ok && s.optionalReady) continue
          }
          let el = null
          if (s.target) {
            await until(() => (el = s.target(ctx)), s.optional ? 1200 : 9000)
            if (!el && s.optional) continue
          }
          target.current = el
          const hold = s.hold ?? (s.act ? HOLD : 4000)
          setView({ i, n: list.length, title: s.title, text: text(), waiting: '', hold, key: i * 10 + 1 })
          await sleep(hold)
          if (s.act && el && !c.skip) await s.act(ctx, el)
          if (s.after) await sleep(s.after)
          if (s.afterUntil) await until(() => s.afterUntil(ctx), s.afterMax || 20000)
        }
      } catch (e) {
        if (e !== STOP) console.error('tour', e)
      }
      onFullMap?.(false)
      onEnd?.()
    })()
    // the world back as it was: its normal pace, no orbit, the automatic camera on
    const restore = () => { toWorld({ type: 'pace', reset: true }); toWorld({ type: 'cinema', on: false }); toWorld({ type: 'auto', on: true }) }
    return () => { c.stop = true; restore() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Space pauses, → or ← skips to the next step, Esc stops
  useEffect(() => {
    const k = (e) => {
      if (e.target.closest?.('input, textarea, select')) return
      if (e.code === 'Space') { e.preventDefault(); ctl.current.paused = !ctl.current.paused; setPaused(ctl.current.paused) }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') ctl.current.skip = true
      else if (e.key === 'Escape') ctl.current.stop = true
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  const togglePause = () => { ctl.current.paused = !ctl.current.paused; setPaused(ctl.current.paused) }
  return (
    <div className="tour" aria-live="polite">
      <div ref={ring} className="tour__ring" aria-hidden="true" />
      <div ref={cursor} className="tour__cursor" aria-hidden="true">
        <svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2l17 12-8 1.5L6.5 24z" fill="#fff" stroke="#0b0c0e" strokeWidth="1.6" strokeLinejoin="round" /></svg>
        <i className="tour__press" />
      </div>
      <section ref={box} className={`tour__box${view.waiting ? ' is-waiting' : ''}`} dir="rtl">
        <header className="tour__head">
          <span className="tour__n num">{view.i + 1}/{view.n}</span>
          <b className="tour__title">{view.title}</b>
          <span className="grow" />
          <button type="button" className="iconbtn iconbtn--sm" onClick={togglePause} title={paused ? 'המשך (רווח)' : 'השהיה (רווח)'} aria-label={paused ? 'המשך' : 'השהיה'}>
            <Icon name={paused ? 'play' : 'pause'} size={13} />
          </button>
          <button type="button" className="iconbtn iconbtn--sm" onClick={() => { ctl.current.skip = true }} title="לשלב הבא (→)" aria-label="לשלב הבא">
            <Icon name="next" size={13} />
          </button>
          <button type="button" className="iconbtn iconbtn--sm" onClick={() => { ctl.current.stop = true }} title="עצירת הסיור (Esc)" aria-label="עצירת הסיור">
            <Icon name="close" size={13} />
          </button>
        </header>
        {view.waiting ? <p className="tour__wait"><span className="spinner" aria-hidden="true" />{view.waiting}</p> : <p className="tour__text">{view.text}</p>}
        {!view.waiting && view.hold > 0 && <i key={view.key} className={`tour__bar${paused ? ' is-paused' : ''}`} style={{ animationDuration: `${view.hold}ms` }} />}
      </section>
    </div>
  )
}
