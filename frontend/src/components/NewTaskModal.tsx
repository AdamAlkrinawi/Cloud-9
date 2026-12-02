import { useState, type ReactNode } from 'react'
import type { State } from '../types'
import { api } from '../services/api'
import { label, PRIORITY_LABEL, RESOURCE_STATUS, RESOURCE_TYPE_LABEL } from '../utils'
import { Button, inputCls, Modal } from './ui'

function L({ t, children }: { t: string; children: ReactNode }) {
  return <label className="block text-[11px] text-ops-muted">{t}<div className="mt-0.5">{children}</div></label>
}

/** A task without a suggestion: POST /tasks with a title. */
export function NewTaskModal({ state, onClose, onError }: { state: State; onClose: () => void; onError: (m: string) => void }) {
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState('high')
  const [events, setEvents] = useState<string[]>([])
  const [resource, setResource] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async () => {
    setSaving(true)
    try {
      await api.createTask({ title, priority, event_ids: events, resource_id: resource || null })
      onClose()
    } catch (e) { onError((e as Error).message) } finally { setSaving(false) }
  }
  return (
    <Modal title="משימה ידנית חדשה" onClose={onClose}>
      <div className="space-y-2">
        <L t="כותרת"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="למשל: סגירת רחוב לתנועה" /></L>
        <div className="grid grid-cols-2 gap-2">
          <L t="עדיפות"><select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)}>
            {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></L>
          <L t="משאב (אופציונלי)"><select className={inputCls} value={resource} onChange={(e) => setResource(e.target.value)}>
            <option value="">ללא</option>
            {state.resources.map((r) => <option key={r.id} value={r.id} disabled={!['available', 'standby'].includes(r.status)}>
              {r.name} · {label(RESOURCE_TYPE_LABEL, r.type)} · {label(RESOURCE_STATUS, r.status)}</option>)}
          </select></L>
        </div>
        <L t="אירועים קשורים">
          <div className="flex flex-wrap gap-1">{state.events.map((e) => (
            <button key={e.id} type="button" title={e.title}
              onClick={() => setEvents(events.includes(e.id) ? events.filter((x) => x !== e.id) : [...events, e.id])}
              className={`rounded border px-1.5 py-0.5 text-[10px] ${events.includes(e.id) ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-ops-border text-slate-400'}`}>
              {e.id} · {e.title.slice(0, 24)}</button>))}
          </div>
        </L>
      </div>
      <div className="mt-3 flex justify-start gap-2">
        <Button variant="primary" onClick={submit} disabled={saving || title.trim().length < 2}>יצירת משימה</Button>
        <Button onClick={onClose}>ביטול</Button>
      </div>
    </Modal>
  )
}
