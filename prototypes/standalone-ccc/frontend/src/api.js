let token = sessionStorage.getItem('ccc_token') || null

export function setToken(t) {
  token = t
  if (t) sessionStorage.setItem('ccc_token', t)
  else sessionStorage.removeItem('ccc_token')
}
export const getToken = () => token

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* empty */ }
  if (!res.ok) {
    const msg = Array.isArray(data?.detail) ? 'קלט לא תקין' : data?.detail || `שגיאה ${res.status}`
    const err = new Error(msg)
    err.status = res.status
    throw err
  }
  return data
}

export function connectWS(onState, onStatus) {
  let ws, closed = false, retry = 0
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`)
    ws.onopen = () => { retry = 0; onStatus?.('live') }
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.type === 'state') onState(msg.state)
    }
    ws.onclose = (e) => {
      onStatus?.(e.code === 4401 ? 'auth' : 'reconnecting')
      if (!closed && e.code !== 4401) setTimeout(open, Math.min(500 * 2 ** retry++, 5000))
    }
  }
  open()
  const ping = setInterval(() => ws?.readyState === 1 && ws.send('ping'), 15000)
  return () => { closed = true; clearInterval(ping); ws?.close() }
}
