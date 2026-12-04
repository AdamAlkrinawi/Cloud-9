import { useEffect, useRef, useState } from 'react'
import { toWorld } from '../map/worldLink'
import { shortUnit } from '../util'
import { Icon } from './icons'

// The demo for the judges ("סיור הדגמה"): the system walks itself through one story, a missile salvo on Beer Sheva,
// clicking the same things a commander would. It plays by itself, start to finish, in under 1:20 (PLAN below), for a
// screen recording: no words over the picture (the voice-over says them). A ring marks what to look at, a cursor
// moves there and clicks, and the 3D world's camera is always on what is happening at that moment.
// The salvo runs in the 3D world, its reports reach the server, the ML groups and scores them, the bodies answer and
// the units drive: the tour waits for those, arranges the panels, and clicks. The local language model is off
// while it runs (App.jsx, POST /assistant), because its pace cannot be planned to the second: the AI's words on
// screen are scripted (tourScript.js: built from the state, shown at once), and the server reads the units' radio
// messages by its rules. The whole console stays on screen.
// Start: "סיור הדגמה" in the top bar, or ?tour in the address (?tour=manual: → moves to the next step).
// Space: pause. → or ←: next. Esc: stop.

const STOP = Symbol('stop')
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]
const withText = (sel, text, root = document) => $$(sel, root).find((el) => el.textContent.includes(text)) || null
const navItem = (label) => $$('.nav__item').find((b) => b.querySelector('.nav__label')?.textContent.trim() === label) || null
const frame = () => document.querySelector('iframe.map__world')
const wdoc = () => { try { return frame()?.contentDocument || null } catch { return null } }
const w$ = (sel) => wdoc()?.querySelector(sel) || null
const w$$ = (sel) => [...(wdoc()?.querySelectorAll(sel) || [])]
const shown = (el) => !!el && el.isConnected && el.style.display !== 'none' && el.getClientRects().length > 0

// where an element is on the dashboard's screen (an element inside the 3D world: plus where the world's frame is,
// and only the part of it inside the frame)
function rectOf(el) {
  if (!shown(el)) return null
  const r = el.getBoundingClientRect()
  let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  let within = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  if (el.ownerDocument !== document) {
    const f = frame()?.getBoundingClientRect()
    if (!f) return null
    box = { left: r.left + f.left, top: r.top + f.top, right: r.right + f.left, bottom: r.bottom + f.top }
    within = { left: f.left, top: f.top, right: f.right, bottom: f.bottom }
  }
  const left = Math.max(box.left, within.left), top = Math.max(box.top, within.top)
  const right = Math.min(box.right, within.right), bottom = Math.min(box.bottom, within.bottom)
  if (right - left < 4 || bottom - top < 4) return null
  return { left, top, width: right - left, height: bottom - top }
}
const resolve = (t) => { try { return typeof t === 'function' ? t() : t } catch { return null } }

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
    await sleep(40)
  }
}

// ---------------------------------------------------------------- the story
// Each step: when it should start (at, seconds from the start of the tour) and what it does. A step that starts late
// (the world loaded slowly, the AI took its time) gives the time back from its own reading pauses (ctx.hold), so the
// end stays where it is: about 1:15, never past 1:20.
// Every wait for the server (the bodies' answers, the ambulance) is bounded, so the tour is over by HARD_END_S
// whatever happens.
const PLAN_END_S = 74
const HARD_END_S = 78
const QUESTION = 'מה הכי דחוף עכשיו?'
const DRIVE_S = 18             // the ambulance's drive, in real seconds (the world's pace is set to make it so)
const WATCH_S = 6.5            // how much of that drive the tour watches on the map, before it arrives

