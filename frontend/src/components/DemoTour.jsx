import { useEffect, useRef, useState } from 'react'
import { shortUnit } from '../util'
import { Icon } from './icons'

// The demo for the judges ("סיור הדגמה"): the system walks itself through a missile salvo on Beer Sheva, clicking the
// same buttons a commander would. A small box says where it is about to click and why, a ring marks the spot, a
// cursor moves there and clicks. Nothing is staged: the salvo runs in the 3D world, its reports reach the server, the
// ML and the local AI do what they do; the tour only waits for things to happen, and clicks.
// Start: "סיור הדגמה" in the top bar, or ?tour in the address. Space: pause. → or ←: next step. Esc: stop.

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

// the steps: what the box says, where it clicks, and what it waits for
function steps() {
  const st = (ctx) => ctx.state()
  const openDock = (label, key) => ({
    target: () => navItem(label),
    act: (ctx, el) => { if (!$(`.dock--${key}`)) ctx.click(el) },
  })
  const moving = (s) => (s.tasks || []).filter((t) => t.field?.unit_id && ['dispatched', 'en_route'].includes(t.field.phase))
  return [
    {
      title: 'Cloud-9 · מרכז שליטה עירוני',
      text: 'באר שבע האמיתית (OpenStreetMap) בתלת-ממד. העולם המדומה הוא התסריט היחיד: המערכת יודעת רק את מה שמדווח לה, כמו במציאות.',
      ready: () => !!w$('[data-go]') && !w$('#boot'), waitText: 'העולם התלת-ממדי נטען…', timeout: 60000,
      hold: 6000,
    },
    {
      title: 'מפעילים מטח טילים',
      text: 'עשרה טילים לעבר העיר. כיפת ברזל מיירטת, ומה שנופל יוצר דיווחים: מוקד 106, מד״א, רשתות חברתיות, חיישנים.',
      target: () => w$('[data-go]'),
      act: (ctx, el) => { if (!/פעיל/.test(el.textContent)) ctx.click(el) },
      after: 1500,
    },
    {
      title: 'השמיים ממזרח',
      text: 'המטח כפי שהוא קורה בעולם: שיגורים, מיירטים ופגיעות. את זה המערכת לא רואה. היא תדע רק מה שידווח לה.',
      target: () => w$('[data-cam="sky"]'),
      act: (ctx, el) => ctx.click(el),
      after: 9000,
    },
    {
      ...openDock('כיפת ברזל', 'dome'),
      title: 'לוח כיפת ברזל',
      text: 'המספרים של העולם המדומה: כמה זוהו, יורטו ונפלו, ומצב הסוללות. זה התסריט, לא הידע של המערכת.',
      after: 5000,
    },
    {
      title: 'הדיווחים נכנסים',
      text: 'כך נראה הבלגן: דיווחים מכל הכיוונים בתוך דקות, חלקם על אותו דבר, חלקם לא מדויקים.',
      ready: (ctx) => st(ctx).events.length >= 6, waitText: 'מחכים לדיווחים מהשטח…', timeout: 90000,
      target: () => withText('.stage', 'דיווחים נכנסו'),
      act: (ctx, el) => { if (!el.classList.contains('is-open')) ctx.click(el) },
      after: 4500,
    },
    {
      title: 'ה-ML עושה סדר',
      text: (ctx) => `מודל קישור שאומן מחבר דיווחים על אותו אירוע לפי מקום, זמן ותוכן: ${st(ctx).events.length} דיווחים הם ${st(ctx).incidents.length} אירועים.`,
      target: () => withText('.stage', 'אירועים'),
      act: (ctx, el) => { if (!el.classList.contains('is-open')) ctx.click(el) },
      after: 4500,
    },
    {
      title: 'האירוע החמור ביותר',
      text: 'הרשימה ממוינת לפי ציון הסיכון של ה-ML, שאומן על קריאות 911 אמיתיות. לוחצים לפתוח את כרטיס ההחלטה.',
      target: () => $('.sheet__list .row__main'),
      act: async (ctx, el) => {
        await ctx.click(el)
        await ctx.sleep(700)
        $('.sheet__head .iconbtn')?.click()          // the list closes; the card and the 3D world stay
      },
      after: 2500,
    },
    {
      title: 'האירוע בתלת-ממד',
      text: 'כל אירוע מרחף מעל המקום שלו: הטבעת היא ציון הסיכון, ×N הוא כמה דיווחים חוברו אליו, והעיגול על הקרקע מסמן את האזור. לחיצה: טסים אליו.',
      target: () => w$('.s3.is-focus') || w$('.s3.s3--t1') || w$('.s3'),
      act: (ctx, el) => ctx.click(el),
      after: 5000,
    },
    {
      title: 'ה-AI ממליץ, המספרים נבדקים',
      text: 'מודל שפה מקומי (בלי ענן) מסביר מה לעשות קודם לפי "חיי אדם קודם" ומנסח הודעה לגורם. כל מספר שהוא כותב נבדק מול המצב.',
      target: () => $('.drawer .card') || $('.card'),
      hold: 7000,
    },
    {
      title: 'המפקד מחליט',
      text: 'לחיצה אחת מעבירה את הדיווח לגוף הנכון: מד״א, כבאות, משטרה. הגוף בוחר יחידה פנויה, והיא יוצאת לדרך.',
      target: () => $('.card__act .btn--go:not(:disabled)'),
      act: (ctx, el) => ctx.click(el),
      after: 3000,
    },
    {
      title: 'שליחה אוטומטית',
      text: 'בעומס אפשר לתת למערכת לשלוח לבד: כל הצעה יוצאת מיד, חיי אדם קודם. המתג כבוי בהתחלה, וההדלקה היא האישור של המפקד.',
      target: () => $('.hudbtn--auto'),
      act: (ctx, el) => { if (!el.classList.contains('is-on')) ctx.click(el) },
      after: 3500,
    },
    {
      ...openDock('צוותי שטח', 'units'),
      title: 'צוותי השטח',
      text: 'כל יחידה מוצגת במיקום ה-GPS האחרון שדיווחה, עם מה שהיא עושה עכשיו.',
      after: 2500,
    },
    {
      title: 'עוקבים אחרי אמבולנס',
      text: 'לחיצה על יחידה: המצלמה בתלת-ממד צמודה אליה מאחור, לאורך רחובות אמיתיים, לפי דיווחי ה-GPS שלה.',
      ready: (ctx) => moving(st(ctx)).length > 0, waitText: 'מחכים שיחידה תצא לדרך…', timeout: 45000,
      target: (ctx) => {
        const s = st(ctx)
        const all = moving(s)
        const pick = all.find((t) => s.resources.find((r) => r.id === t.field.unit_id)?.type === 'ambulance') || all[0]
        if (!pick) return null
        ctx.data.unit = pick.field.unit_id
        const name = shortUnit(s.resources.find((r) => r.id === pick.field.unit_id)?.name || '')
        return [...document.querySelectorAll('.dock--units .urow')].find((b) => b.textContent.includes(name)) || null
      },
      act: (ctx, el) => ctx.click(el),
      after: 8000,
      afterUntil: (ctx) => ['arrived', 'on_scene'].includes(st(ctx).tasks.find((t) => t.field?.unit_id === ctx.data.unit)?.field?.phase),
      afterMax: 40000,
    },
    {
      title: 'הגיעה',
      text: 'היחידה דיווחה בקשר שהגיעה, וה-AI סיווג את ההודעה. המצלמה מראה את הבניין. המפקד מאשר בלחיצה.',
      // the "כן, במקום" of the unit the camera follows (its row in the field teams list)
      target: (ctx) => {
        const name = shortUnit(st(ctx).resources.find((r) => r.id === ctx.data.unit)?.name || '')
        const row = name && [...document.querySelectorAll('.dock--units .urow')].find((b) => b.textContent.includes(name))
        const ask = row?.parentElement?.querySelector('.urow__ask')
        return ask ? withText('button', 'כן, במקום', ask) : null
      },
      act: (ctx, el) => ctx.click(el),
      after: 5000,
      optional: true,
    },
    {
      ...openDock('כיפת ברזל', 'dome'),
      title: 'מתקפת סייבר',
      text: 'באמצע המטח: מתקפת סייבר על רשת החשמל, דרך מערכת הבקרה של חברת החשמל. מזרח העיר בחושך.',
      after: 1500,
    },
    {
      title: 'מה זה מפיל',
      text: (ctx) => (w$('.dome__cyberbtn:disabled') || $('.dome__cyberbtn:disabled')
        ? 'המתקפה כבר קרתה: תחנות המשנה נותקו. עכשיו השאלה היא מה ייפול בעקבות זה.'
        : 'מפעילים את המתקפה מכאן. מיד אחר כך: מה ייפול בעקבותיה.'),
      target: () => $('.dome__cyberbtn'),
      act: (ctx, el) => { if (!el.disabled) ctx.click(el) },
      after: 3500,
    },
    {
      ...openDock('תלויות', 'graph'),
      title: 'שרשרת התלויות',
      text: 'ה-ML מחשב מה ייפול הבא ומתי: תחנת משנה, שאיבת מים, בית חולים. כך יודעים מה להגן עליו קודם.',
      after: 7000,
    },
    {
      title: 'סורוקה בתלת-ממד',
      text: 'האתרים הקריטיים מסומנים גם בעולם: אדום נפגע, סגול: ה-ML צופה שייפגע, ובעוד כמה דקות.',
      target: () => w$('[data-places] [data-cam="soroka"]'),
      act: (ctx, el) => ctx.click(el),
      after: 6000,
    },
    {
      ...openDock('עוזר AI', 'ai'),
      title: 'שואלים את ה-AI',
      text: 'שאלה בעברית. התשובה רק מהנתונים במערכת, והמספרים בה נבדקים מול המצב.',
      after: 1200,
    },
    {
      title: '"מה הכי דחוף עכשיו?"',
      text: 'ה-AI המקומי עונה מתוך המצב: האירועים, הציונים, היחידות והתחזית.',
      target: () => $('.copilot__form input'),
      act: async (ctx, el) => {
        ctx.data.answers = document.querySelectorAll('.copilot__log .qa__a:not(.is-none)').length
        await typeInto(el, 'מה הכי דחוף עכשיו?', ctx.sleep)
        await ctx.sleep(400)
        el.form?.requestSubmit()
      },
      after: 2500,
      // until the answer is there (the local model takes a few seconds), then time to read it
      afterUntil: (ctx) => document.querySelectorAll('.copilot__log .qa__a:not(.is-none)').length > (ctx.data.answers || 0),
      afterMax: 40000,
    },
    {
      title: 'התשובה',
      text: 'כל מספר ומזהה בתשובה נבדק מול המצב לפני שהוא מוצג. מה שלא עובר את הבדיקה, לא מגיע למסך.',
      target: () => [...document.querySelectorAll('.copilot__log .qa__a:not(.is-none)')].pop() || null,
      hold: 7000,
      optional: true,
    },
    {
      title: 'תחקיר',
      text: 'מה קרה מתי, וכמה מהר הגבנו: מהדיווח הראשון ועד שיחידה הגיעה. הכול מהמצב, בלי AI.',
      target: () => withText('.hudbtn', 'תחקיר'),
      act: (ctx, el) => ctx.click(el),
      after: 7000,
    },
    {
      title: 'זה Cloud-9',
      text: 'העולם הוא התסריט · ה-ML מאחד, מדרג וצופה · ה-AI המקומי מסביר וממליץ, וכל מספר נבדק · המפקד מחליט, או שולח אוטומטית · היחידות נעות ב-GPS על רחובות אמיתיים.',
      target: () => w$('[data-cam="city"]'),
      act: (ctx, el) => { ctx.close(); ctx.click(el) },
      hold: 2500,
      after: 9000,
    },
  ]
}

