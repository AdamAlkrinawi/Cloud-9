// The cyber domain of the state, for the map's "סייבר" tab: only what is about an attack on systems or on information.
// Reports: the cyber category (SOC, GSOC), disinformation, and text the checks flagged as instructions aimed at the AI.
// Services: the systems those reports say were hit (affected_services), and what the ML forecast expects them to take
// down (forecast[].chain from a hit system). Units: only those working on tasks of these reports. Nothing is computed
// anew: it is the same state, filtered, so the map draws it with the same code.
export const isCyberEvent = (e) => e.category === 'cyber' || e.category === 'disinformation'
  || (e.confidence?.flags || []).includes('suspected_prompt_injection')

export function cyberView(state) {
  const events = (state.events || []).filter(isCyberEvent)
  const ids = new Set(events.map((e) => e.id))
  const mine = (x) => (x.event_ids || []).some((id) => ids.has(id))
  const hit = new Set(events.flatMap((e) => e.affected_services || []))
  const forecast = (state.forecast || []).filter((f) => (f.chain || []).some((id) => hit.has(id)))
  const related = new Set([...hit, ...forecast.flatMap((f) => f.chain || []), ...forecast.map((f) => f.service_id)])
  const tasks = (state.tasks || []).filter(mine)
  const working = new Set(tasks.map((t) => t.resource_id).filter(Boolean))
  return {
    ...state,
    events,
    incidents: (state.incidents || []).filter(mine),
    forecast,
    services: (state.services || []).filter((s) => related.has(s.id)),
    tasks,
    resources: (state.resources || []).filter((r) => working.has(r.id)),
    suggested_tasks: (state.suggested_tasks || []).filter(mine),
  }
}