function steps() {
  const st = (ctx) => ctx.state()
  const eventsOf = (ctx, inc) => (inc?.event_ids || []).map((id) => st(ctx).events.find((e) => e.id === id)).filter(Boolean)
  const placed = (ctx) => (st(ctx).incidents || []).filter((i) => eventsOf(ctx, i).some((e) => e.location?.lat != null))
  // where an incident is: its most dangerous report with a place (the 3D world puts its mark there)
  const placeOf = (ctx, inc) => eventsOf(ctx, inc).filter((e) => e.location?.lat != null).sort((a, b) => (b.risk?.score || 0) - (a.risk?.score || 0))[0]?.location || null
  const cyberInc = (ctx) => (st(ctx).incidents || []).find((i) => eventsOf(ctx, i).some((e) => e.category === 'cyber')) || null
  // the story's incident: the building that was hit and burns (red, critical); else the most urgent one with a place
  const burning = (ctx) => {
    const red = placed(ctx).filter((i) => i.score >= 75).sort((a, b) => b.score - a.score)
    return red.find((i) => eventsOf(ctx, i).some((e) => /הרוג|קרס|לכוד|שריפ|בוער/.test(`${e.title} ${e.description || ''}`))) || red[0] || null
  }
  // an orange one (high, 50–74): a hit with damage rather than a fall in an open field, the most reports first
  const orange = (ctx) => placed(ctx).filter((i) => i.score >= 50 && i.score < 75 && i.id !== ctx.data.red?.id)
    .sort((a, b) => Number(/פגיע/.test(b.label || '')) - Number(/פגיע/.test(a.label || '')) || b.score - a.score)[0] || null
  const incById = (ctx, id) => (st(ctx).incidents || []).find((i) => i.id === id) || null
  // the incident the tour follows, as the state has it now (reports keep joining it)
  const story = (ctx) => incById(ctx, ctx.data.red?.id) || burning(ctx)
  const tasksOf = (ctx, inc) => { const ids = new Set(inc?.event_ids || []); return (st(ctx).tasks || []).filter((t) => (t.event_ids || []).some((e) => ids.has(e))) }
  // the ambulance's task: what was forwarded to מד״א for the story's incident
  const mdaTask = (ctx) => {
    const type = (t) => st(ctx).resources.find((r) => r.id === (t.field?.unit_id || t.resource_id))?.type
    const mine = tasksOf(ctx, story(ctx))
    return mine.find((t) => /מד״א/.test(t.forward?.agency || '')) || mine.find((t) => type(t) === 'ambulance') || null
  }
  const phaseOf = (ctx) => mdaTask(ctx)?.field?.phase || null
  // it arrived: it said so on the radio, or its GPS is at the address (the radio message may still be on its way)
  // a wait for the AI or the world, cut so the end stays before HARD_END_S (after: seconds the rest still needs)
  const spare = (ctx, most, after) => Math.max(800, Math.min(most, (HARD_END_S - after - ctx.t()) * 1000))
  const arrived = (ctx) => ['arrived', 'on_scene'].includes(phaseOf(ctx)) || (phaseOf(ctx) === 'en_route' && mdaTask(ctx)?.field?.remaining_km === 0)

  // ---- the console
  const card = () => $('.drawer.is-open .card')
  const cardShows = (inc) => !!inc && !!card()?.querySelector('.card__meta')?.textContent.includes(inc.id)
  const cardTop = () => $('.drawer.is-open .card__top')
  const section = (title) => $$('.drawer.is-open .cs').find((s) => s.querySelector('.cs__h')?.textContent.includes(title)) || null
  const bodyBtn = (name) => $$('.drawer.is-open .bodies .body').find((b) => b.textContent.includes(name)) || null
  const goBtn = () => $('.drawer.is-open .card__act .btn--go:not(:disabled)')

  // ---- the 3D world
  const look = (ctx, at) => at && ctx.world({ type: 'focus', lat: at.lat, lng: at.lng, force: true })
  // an incident's mark in the 3D world: the one of that colour nearest to the middle of the picture (the camera looks
  // at it), or the open incident's own mark once the card is on it
  const markOf = (level) => {
    const f = frame()?.getBoundingClientRect()
    if (!f) return null
    const mid = { x: f.width / 2, y: f.height / 2 }
    const d = (el) => { const r = el.getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - mid.x, r.top + r.height / 2 - mid.y) }
    return w$$(`.s3.s3--${level}`).filter(shown).sort((a, b) => d(a) - d(b))[0] || null
  }
  // a unit's chip in the 3D world, when it is in the picture
  const chipOf = (ctx, id) => {
    const name = shortUnit(st(ctx).resources.find((r) => r.id === id)?.name || '')
    const el = name && w$$('.s3u').find((x) => x.querySelector('.s3u__tag b')?.textContent === name)
    return shown(el) ? el : null
  }

  // an incident on the map: the camera flies to it, the ring marks it, a click opens it on the card
  const showIncident = async (ctx, inc, level, { read = 1800 } = {}) => {
    if (!inc) return
    look(ctx, placeOf(ctx, inc))
    ctx.ring(null)
    await ctx.sleep(1400)
    const mark = markOf(level)
    if (mark) {
      ctx.ring(() => (mark.isConnected ? mark : markOf(level)))
      await ctx.sleep(450)
      await ctx.click(mark)
    }
    await ctx.until(() => cardShows(inc), 1200)
    await ctx.sleep(250)
    ctx.ring(cardTop)
    ctx.park()
    await ctx.hold(read, read * 0.75)
  }

  return [
    {
      id: 'city', at: 0,
      // the whole city, the whole console; then the salvo button
      run: async (ctx) => {
        ctx.layout({ dock: 'inbox', drawer: false })
        const t0 = ctx.t()
        await ctx.until(() => !!w$('[data-go]') && !w$('#boot'), 60000)
        ctx.world({ type: 'cinema', on: false })
        ctx.world({ type: 'auto', on: true })              // the world's own director films the salvo
        ctx.world({ type: 'view', name: 'overview' })
        ctx.world({ type: 'clean', on: 'go' })
        // an earlier run's reports, or a salvo that is still running: back to a quiet city first
        if (st(ctx).events.length || w$('[data-go]')?.disabled) {
          w$('[data-reset]')?.click()
          await ctx.until(() => !st(ctx).events.length && !w$('[data-go]')?.disabled, 4000)
          ctx.world({ type: 'view', name: 'overview' })
        }
        await ctx.sleep(Math.max(1000, 2700 - (ctx.t() - t0) * 1000))
        const go = w$('[data-go]')
        ctx.ring(go)
        await ctx.sleep(650)
        ctx.pace({ speed: 60, sky: 6, after: 120 })        // the battle in the sky at a pace you can watch, the reports fast
        await ctx.click(go)
        ctx.world({ type: 'clean', on: 'all' })
        ctx.ring(null)
        ctx.park()
      },
    },
    {
      id: 'salvo', at: 4.3,
      // missiles and interceptors over the city, the hits, the first reports into "מה מחכה לך"; until the cyber alert
      run: async (ctx) => {
        const t0 = ctx.t()
        await ctx.until(() => {
          if ($('.drawer.is-open')) ctx.layout({ drawer: false })   // a wide screen opens the card by itself: not yet
          return ctx.t() - t0 > 9 && !!cyberInc(ctx)
        }, 16000)
      },
    },
    {
      id: 'cyber', at: 16.7,
      // the cyber attack on the power grid: the alert in "מה מחכה לך", opened on the card, long enough to read;
      // the camera on the half of the city that went dark
      run: async (ctx) => {
        const inc = cyberInc(ctx)
        ctx.world({ type: 'auto', on: false })               // from here the camera goes where the tour looks
        ctx.world({ type: 'cinema', on: true })
        const row = () => $$('.dock .inrow--fwd').find((r) => r.textContent.includes('סייבר')) || null
        await ctx.until(row, 1500)
        if (row()) {
          row().scrollIntoView({ block: 'nearest' })
          ctx.ring(row)
          await ctx.sleep(1700)
          await ctx.click(row()?.querySelector('.inrow__open'))
        }
        ctx.layout({ dock: null, drawer: true })
        if (inc && !cardShows(inc)) await ctx.until(() => cardShows(inc), 1200)
        await ctx.sleep(300)
        ctx.ring(cardTop)
        ctx.park()
        if (inc && placeOf(ctx, inc)) look(ctx, placeOf(ctx, inc))   // the substations that were cut off, in the dark half
        await ctx.hold(5600, 4800)
      },
    },
    {
      id: 'red', at: 25,
      // a red incident, as it came in: the building that was hit
      run: async (ctx) => {
        ctx.data.red = burning(ctx)
        await showIncident(ctx, ctx.data.red, 'critical')
      },
    },
    {
      id: 'orange', at: 29.6,
      // an orange one
      run: async (ctx) => { await showIncident(ctx, orange(ctx), 'high') },
    },
    {
      id: 'ml', at: 34.2,
      // the ML grouped the reports into incidents: the count in the bottom bar, the list, every incident in the city
      run: async (ctx) => {
        ctx.world({ type: 'frame' })
        const stage = () => $$('.rail .stage').find((s) => /איחד/.test(s.textContent)) || withText('.rail .stage', 'אירועים')
        ctx.ring(stage)
        await ctx.sleep(800)
        if (stage() && !stage().classList.contains('is-open')) await ctx.click(stage())
        await ctx.until(() => !!$('.sheet'), 1500)
        ctx.ring(() => $('.sheet'))
        ctx.park()
        await ctx.hold(2300, 1800)
        // back to the story's incident, from the list: its reports are one incident now
        const inc = story(ctx)
        const row = () => $$('.sheet__list .row').find((r) => inc && r.textContent.includes(inc.event_ids.length === 1 ? 'דיווח אחד' : `${inc.event_ids.length} דיווחים`)
          && /הרוג|קרס|לכוד/.test(r.textContent)) || $('.sheet__list .row')
        if (row()) {
          ctx.ring(row)
          await ctx.sleep(500)
          await ctx.click(row()?.querySelector('.row__main'))
        }
        await ctx.sleep(350)
        $('.sheet__head .iconbtn')?.click()
      },
    },
    {
      id: 'ai-advice', at: 39.8,
      // the local AI's recommendation on that incident: what first and why, checked against the state
      run: async (ctx) => {
        const inc = story(ctx)
        await ctx.until(() => cardShows(inc), 1500)
        ctx.ring(() => $('.drawer.is-open .rec') || cardTop())
        ctx.park()
        await ctx.until(() => !!$('.drawer.is-open .rec__src'), 1500)
        await ctx.hold(3800, 3000)
      },
    },
    {
      id: 'forward', at: 44.3,
      // the commander decides: מד״א joins the recommended body, one click forwards the report
      run: async (ctx) => {
        ctx.pace({ speed: 60 })                              // מד״א answers at once; its ambulance drives while the AI sums up
        let mda = bodyBtn('מד״א')
        if (!mda && $('.drawer.is-open .body--more')) { $('.drawer.is-open .body--more').click(); await ctx.sleep(200); mda = bodyBtn('מד״א') }
        if (mda && !mda.classList.contains('is-on')) {
          mda.scrollIntoView({ block: 'nearest' })
          ctx.ring(() => bodyBtn('מד״א'))
          await ctx.sleep(450)
          await ctx.click(mda)
          await ctx.sleep(400)
        }
        ctx.ring(goBtn)
        await ctx.sleep(350)
        if (goBtn()) await ctx.click(goBtn())
        // the ambulance's drive lasts DRIVE_S on screen: once מד״א says which unit goes and how far it is, the
        // world's pace is set for that (the server times the drive when the unit says it left; if the AI is slow
        // to read that radio message, the drive is made shorter by as much)
        const sent = ctx.t()
        ctx.background(async (alive) => {
          let pace = 0
          while (alive()) {
            const f = mdaTask(ctx)?.field
            if (f?.phase && f.phase !== 'dispatched') { ctx.data.arriveAt = ctx.t() + (ctx.data.drive || DRIVE_S) + 0.5; return }
            if (f?.eta_minutes) {
              const drive = Math.max(6, DRIVE_S - Math.max(0, ctx.t() - sent - 4))
              const speed = Math.min(120, Math.max(4, Math.round((f.eta_minutes * 60 / drive) * 10) / 10))
              if (Math.abs(speed - pace) > speed * 0.08) { pace = speed; ctx.data.drive = drive; ctx.pace({ speed }) }
            }
            await pause(250)
          }
        })
        await ctx.until(() => tasksOf(ctx, story(ctx)).length > 0 && !!section('מה הועבר'), 2500)
        section('מה הועבר')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        ctx.ring(() => section('מה הועבר'))
        ctx.park()
        await ctx.hold(1900, 1300)
      },
    },
    {
      id: 'ai-summary', at: 48.8,
      // the AI assistant: its summary of the whole picture
      run: async (ctx) => {
        ctx.ring(null)
        ctx.layout({ drawer: false })
        const item = navItem('עוזר AI')
        ctx.ring(item)
        await ctx.sleep(400)
        if (!$('.copilot--docked')) await ctx.click(item)
        await ctx.until(() => !!$('.copilot--docked .copilot__summary'), 1500)
        ctx.ring(() => $('.copilot--docked .copilot__summary'))
        ctx.park()
        await ctx.hold(3800, 3000)
      },
    },
    {
      id: 'ai-answer', at: 53.5,
      // a question to the AI, and its answer from the state
      run: async (ctx) => {
        const quick = () => $$('.copilot--docked .copilot__quick button').find((b) => b.textContent.includes('הכי דחוף')) || null
        const input = () => $('.copilot--docked .copilot__form input:not(:disabled)')
        if (quick()) {
          quick().scrollIntoView({ block: 'nearest' })
          ctx.ring(quick)
          await ctx.sleep(500)
          await ctx.click(quick())
        } else if (input()) {
          ctx.ring(() => $('.copilot--docked .copilot__form'))
          await typeInto(input(), QUESTION, ctx.sleep)
          await ctx.click($('.copilot--docked .copilot__form button[type=submit]'))
        } else return
        const qa = () => $$('.copilot--docked .copilot__log .qa').pop() || null
        ctx.ring(qa)
        ctx.park()
        const answered = await ctx.until(() => { const a = qa()?.querySelector('.qa__a'); return !!a && !/בודק את תמונת המצב/.test(a.textContent) }, 4000)
        if (!answered) return
        await ctx.sleep(150)
        qa()?.scrollIntoView({ block: 'nearest' })
        await ctx.hold(3800, 3000)
        // the ambulance drives meanwhile: on to it when WATCH_S of its drive are left
        if (ctx.data.arriveAt) await ctx.until(() => arrived(ctx) || ctx.t() >= ctx.data.arriveAt - WATCH_S, spare(ctx, 3000, 13))
      },
    },
    {
      id: 'ambulance', at: 61.5,
      // the ambulance coming to the burning building, by its GPS reports: the camera stays over the building, the
      // ambulance drives into the picture (the ring is on it), until it says it arrived
      run: async (ctx) => {
        ctx.ring(null)
        ctx.layout({ dock: null, drawer: true })
        await ctx.until(() => !!mdaTask(ctx)?.field?.unit_id, 3000)
        const unit = mdaTask(ctx)?.field?.unit_id
        if (!unit) return
        const line = () => $$('.drawer.is-open .tl').find((x) => /מד״א/.test(x.querySelector('.tl__who')?.textContent || '')) || null
        line()?.scrollIntoView({ block: 'nearest' })
        // the building, a little towards where the ambulance comes from
        const to = placeOf(ctx, story(ctx)), from = st(ctx).resources.find((r) => r.id === unit)?.position
        if (to) look(ctx, from ? { lat: to.lat + (from.lat - to.lat) * 0.3, lng: to.lng + (from.lng - to.lng) * 0.3 } : to)
        ctx.park()
        ctx.ring(() => chipOf(ctx, unit))
        await ctx.until(() => arrived(ctx), spare(ctx, 11000, 6.5))
        // it is at the building; then its line on the card, and the commander confirms
        await ctx.hold(1900, 1400)
        line()?.scrollIntoView({ block: 'nearest' })
        ctx.ring(line)
        const here = () => $$('.btn', line() || document.createElement('i')).find((b) => b.textContent.includes('במקום')) || null
        await ctx.until(here, 1200)
        if (here()) { await ctx.click(here()); await ctx.sleep(800) } else await ctx.sleep(500)
      },
    },
    {
      id: 'close', at: 70.5,
      // the whole city again, the console as it started
      run: async (ctx) => {
        ctx.ring(null)
        ctx.park()
        ctx.world({ type: 'view', name: 'overview' })
        ctx.layout({ dock: 'inbox', drawer: false })
        await ctx.sleep(Math.max(2600, Math.min(3500, (PLAN_END_S - ctx.t()) * 1000)))
      },
    },
  ]
}

