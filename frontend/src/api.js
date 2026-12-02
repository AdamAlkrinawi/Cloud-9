// The one team server (backend/). Contract: docs/integration.md
// Override: VITE_API_URL=http://192.168.1.20:8000 npm run dev   (or ?api=http://... in the URL)
const fromQuery = new URLSearchParams(location.search).get('api')
export const API = (fromQuery || import.meta.env.VITE_API_URL || import.meta.env.VITE_API || `http://${location.hostname || 'localhost'}:8000`).replace(/\/$/, '')

// ?state=<file> shows a saved state, frozen (App.jsx): no action may reach a live server from it
const VIEW_ONLY = new URLSearchParams(location.search).has('state')

async function call(method, path, body) {
  if (VIEW_ONLY && method !== 'GET') throw new Error('תצוגה מקובץ מצב: פעולות כבויות')
  const res = await fetch(API + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* empty */ }
  if (!res.ok) {
    const d = data?.detail
    const msg = Array.isArray(d) ? d.map((x) => `${x.field}: ${x.error}`).join('; ') : d || `שגיאה ${res.status}`
    throw new Error(msg)
  }
  return data
}

export const get = (p) => call('GET', p)
export const post = (p, b) => call('POST', p, b)
export const patch = (p, b) => call('PATCH', p, b)

// WS /live: every message is {type:"state", reason, state} with the FULL state
export function connectLive(onMessage, onStatus) {
  let ws, closed = false, retry = 0
  const open = () => {
    ws = new WebSocket(API.replace(/^http/, 'ws') + '/live')
    ws.onopen = () => { retry = 0; onStatus('live') }
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.type === 'state') onMessage(msg)
    }
    ws.onclose = () => {
      onStatus('offline')
      if (!closed) setTimeout(open, Math.min(500 * 2 ** retry++, 5000))
    }
  }
  open()
  const ping = setInterval(() => ws?.readyState === 1 && ws.send('ping'), 15000)
  return () => { closed = true; clearInterval(ping); ws?.close() }
}
