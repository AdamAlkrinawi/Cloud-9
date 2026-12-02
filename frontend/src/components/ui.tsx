import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { LEVEL_BADGE, pretty } from '../utils'

export function Panel({ title, icon, actions, children, className = '', bodyClass = '' }: {
  title: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string
}) {
  return (
    <section className={`flex min-h-0 flex-col rounded-lg border border-ops-border bg-ops-panel ${className}`}>
      <header className="flex items-center justify-between gap-2 border-b border-ops-border px-3 py-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          {icon}{title}
        </h2>
        <div className="flex items-center gap-1">{actions}</div>
      </header>
      <div className={`min-h-0 flex-1 ${bodyClass}`}>{children}</div>
    </section>
  )
}

export function LevelBadge({ level, children }: { level: string; children?: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${LEVEL_BADGE[level] ?? 'border-slate-600 text-slate-300'}`}>
      {children ?? level}
    </span>
  )
}

const TONE: Record<string, string> = {
  slate: 'border-slate-600/60 bg-slate-500/10 text-slate-300',
  sky: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  violet: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  red: 'border-red-500/40 bg-red-500/10 text-red-300',
  green: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
}

export function Tag({ tone = 'slate', children, title }: { tone?: keyof typeof TONE | string; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${TONE[tone] ?? TONE.slate}`}>
      {children}
    </span>
  )
}

export function StatusTag({ status }: { status: string }) {
  const tone = status === 'resolved' || status === 'completed' || status === 'approved' || status === 'available' || status === 'verified' ? 'green'
    : status === 'disputed' || status === 'rejected' || status === 'unavailable' ? 'red'
      : status === 'pending' || status === 'new' || status === 'suspected' ? 'amber'
        : status === 'assigned' || status === 'in_progress' || status === 'confirmed' ? 'sky' : 'slate'
  return <Tag tone={tone}>{pretty(status)}</Tag>
}

export function Button({ children, onClick, variant = 'default', disabled, title, className = '', type = 'button' }: {
  children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'danger' | 'success' | 'ghost'
  disabled?: boolean; title?: string; className?: string; type?: 'button' | 'submit'
}) {
  const styles = {
    default: 'border-ops-border bg-ops-panel2 text-slate-200 hover:bg-slate-700/40',
    primary: 'border-sky-500/50 bg-sky-600/80 text-white hover:bg-sky-500',
    danger: 'border-red-500/40 bg-red-600/20 text-red-200 hover:bg-red-600/40',
    success: 'border-emerald-500/40 bg-emerald-600/25 text-emerald-200 hover:bg-emerald-600/45',
    ghost: 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-700/30',
  }[variant]
  return (
    <button type={type} title={title} disabled={disabled} onClick={onClick}
      className={`inline-flex items-center justify-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}>
      {children}
    </button>
  )
}

export function Modal({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[2000] flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className={`my-6 w-full ${wide ? 'max-w-5xl' : 'max-w-xl'} rounded-lg border border-ops-border bg-ops-panel shadow-2xl`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-ops-border px-4 py-3">
          <div className="text-sm font-semibold">{title}</div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-700/40 hover:text-white" aria-label="סגירה"><X size={16} /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-3 py-6 text-center text-xs text-ops-muted">{children}</div>
}

export const inputCls = 'w-full rounded border border-ops-border bg-ops-bg px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500'
