// Local rule-based threat detection. It reads ONLY telemetry - never the simulator's hidden attack type
// or intensity - so detection has to be earned from the evidence, like a real monitoring system.
import { BASELINE } from './profiles'
import type { AttackType, Detection, MetricKey, RuleHit, Telemetry } from './types'

interface Rule {
  id: string
  label: string
  metric: MetricKey
  unit: string
  signature: AttackType | null
  /** [threshold, points] from lowest to highest; the highest crossed tier counts. */
  tiers: [number, number][]
}

export const RULES: Rule[] = [
  { id: 'failed_logins', label: 'ניסיונות התחברות כושלים', metric: 'failedLoginsPerMin', unit: 'לדקה', signature: 'brute_force', tiers: [[10, 15], [40, 35], [100, 50]] },
  { id: 'lockouts', label: 'חשבונות שננעלו', metric: 'accountLockouts', unit: 'חשבונות', signature: 'brute_force', tiers: [[1, 15], [5, 25]] },
  { id: 'inbound', label: 'תעבורה נכנסת', metric: 'inboundMbps', unit: 'Mbps', signature: 'ddos', tiers: [[300, 15], [700, 30], [1100, 40]] },
  { id: 'sources', label: 'כתובות מקור ייחודיות', metric: 'uniqueSources', unit: 'כתובות', signature: 'ddos', tiers: [[300, 10], [1500, 20]] },
  { id: 'file_mods', label: 'שינויי קבצים', metric: 'fileModsPerSec', unit: 'לשנייה', signature: 'ransomware', tiers: [[40, 15], [150, 30], [300, 40]] },
  { id: 'encrypted', label: 'קבצים ששמם שונה לסיומת מוצפנת', metric: 'renamedEncrypted', unit: 'קבצים', signature: 'ransomware', tiers: [[5, 15], [50, 25]] },
  { id: 'outbound', label: 'נתונים יוצאים', metric: 'outboundMbps', unit: 'Mbps', signature: 'exfiltration', tiers: [[25, 15], [60, 35], [110, 50]] },
  { id: 'new_dest', label: 'יעדים חיצוניים חדשים', metric: 'newExternalDest', unit: 'יעדים', signature: 'exfiltration', tiers: [[1, 15], [3, 25]] },
  { id: 'cpu', label: 'עומס מעבד', metric: 'cpu', unit: '%', signature: null, tiers: [[70, 10], [90, 15]] },
]

export const SUSPICIOUS_AT = 25
export const DETECT_AT = 60
const SMOOTHING = 0.35   // how fast the score follows the raw evidence
const WINDOW = 3         // seconds averaged per rule, so one noisy sample cannot trigger an alert

export function evaluate(window: Telemetry[], prevScore: number): Detection {
  const recent = window.slice(-WINDOW)
  const hits: RuleHit[] = []
  for (const rule of RULES) {
    if (!recent.length) break
    const value = recent.reduce((sum, s) => sum + s[rule.metric], 0) / recent.length
    let crossed: [number, number] | null = null
    for (const tier of rule.tiers) if (value >= tier[0]) crossed = tier
    if (crossed) {
      hits.push({
        id: rule.id, label: rule.label, metric: rule.metric, unit: rule.unit, signature: rule.signature,
        value: Math.round(value * 10) / 10, baseline: BASELINE[rule.metric], threshold: crossed[0], points: crossed[1],
      })
    }
  }
  const raw = Math.min(100, hits.reduce((sum, h) => sum + h.points, 0))
  const score = Math.max(0, Math.min(100, Math.round(prevScore + (raw - prevScore) * SMOOTHING)))

  const bySignature = new Map<AttackType, number>()
  for (const h of hits) if (h.signature) bySignature.set(h.signature, (bySignature.get(h.signature) ?? 0) + h.points)
  let inferred: AttackType | null = null
  let best = 0
  for (const [sig, points] of bySignature) if (points > best) { best = points; inferred = sig }

  return { raw, score, hits, inferred }
}
