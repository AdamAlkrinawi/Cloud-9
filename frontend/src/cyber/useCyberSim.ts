import { useCallback, useEffect, useState } from 'react'
import { contain, initialSim, pause, start, tick } from './engine'
import type { AttackType, SimState, Verification } from './types'

const now = () => new Date().toISOString()

/** Runs the simulation in the browser: one telemetry sample per second. */
export function useCyberSim() {
  const [sim, setSim] = useState<SimState>(() => initialSim())

  useEffect(() => {
    if (!sim.running) return
    const id = window.setInterval(() => setSim((s) => tick(s, Math.random, now())), 1000)
    return () => window.clearInterval(id)
  }, [sim.running])

  return {
    sim,
    selectAttack: useCallback((attack: AttackType) => setSim((s) => (s.phase === 'idle' ? initialSim(attack) : s)), []),
    start: useCallback(() => setSim((s) => start(s, s.attack, now())), []),
    pause: useCallback(() => setSim((s) => pause(s, now())), []),
    contain: useCallback(() => setSim((s) => contain(s, now())), []),
    reset: useCallback(() => setSim((s) => initialSim(s.attack)), []),
    setVerification: useCallback((verification: Verification) =>
      setSim((s) => (s.alert ? { ...s, alert: { ...s.alert, verification } } : s)), []),
    markSubmitted: useCallback((eventId: string) =>
      setSim((s) => (s.alert ? { ...s, alert: { ...s.alert, submittedEventId: eventId } } : s)), []),
  }
}

export type CyberSim = ReturnType<typeof useCyberSim>
