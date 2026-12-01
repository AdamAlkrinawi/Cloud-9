// Small dependency-free SVG charts. Time always runs left → right, so the SVG is rendered LTR.

export interface Series { label: string; color: string; values: number[] }

const W = 600

function path(values: number[], max: number, h: number, slots: number) {
  const step = W / Math.max(1, slots - 1)
  const offset = slots - values.length
  return values.map((v, i) => `${i ? 'L' : 'M'}${((offset + i) * step).toFixed(1)},${(h - (v / max) * (h - 6) - 3).toFixed(1)}`).join(' ')
}

export function LineChart({ series, height = 150, slots = 60, max: fixedMax, threshold, unit = '' }: {
  series: Series[]; height?: number; slots?: number; max?: number; threshold?: { value: number; label: string }; unit?: string
}) {
  const max = fixedMax ?? Math.max(1, ...series.flatMap((s) => s.values)) * 1.15
  const grid = [0.25, 0.5, 0.75]
  return (
    <div dir="ltr" className="relative w-full">
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="h-full w-full" style={{ height }}>
        {grid.map((g) => <line key={g} x1={0} x2={W} y1={height * g} y2={height * g} stroke="#1e2a44" strokeWidth={1} />)}
        {threshold && (
          <line x1={0} x2={W} y1={height - (threshold.value / max) * (height - 6) - 3} y2={height - (threshold.value / max) * (height - 6) - 3}
            stroke="#ef4444" strokeDasharray="6 5" strokeWidth={1.2} opacity={0.8} />
        )}
        {series.map((s) => s.values.length > 1 && (
          <g key={s.label}>
            <path d={`${path(s.values, max, height, slots)} L${W},${height} L${(W / (slots - 1)) * (slots - s.values.length)},${height} Z`} fill={s.color} opacity={0.12} />
            <path d={path(s.values, max, height, slots)} fill="none" stroke={s.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <div className="pointer-events-none absolute left-1 top-0 font-mono text-[9px] text-ops-muted">{Math.round(max)}{unit}</div>
      {threshold && <div className="pointer-events-none absolute right-1 font-mono text-[9px] text-red-300"
        style={{ top: Math.max(0, height - (threshold.value / max) * (height - 6) - 16) }}>{threshold.label}</div>}
      <div className="pointer-events-none absolute bottom-0 left-1 font-mono text-[9px] text-ops-muted">-{slots}s</div>
      <div className="pointer-events-none absolute bottom-0 right-1 font-mono text-[9px] text-ops-muted">now</div>
    </div>
  )
}

export function Sparkline({ values, color, height = 28, max }: { values: number[]; color: string; height?: number; max?: number }) {
  const m = max ?? Math.max(1, ...values) * 1.15
  return (
    <div dir="ltr">
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
        {values.length > 1 && <path d={path(values, m, height, 60)} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  )
}
