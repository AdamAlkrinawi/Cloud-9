import { describe, expect, it } from 'vitest'
import { DETECT_AT, evaluate } from './detection'
import { contain, initialSim, LIFECYCLE, NORMAL_SECONDS, pause, seededRng, start, tick } from './engine'
import { ATTACK_TYPES, BASELINE } from './profiles'
import type { AttackType, SimState } from './types'

const T0 = Date.parse('2026-12-03T10:00:00Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()

function run(s: SimState, seconds: number, rng = seededRng(7)) {
  for (let i = 0; i < seconds; i++) s = tick(s, rng, at(s.tick + 1))
  return s
}

function begin(type: AttackType) {
  return start(initialSim(type), type, at(0))
}

describe('detection engine', () => {
  it('raises nothing on baseline telemetry', () => {
    const tel = Array.from({ length: 5 }, (_, i) => ({ t: i, time: at(i), ...BASELINE }))
    const d = evaluate(tel, 0)
    expect(d.hits).toEqual([])
    expect(d.score).toBe(0)
    expect(d.inferred).toBeNull()
  })

  it('smooths the score instead of jumping straight to the raw value', () => {
    const tel = [{ t: 1, time: at(1), ...BASELINE, failedLoginsPerMin: 200, accountLockouts: 10 }]
    const d = evaluate(tel, 0)
    expect(d.raw).toBe(75)
    expect(d.score).toBeLessThan(d.raw)
  })
})

describe('simulation lifecycle', () => {
  it('shows only normal activity first - no alert when the simulation starts', () => {
    const s = run(begin('ransomware'), NORMAL_SECONDS)
    expect(s.phase).toBe('normal')
    expect(s.alert).toBeNull()
    expect(s.score).toBeLessThan(25)
  })

  for (const type of ATTACK_TYPES) {
    it(`${type}: escalates gradually, detects the right attack type, then goes active`, () => {
      let s = begin(type)
      const seen: string[] = [s.phase]
      let detectedAt = -1
      for (let i = 0; i < 60; i++) {
        s = run(s, 1)
        if (seen[seen.length - 1] !== s.phase) seen.push(s.phase)
        if (s.phase === 'detected' && detectedAt < 0) detectedAt = s.tick
      }
      expect(seen).toEqual(['normal', 'suspicious', 'detected', 'active'])
      expect(detectedAt).toBeGreaterThan(NORMAL_SECONDS + 3)   // not immediate
      expect(s.alert?.attackType).toBe(type)                      // inferred from evidence only
      expect(s.alert?.severity).toBe('critical')
      expect(s.alert?.evidence.length).toBeGreaterThan(0)
      expect(s.alert?.serviceIds.length).toBeGreaterThan(0)
      expect(s.alert?.response.length).toBeGreaterThan(0)
      expect(s.alert?.verification).toBe('unverified')
      expect(s.score).toBeGreaterThanOrEqual(DETECT_AT)
    })
  }

  it('is robust to noise: correct type, never early, always detected - across 25 random seeds', () => {
    for (const type of ATTACK_TYPES) {
      for (let seed = 1; seed <= 25; seed++) {
        const rng = seededRng(seed * 101)
        let s = begin(type)
        let firstAlertTick = -1
        for (let i = 0; i < 50; i++) {
          s = tick(s, rng, at(i + 1))
          if (s.alert && firstAlertTick < 0) firstAlertTick = s.tick
        }
        expect(firstAlertTick, `${type} seed ${seed}`).toBeGreaterThan(NORMAL_SECONDS + 3)
        expect(s.alert?.attackType, `${type} seed ${seed}`).toBe(type)
        expect(s.phase, `${type} seed ${seed}`).toBe('active')
      }
    }
  })

  it('containment brings the system back to recovery, following the full lifecycle', () => {
    let s = run(begin('ddos'), 45)
    expect(s.phase).toBe('active')
    s = contain(s, at(s.tick))
    expect(s.phase).toBe('containment')
    s = run(s, 30)
    expect(s.phase).toBe('recovery')
    expect(s.score).toBeLessThan(15)
    expect(s.timeline.map((e) => e.phase)).toEqual(LIFECYCLE)
  })

  it('containment is not available before anything suspicious happens', () => {
    const s = run(begin('exfiltration'), 3)
    expect(contain(s, at(4))).toBe(s)
  })

  it('pause freezes the simulation', () => {
    let s = run(begin('brute_force'), 12)
    s = pause(s, at(12))
    const frozen = run(s, 10)
    expect(frozen.tick).toBe(12)
    expect(frozen.telemetry.length).toBe(s.telemetry.length)
  })

  it('keeps 60 seconds of telemetry and every log is labelled with time and source', () => {
    const s = run(begin('ransomware'), 90)
    expect(s.telemetry.length).toBe(60)
    expect(s.logs.every((l) => l.time && l.source && l.message)).toBe(true)
  })
})
