// Simulation engine: generates telemetry every tick and drives the attack lifecycle from the
// detector's output. Pure functions (state in, state out) so it is easy to test.
import { evaluate, DETECT_AT, RULES, SUSPICIOUS_AT } from './detection'
import { BASELINE, PROFILES } from './profiles'
import type { AttackType, LogEntry, Phase, SimState, Telemetry, TimelineEntry } from './types'

export type Rng = () => number

/** Deterministic RNG for tests and reproducible demos. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const NORMAL_SECONDS = 8      // pure normal activity before the attack begins
const RAMP_PER_SECOND = 0.05         // the attack grows gradually (~20 s to full strength)
const CONTAIN_PER_SECOND = 0.15
const ACTIVE_AFTER = 5               // seconds above the detection threshold => active attack
const RECOVERED_AFTER = 3            // calm seconds after containment => recovery
const HISTORY = 60

export const PHASE_LABEL: Record<Phase, string> = {
  idle: 'ממתין',
  normal: 'פעילות תקינה',
  suspicious: 'פעילות חשודה',
  detected: 'איום זוהה',
  active: 'מתקפה פעילה',
  containment: 'הכלה',
  recovery: 'התאוששות',
}
export const LIFECYCLE: Phase[] = ['normal', 'suspicious', 'detected', 'active', 'containment', 'recovery']

export function initialSim(attack: AttackType = 'brute_force'): SimState {
  return {
    running: false, attack, tick: 0, intensity: 0, containing: false, phase: 'idle', score: 0,
    lastDetection: null, telemetry: [], scoreHistory: [], failedLoginsTotal: 0, logs: [], timeline: [], alert: null,
    detectStreak: 0, calmStreak: 0, firedRules: [], seq: 0,
  }
}

const jitter = (rng: Rng, pct: number) => 1 + (rng() * 2 - 1) * pct

export function generateTelemetry(t: number, attack: AttackType, intensity: number, rng: Rng, time: string): Telemetry {
  const delta = PROFILES[attack].delta
  const value = (k: keyof typeof BASELINE, noise = 0.08) =>
    Math.max(0, BASELINE[k] * jitter(rng, noise) + (delta[k] ?? 0) * intensity * jitter(rng, noise / 2))
  return {
    t, time,
    inboundMbps: Math.round(value('inboundMbps')),
    outboundMbps: Math.round(value('outboundMbps') * 10) / 10,
    cpu: Math.min(100, Math.round(value('cpu', 0.12))),
    failedLoginsPerMin: Math.round(value('failedLoginsPerMin', 0.5)),
    accountLockouts: Math.round(value('accountLockouts')),
    fileModsPerSec: Math.round(value('fileModsPerSec', 0.3)),
    renamedEncrypted: Math.round(value('renamedEncrypted')),
    uniqueSources: Math.round(value('uniqueSources', 0.15)),
    newExternalDest: Math.round(value('newExternalDest')),
  }
}

// Documentation-only address ranges (RFC 5737 / RFC 2606) - never real hosts.
const ip = (rng: Rng, prefix: string) => `${prefix}.${1 + Math.floor(rng() * 253)}`
const pick = <T,>(rng: Rng, items: T[]) => items[Math.floor(rng() * items.length)]
/** Keeps paths, IPs and domains left-to-right inside Hebrew log lines (Unicode LTR isolate). */
const ltr = (text: string) => `⁦${text}⁩`

