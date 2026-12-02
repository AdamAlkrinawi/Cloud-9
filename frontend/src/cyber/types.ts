// Live Cyber Threat Monitor - frontend-only SIMULATION. Nothing here touches a real network.

export type AttackType = 'brute_force' | 'ddos' | 'ransomware' | 'exfiltration'

/** Normal → Suspicious Activity → Threat Detected → Active Attack → Containment → Recovery */
export type Phase = 'idle' | 'normal' | 'suspicious' | 'detected' | 'active' | 'containment' | 'recovery'

/** One second of simulated telemetry. */
export interface Telemetry {
  t: number                 // tick (seconds since start)
  time: string              // ISO wall-clock time of the sample
  inboundMbps: number
  outboundMbps: number      // outgoing data
  cpu: number               // %
  failedLoginsPerMin: number
  accountLockouts: number   // accounts locked in the last minute
  fileModsPerSec: number
  renamedEncrypted: number  // files renamed to an encrypted extension in the last minute
  uniqueSources: number     // distinct source addresses in the last minute
  newExternalDest: number   // never-seen external destinations in the last minute
}

export type MetricKey = Exclude<keyof Telemetry, 't' | 'time'>

export interface RuleHit {
  id: string
  label: string
  metric: MetricKey
  value: number
  baseline: number
  threshold: number
  unit: string
  points: number
  signature: AttackType | null
}

export interface Detection {
  raw: number               // sum of rule points this second (0-100)
  score: number             // smoothed threat score (0-100)
  hits: RuleHit[]
  inferred: AttackType | null
}

export interface LogEntry {
  id: number
  time: string
  level: 'info' | 'warn' | 'alert' | 'success'
  source: string
  message: string
}

export interface TimelineEntry {
  phase: Phase
  time: string
  note: string
}

export type Verification = 'unverified' | 'confirmed' | 'false_positive'

export interface CyberAlert {
  id: string
  attackType: AttackType       // what the detection engine inferred from the evidence
  detectedAt: string
  severity: 'high' | 'critical'
  score: number
  evidence: RuleHit[]
  target: string
  serviceIds: string[]
  verification: Verification
  response: string[]
  submittedEventId: string | null
}

export interface SimState {
  running: boolean
  attack: AttackType
  tick: number
  intensity: number            // hidden attack strength 0..1 - the detector never reads this
  containing: boolean
  phase: Phase
  score: number
  lastDetection: Detection | null
  telemetry: Telemetry[]       // last 60 seconds
  scoreHistory: number[]       // threat score, last 60 seconds
  failedLoginsTotal: number
  logs: LogEntry[]             // newest first
  timeline: TimelineEntry[]
  alert: CyberAlert | null
  detectStreak: number
  calmStreak: number
  firedRules: string[]
  seq: number
}
