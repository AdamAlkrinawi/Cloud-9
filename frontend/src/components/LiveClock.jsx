import { useEffect, useState } from 'react'
import { Icon } from './icons'

// The wall clock of the command center: today's date and the current time, ticking every second.
// It is not the world's clock: "מידע אחרון" next to it is the time of the latest report (state.clock),
// which is what the picture on screen is up to date with.
export default function LiveClock({ compact = false }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    // tick on the second boundary, so the seconds change together with the system clock
    let t = setTimeout(function tick() { setNow(new Date()); t = setTimeout(tick, 1000 - (Date.now() % 1000)) }, 1000 - (Date.now() % 1000))
    return () => clearTimeout(t)
  }, [])
  const time = now.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const weekday = now.toLocaleDateString('he-IL', { weekday: 'long' })
  const date = now.toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })
  const iso = now.toISOString()
  if (compact) {
    return (
      <span className="liveclock liveclock--compact" title={`${weekday}, ${date}`}>
        <time dateTime={iso} className="num" dir="ltr">{time}</time>
        <span className="liveclock__date">{now.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
      </span>
    )
  }
  return (
    <span className="liveclock" title="השעה והתאריך עכשיו">
      <span className="liveclock__icon" aria-hidden="true"><Icon name="clock" size={16} /></span>
      <span className="liveclock__text">
        <time dateTime={iso} className="liveclock__time num" dir="ltr" aria-live="off">{time}</time>
        <span className="liveclock__date">{weekday}, {date}</span>
      </span>
    </span>
  )
}