function activityLogs(s: SimState, tel: Telemetry, rng: Rng): Omit<LogEntry, 'id'>[] {
  const out: Omit<LogEntry, 'id'>[] = []
  const at = tel.time
  if (rng() < 0.35) {
    out.push(pick(rng, [
      { time: at, level: 'info', source: 'AD', message: `התחברות מוצלחת: ${ltr(`user${100 + Math.floor(rng() * 400)}`)} מ-${ltr(`10.20.${Math.floor(rng() * 50)}.${Math.floor(rng() * 250)}`)}` },
      { time: at, level: 'info', source: 'Backup', message: 'גיבוי מתוזמן של שרת הקבצים הושלם' },
      { time: at, level: 'info', source: 'EDR', message: 'עדכון חתימות אנטי-וירוס הותקן בהצלחה' },
      { time: at, level: 'info', source: 'Firewall', message: `חיבור יוצא מאושר: ${ltr(`${pick(rng, ['gov.il', 'update.microsoft.com', 'bank.example'])}:443`)}` },
    ] as Omit<LogEntry, 'id'>[]))
  }
  const k = s.intensity
  if (k < 0.05) return out
  const n = Math.max(1, Math.round(k * 3))
  for (let i = 0; i < n; i++) {
    if (rng() > 0.25 + k * 0.6) continue
    switch (s.attack) {
      case 'brute_force':
        out.push(rng() < 0.75
          ? { time: at, level: 'warn', source: 'VPN', message: `כשל התחברות: ${ltr(pick(rng, ['admin', 'administrator', 'it.support', 'mayor.office']))} מ-${ltr(ip(rng, '203.0.113'))}` }
          : { time: at, level: 'warn', source: 'AD', message: `חשבון ננעל אחרי ניסיונות כושלים: ${ltr(`svc_${pick(rng, ['traffic', 'cctv', 'gis', 'hr'])}`)}` })
        break
      case 'ddos':
        out.push(rng() < 0.6
          ? { time: at, level: 'warn', source: 'WAF', message: `עומס בקשות HTTP לאתר העירייה: ${Math.round(800 + k * 24000)} בקשות/שנייה` }
          : { time: at, level: 'warn', source: 'Firewall', message: `גל חיבורים ממקורות חדשים ב-${ltr(`${ip(rng, '198.51.100')}/24`)}` })
        break
      case 'ransomware':
        out.push(rng() < 0.65
          ? { time: at, level: 'warn', source: 'File Server', message: `שינוי שם קובץ: ${ltr(`\\\\fs01\\${pick(rng, ['finance', 'hr', 'engineering', 'tenders'])}\\doc_${Math.floor(rng() * 9000)}.xlsx → .locked`)}` }
          : { time: at, level: 'warn', source: 'EDR', message: `תהליך חשוד ${ltr('svc_update.exe')} כותב לכונן משותף בקצב חריג` })
        break
      case 'exfiltration':
        out.push(rng() < 0.6
          ? { time: at, level: 'warn', source: 'Proxy', message: `העברה יוצאת: ${Math.round(20 + k * 140)}MB ל-${ltr(`${ip(rng, '192.0.2')}:443`)} (יעד שלא נראה בעבר)` }
          : { time: at, level: 'warn', source: 'DNS', message: `שאילתות DNS חריגות ל-${ltr(pick(rng, ['cdn-sync.example.net', 'backup-store.example.org']))}` })
        break
    }
  }
  return out
}

function withLogs(s: SimState, entries: Omit<LogEntry, 'id'>[]): SimState {
  if (!entries.length) return s
  let seq = s.seq
  const logs = entries.map((e) => ({ ...e, id: ++seq })).reverse()
  return { ...s, seq, logs: [...logs, ...s.logs].slice(0, 200) }
}

function moveTo(s: SimState, phase: Phase, time: string, note: string): SimState {
  const entry: TimelineEntry = { phase, time, note }
  return { ...s, phase, timeline: [...s.timeline, entry] }
}

export function start(s: SimState, attack: AttackType, now: string): SimState {
  if (s.running) return s
  if (s.phase === 'idle') {
    const fresh = { ...initialSim(attack), running: true }
    const withPhase = moveTo(fresh, 'normal', now, 'הניטור החל — פעילות רשת תקינה (סימולציה)')
    return withLogs(withPhase, [{ time: now, level: 'info', source: 'Monitor', message: `[סימולציה] ניטור התחיל. תרחיש: ${PROFILES[attack].short}` }])
  }
  return withLogs({ ...s, running: true }, [{ time: now, level: 'info', source: 'Monitor', message: 'הסימולציה חודשה' }])
}

export function pause(s: SimState, now: string): SimState {
  if (!s.running) return s
  return withLogs({ ...s, running: false }, [{ time: now, level: 'info', source: 'Monitor', message: 'הסימולציה הושהתה' }])
}

export const canContain = (s: SimState) => ['suspicious', 'detected', 'active'].includes(s.phase)

