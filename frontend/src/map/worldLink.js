// The simulated 3D world inside the dashboard's map (simulator.html?embed=1, the "תלת-ממד" tab of MapCanvas) and the
// dashboard talk with window messages: { source: 'cloud9-sim' | 'cloud9-console', type, ... }, same origin only.
// This keeps what the world last said about its missile salvo (the "כיפת ברזל" panel in the side bar) and sends the
// world the panel's button. The world's numbers are the simulation's own: the system itself knows only the reports.
import { useSyncExternalStore } from 'react'

let dome = null                 // { mode, stats, cyber, salvo, run, alert } as the world last sent it
let world = null                // the world's window, as its messages came from it
const listeners = new Set()

if (typeof window !== 'undefined') {
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.data?.source !== 'cloud9-sim') return
    world = e.source
    if (e.data.type === 'dome') { dome = e.data; listeners.forEach((f) => f()) }
  })
}

// a message to the world; false when no world is open
export function toWorld(msg) {
  const w = world || document.querySelector('iframe.map__world')?.contentWindow
  if (!w) return false
  w.postMessage({ source: 'cloud9-console', ...msg }, location.origin)
  return true
}

const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f) }
export const useDome = () => useSyncExternalStore(subscribe, () => dome, () => null)