export default function DemoTour({ state, onEnd, onPrepare, onClosePanels }) {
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
      if (box.current) {
        const bw = box.current.offsetWidth, bh = box.current.offsetHeight
        let x = cx - bw / 2, y
        if (!r) y = H - bh - 90
        else if (r.top + r.height + 18 + bh < H - 10) y = r.top + r.height + 18
        else y = r.top - bh - 18
        x = Math.max(12, Math.min(W - bw - 12, x))
        y = Math.max(60, Math.min(H - bh - 12, y))
        box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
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
    const ctx = { state: () => stateRef.current, sleep, until, click: press, data: {}, close: () => onClosePanels?.() }
    const list = steps()
    ;(async () => {
      try {
        onPrepare?.()
        for (let i = 0; i < list.length; i++) {
          const s = list[i]
          c.skip = false
          target.current = null
          const text = () => (typeof s.text === 'function' ? s.text(ctx) : s.text)
          if (s.ready && !s.ready(ctx)) {
            setView({ i, n: list.length, title: s.title, text: '', waiting: s.waitText || 'מחכים…', hold: 0, key: i * 10 })
            await until(() => s.ready(ctx), s.timeout || 60000)
          }
          let el = null
          if (s.target) {
            await until(() => (el = s.target(ctx)), s.optional ? 4000 : 9000)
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
      onEnd?.()
    })()
    return () => { c.stop = true }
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