export function contain(s: SimState, now: string): SimState {
  if (!canContain(s)) return s
  const p = PROFILES[s.attack]
  const moved = moveTo({ ...s, containing: true, calmStreak: 0 }, 'containment', now, `הכלה מדומה: ${p.containment.join('; ')}`)
  return withLogs(moved, p.containment.map((m) => ({ time: now, level: 'success' as const, source: 'SOC', message: `[סימולציה] ${m}` })))
}

/** Advance one second. */
export function tick(s: SimState, rng: Rng, now: string): SimState {
  if (!s.running) return s
  const t = s.tick + 1
  let intensity = s.intensity
  if (s.containing) intensity = Math.max(0, intensity - CONTAIN_PER_SECOND)
  else if (t > NORMAL_SECONDS) intensity = Math.min(1, intensity + RAMP_PER_SECOND)

  const tel = generateTelemetry(t, s.attack, intensity, rng, now)
  const telemetry = [...s.telemetry, tel].slice(-HISTORY)
  const det = evaluate(telemetry, s.score)
  let next: SimState = {
    ...s, tick: t, intensity, telemetry, score: det.score, lastDetection: det,
    scoreHistory: [...s.scoreHistory, det.score].slice(-HISTORY),
    failedLoginsTotal: s.failedLoginsTotal + tel.failedLoginsPerMin / 60,
  }

  // Rules that fire for the first time are logged as detection events.
  const newHits = det.hits.filter((h) => !next.firedRules.includes(h.id))
  if (newHits.length) {
    next = { ...next, firedRules: [...next.firedRules, ...newHits.map((h) => h.id)] }
    next = withLogs(next, newHits.map((h) => ({
      time: now, level: 'alert' as const, source: 'Detection',
      message: `חוק זיהוי הופעל: ${h.label} ${h.value} ${h.unit} (בסיס ${h.baseline}, סף ${h.threshold}) · +${h.points}`,
    })))
  }
  next = withLogs(next, activityLogs(next, tel, rng))

  // Lifecycle, driven by the detector's score.
  if (next.containing) {
    const calm = det.score < 15 ? next.calmStreak + 1 : 0
    next = { ...next, calmStreak: calm }
    if (next.phase === 'containment' && calm >= RECOVERED_AFTER) {
      next = moveTo(next, 'recovery', now, 'המדדים חזרו לטווח התקין — התאוששות')
      next = withLogs(next, [{ time: now, level: 'success', source: 'Monitor', message: '[סימולציה] הפעילות חזרה לקו הבסיס' }])
    }
    return next
  }
  if (next.phase === 'normal' && det.score >= SUSPICIOUS_AT) {
    next = moveTo(next, 'suspicious', now, `פעילות חשודה: ${det.hits.map((h) => h.label).join(', ')}`)
  }
  if ((next.phase === 'normal' || next.phase === 'suspicious') && det.score >= DETECT_AT) {
    const type = det.inferred ?? next.attack
    const p = PROFILES[type]
    next = moveTo(next, 'detected', now, `איום זוהה: ${p.short} (ציון ${det.score})`)
    next = {
      ...next, detectStreak: 1,
      alert: {
        id: `CY-${t}`, attackType: type, detectedAt: now, severity: 'high', score: det.score,
        evidence: det.hits, target: p.target, serviceIds: p.serviceIds, verification: 'unverified',
        response: p.response, submittedEventId: null,
      },
    }
    next = withLogs(next, [{ time: now, level: 'alert', source: 'Detection', message: `🚨 [סימולציה] התראה: ${p.short} נגד ${p.target}` }])
  } else if (next.phase === 'detected') {
    const streak = det.score >= DETECT_AT ? next.detectStreak + 1 : 0
    next = { ...next, detectStreak: streak }
    const alert = next.alert
    if (streak >= ACTIVE_AFTER && alert) {
      next = moveTo(next, 'active', now, `המתקפה נמשכת ${ACTIVE_AFTER} שניות מעל סף הזיהוי — מתקפה פעילה`)
      next = { ...next, alert: { ...alert, severity: 'critical', score: det.score, evidence: det.hits } }
    }
  } else if (next.phase === 'active' && next.alert) {
    next = { ...next, alert: { ...next.alert, score: Math.max(next.alert.score, det.score) } }
  }
  return next
}

export const RULE_COUNT = RULES.length