export default function DemoTour({ state, onEnd, onPrepare, onLayout }) {
  const stateRef = useRef(state)
  stateRef.current = state
  const ctl = useRef({ paused: false, skip: false, stop: false })
  const [view, setView] = useState({ i: 0, n: 1, id: '' })
  const [paused, setPaused] = useState(false)
  const ringOn = useRef(null)          // what the ring marks: an element, or a function that finds it (every frame)
  const ringNew = useRef(false)        // a new target: the ring appears there, it does not fly across the screen
  const cursorOn = useRef(null)        // where the cursor goes
  const cursorAt = useRef(null)        // where it last was: it rests there
  const ring = useRef(null)
  const cursor = useRef(null)
  const box = useRef(null)

  // keep the ring and the cursor on their targets, every frame (panels open, lists re-render, the 3D world moves)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const W = window.innerWidth, H = window.innerHeight
      const on = resolve(ringOn.current)
      const r = rectOf(on)
      if (ring.current) {
        const el = ring.current
        const place = () => Object.assign(el.style, { left: `${r.left - 5}px`, top: `${r.top - 5}px`, width: `${r.width + 10}px`, height: `${r.height + 10}px` })
        if (!r) el.style.opacity = '0'
        else if (ringNew.current || el.style.opacity !== '1') {
          // somewhere new: in place at once, then fading in
          ringNew.current = false
          el.style.transition = 'none'; el.style.opacity = '0'; place(); void el.offsetWidth
          el.style.transition = 'opacity 0.25s'; el.style.opacity = '1'
        } else {
          // the same thing, moving or growing: glide with a panel, stick to a mark in the 3D world
          el.style.transition = on.ownerDocument !== document ? 'opacity 0.25s' : ''
          place()
        }
      }
      const c = rectOf(resolve(cursorOn.current))
      if (c) cursorAt.current = { x: c.left + c.width / 2, y: c.top + Math.min(c.height / 2, 60) }
      const at = cursorAt.current || { x: W * 0.5, y: H * 0.62 }
      if (cursor.current) cursor.current.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`
      // the controls: the bottom-left corner, out of the picture (they show only under the mouse)
      if (box.current) box.current.style.transform = `translate(16px, ${Math.round(H - box.current.offsetHeight - 16)}px)`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  // the run
  useEffect(() => {
    const c = ctl.current
    const started = Date.now()
    let pausedMs = 0, debt = 0
    const alive = () => !c.stop
    const sleep = async (ms) => {
      let left = ms
      while (left > 0) {
        if (c.stop) throw STOP
        if (c.skip) return
        const d = Math.min(50, left)
        await pause(d)
        if (c.paused) pausedMs += d
        else left -= d
      }
    }
    const until = async (fn, ms) => {
      let left = ms
      while (left > 0) {
        if (c.stop) throw STOP
        if (c.skip) return false
        try { if (fn()) return true } catch { /* not there yet */ }
        await pause(100)
        if (c.paused) pausedMs += 100
        else left -= 100
      }
      return false
    }
    const ctx = {
      state: () => stateRef.current, data: {}, sleep, until,
      t: () => (Date.now() - started - pausedMs) / 1000,
      // a reading pause: shorter (down to min) when the tour runs behind its plan
      hold: async (ms, min = ms * 0.6) => {
        const cut = Math.min(debt, Math.max(0, ms - min))
        debt -= cut
        await sleep(ms - cut)
      },
      ring: (t) => { ringOn.current = t; ringNew.current = true },
      // the cursor rests beside what is shown, out of the way of the text
      park: () => { cursorOn.current = null },
      click: async (el) => {
        if (!el) return
        cursorOn.current = el
        await sleep(620)                                    // the cursor gets there
        cursor.current?.classList.remove('is-press'); void cursor.current?.offsetWidth; cursor.current?.classList.add('is-press')
        await pause(240)
        if (c.stop) throw STOP
        realClick(el)
      },
      layout: (l) => onLayout?.(l),
      pace: (p) => toWorld({ type: 'pace', ...p }),
      world: (msg) => toWorld(msg),
      background: (fn) => { fn(alive).catch((e) => console.error('tour', e)) },
    }
    const list = steps()
    // ?tour=manual: each step does its own clicks, then waits for → (or the next-step button) before the next one
    const manual = new URLSearchParams(location.search).get('tour') === 'manual'
    ;(async () => {
      try {
        onPrepare?.()
        for (let i = 0; i < list.length; i++) {
          const s = list[i]
          c.skip = false
          debt = manual ? 0 : Math.max(0, ctx.t() - s.at) * 1000
          setView({ i, n: list.length, id: s.id })
          await s.run(ctx)
          if (manual && i < list.length - 1) { c.skip = false; await until(() => false, 36e5) }
        }
      } catch (e) {
        if (e !== STOP) console.error('tour', e)
      }
      onEnd?.()
    })()
    // the world back as it was: its normal pace, no orbit, its own buttons, the automatic camera on
    const restore = () => { toWorld({ type: 'pace', reset: true }); toWorld({ type: 'cinema', on: false }); toWorld({ type: 'clean', on: false }); toWorld({ type: 'follow', unitId: null }); toWorld({ type: 'auto', on: true }) }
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
    <div className="tour" aria-live="polite" data-step={view.i + 1} data-title={view.id}>
      <div ref={ring} className="tour__ring" aria-hidden="true" />
      <div ref={cursor} className="tour__cursor" aria-hidden="true">
        <svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2l17 12-8 1.5L6.5 24z" fill="#fff" stroke="#0b0c0e" strokeWidth="1.6" strokeLinejoin="round" /></svg>
        <i className="tour__press" />
      </div>
      <section ref={box} className="tour__box" dir="rtl">
        <header className="tour__head">
          <span className="tour__n num">{view.i + 1}/{view.n}</span>
          <button type="button" className="iconbtn iconbtn--sm" title="מסך מלא, בלי הדפדפן (F11)" aria-label="מסך מלא"
            onClick={() => { if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {}) }}>
            <Icon name="expand" size={13} />
          </button>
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
      </section>
    </div>
  )
}
