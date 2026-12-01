// Shapes of the backend state object. Source of truth: docs/integration.md and docs/examples/.

export interface GeoLocation { lat: number; lng: number; area?: string }

export interface Risk {
  score: number
  components: { criticality: number; life_safety: number; population: number; trend: number; certainty: number }
  explanation: string
}

export interface Confidence {
  value: number
  base: number
  corroborated_by: string[]
  flags: ('unverified' | 'needs_verification' | 'suspected_disinformation')[]
}

export interface CEvent {
  id: string
  timestamp: string
  source: string
  source_reliability: number
  category: string
  title: string
  description?: string
  location?: GeoLocation
  affected_services?: string[]
  affected_population?: number
  severity_reported?: number
  verified: boolean
  status: string
  related_event_ids: string[]
  incident_id: string | null
  duplicate_of: string[]
  confidence: Confidence
  risk: Risk
}

export interface LinkReason { type: string; strength: number; text: string }
export interface IncidentLink { a: string; b: string; score: number; kind: string; reasons: LinkReason[] }

export interface Incident {
  id: string
  event_ids: string[]
  lead_event_id: string
  label: string
  score: number
  standalone: boolean
  explanation: string
  links: IncidentLink[]
}

export interface Service {
  id: string
  name: string
  criticality: number
  population_served: number
  location?: GeoLocation
  status: 'ok' | 'at_risk' | 'degraded' | 'down'
  protected: boolean
  degradation_now: number
  degradation_expected: number
  event_ids: string[]
  depends_on: string[]
}

export interface Forecast {
  service_id: string
  service_name: string
  within_minutes: number
  already_likely: boolean
  expected_degradation: number
  criticality: number
  population: number
  confidence: number
  chain: string[]
  event_ids: string[]
  text: string
}

export interface Action { type: 'backup' | 'restore'; service_id: string; minutes?: number }

export interface SuggestedTask {
  id: string
  title: string
  priority: Priority
  event_ids: string[]
  reason: string
  suggested_resource_id: string | null
  suggested_resource_name?: string | null
  resource_type: string
  action: Action | null
  impact: { services_protected: string[]; residents_protected: number; harm_avoided_pct: number } | null
}

export type Priority = 'critical' | 'high' | 'normal'
export type TaskStatus = 'open' | 'assigned' | 'in_progress' | 'done' | 'cancelled'

export interface Task {
  id: string
  title: string
  priority: Priority
  status: TaskStatus
  event_ids: string[]
  resource_id: string | null
  deadline: string | null
  suggestion_id: string | null
  action: Action | null
  created_at: string
}

export interface Resource {
  id: string
  type: string
  name: string
  status: string
  location?: GeoLocation
}

export interface TimelineItem {
  seq: number
  time: string
  type: string
  text: string
  service_id?: string
  event_ids?: string[]
}

export interface State {
  generated_at: string | null
  scenario_id: string
  priority: string[]
  events: CEvent[]
  incidents: Incident[]
  services: Service[]
  forecast: Forecast[]
  suggested_tasks: SuggestedTask[]
  tasks: Task[]
  resources: Resource[]
  timeline: TimelineItem[]
  summary: {
    events: number
    incidents: number
    unassigned_critical_tasks: number
    pending_suggestions: number
    unverified_event_ids: string[]
  }
}

export interface BriefingItem { text: string; event_ids: string[] }

export interface Briefing {
  generated_at: string
  source: 'ai' | 'fallback'
  error?: string
  top_critical: BriefingItem[]
  expected_impacts: { text: string; service_id: string; within_minutes: number }[]
  unassigned_critical_tasks: number
  unverified: (BriefingItem & { suspected_deepfake: boolean })[]
  decision_options: {
    decision: string
    event_ids: string[]
    suggestion_id: string
    options: { option: string; upside: string; cost: string }[]
  }[]
}

export interface WhatIfResult {
  harm_before: number
  harm_after: number
  harm_avoided_pct: number
  services_protected: string[]
  forecast_after: Forecast[]
}

export interface ScenarioStatus { scenario_id: string; running: boolean; sent: number; total: number }
