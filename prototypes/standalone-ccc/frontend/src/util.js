export const LEVEL = {
  critical: { he: 'קריטי', color: 'var(--crit)' },
  high: { he: 'גבוה', color: 'var(--high)' },
  medium: { he: 'בינוני', color: 'var(--med)' },
  low: { he: 'נמוך', color: 'var(--low)' },
}

export const STATUS = {
  ok: { he: 'תקין', color: 'var(--ok)' },
  stressed: { he: 'בעומס', color: 'var(--med)' },
  degraded: { he: 'מתפקד חלקית', color: 'var(--high)' },
  down: { he: 'מושבת', color: 'var(--crit)' },
  compromised: { he: 'נפרץ', color: 'var(--crit)' },
}

export const SEV_COLOR = ['var(--low)', 'var(--low)', 'var(--low)', 'var(--med)', 'var(--high)', 'var(--crit)']

export const sevLevel = (s) => (s >= 5 ? 'critical' : s >= 4 ? 'high' : s >= 3 ? 'medium' : 'low')

export const PRIORITY = { critical: 'קריטי', high: 'גבוה', normal: 'רגיל' }

export const GUARD_STATUS = {
  accepted: { he: 'התקבל', color: 'var(--ok)' },
  quarantined: { he: 'בהסגר', color: 'var(--med)' },
  blocked: { he: 'נחסם', color: 'var(--crit)' },
  throttled: { he: 'מוגבל', color: 'var(--high)' },
}

export function fmtEta(min) {
  if (min == null) return '—'
  if (min <= 1) return 'בכל רגע'
  const m = Math.floor(min)
  const s = Math.round((min - m) * 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function fmtMin(min) {
  if (min == null) return '—'
  return `${Math.round(min)} דק'`
}

export const pct = (x) => `${Math.round(x * 100)}%`

export const KIND_ICON = {
  event: '●', merge: '⧉', decision: '⚑', milestone: '★', guard: '⛨', prevented: '✓', redteam: '☠', task: '☑', telemetry: '∿',
}
