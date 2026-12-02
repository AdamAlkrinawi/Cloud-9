import type { Action, Briefing, ScenarioStatus, State, WhatIfResult } from '../types'

export const API_BASE: string =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || `http://${location.hostname}:8000`
const WS_URL = API_BASE.replace(/^http/, 'ws') + '/live'

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  if (!res.ok) {
    let detail = res.statusText
    try {
      const body = await res.json()
      detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail ?? body)
    } catch { /* ignore */ }
    const err = new Error(detail) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return res.json() as Promise<T>
}

const post = <T,>(path: string, body?: unknown) =>
  req<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
const patch = <T,>(path: string, body: unknown) => req<T>(path, { method: 'PATCH', body: JSON.stringify(body) })

export const api = {
  state: () => req<State>('/state'),
  briefing: () => req<Briefing>('/briefing'),
  scenarioStatus: () => req<ScenarioStatus>('/scenario/status'),
  approveSuggestion: (suggestion_id: string, resource_id: string | null) =>
    post('/tasks', { suggestion_id, resource_id }),
  createTask: (body: { title: string; priority: string; event_ids: string[]; resource_id?: string | null }) =>
    post('/tasks', body),
  updateTask: (id: string, body: Record<string, unknown>) => patch(`/tasks/${id}`, body),
  whatIf: (actions: Action[]) => post<WhatIfResult>('/what-if', { actions }),
  startScenario: (speed: number) => post(`/scenario/start?speed=${speed}`),
  resetScenario: () => post('/scenario/reset'),
  /** Existing ingest endpoint (data/schema/event.schema.json). */
  postEvent: (event: Record<string, unknown>) => post('/events', event),
}

/** Connects to WS /live. Every message carries the full state. Reconnects on drop. */
export function connectLive(onState: (state: State, reason: string) => void,
  onStatus: (connected: boolean) => void): () => void {
  let ws: WebSocket | null = null
  let closed = false
  let retry: number | undefined

  const open = () => {
    ws = new WebSocket(WS_URL)
    ws.onopen = () => onStatus(true)
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data)
        if (msg.type === 'state' && msg.state) onState(msg.state as State, String(msg.reason ?? ''))
      } catch { /* ignore malformed */ }
    }
    ws.onclose = () => {
      onStatus(false)
      if (!closed) retry = window.setTimeout(open, 2000)
    }
    ws.onerror = () => ws?.close()
  }
  open()
  return () => { closed = true; window.clearTimeout(retry); ws?.close() }
}
