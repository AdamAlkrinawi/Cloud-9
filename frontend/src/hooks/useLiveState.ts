import { useCallback, useEffect, useRef, useState } from 'react'
import { api, connectLive } from '../services/api'
import type { Briefing, ScenarioStatus, State } from '../types'

/** The dashboard renders whatever WS /live pushes; nothing is recomputed client-side. */
export function useLiveState() {
  const [state, setState] = useState<State | null>(null)
  const [reason, setReason] = useState('')
  const [connected, setConnected] = useState(false)
  const [briefing, setBriefing] = useState<Briefing | null>(null)
  const [briefingLoading, setBriefingLoading] = useState(false)
  const [scenario, setScenario] = useState<ScenarioStatus | null>(null)
  const [version, setVersion] = useState(0)
  const timer = useRef<number | undefined>(undefined)

  const refreshSide = useCallback(async () => {
    api.scenarioStatus().then(setScenario).catch(() => { /* ignore */ })
    setBriefingLoading(true)
    try {
      setBriefing(await api.briefing())
    } catch (e) {
      if ((e as { status?: number }).status === 409) setBriefing(null) // no events yet
    } finally {
      setBriefingLoading(false)
    }
  }, [])

  useEffect(() => {
    const close = connectLive((s, r) => {
      setState(s)
      setReason(r)
      setVersion((v) => v + 1)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(refreshSide, 250) // re-read /briefing after each message
    }, setConnected)
    const poll = window.setInterval(() => api.scenarioStatus().then(setScenario).catch(() => { /* ignore */ }), 3000)
    return () => { close(); window.clearInterval(poll) }
  }, [refreshSide])

  return { state, reason, connected, briefing, briefingLoading, scenario, version }
}
