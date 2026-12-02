// The ML forecast on the map (forecast.js): which services, in what order, and the words of a label.
import { describe, expect, it } from 'vitest'
import { chainEdges, forecastItems, labelHtml, pillHtml, shortName, whyText } from './forecast'

const services = [
  { id: 'scada', name: 'מערכת הבקרה של חברת החשמל — מחוז דרום', status: 'down', location: { lat: 31.26, lng: 34.80 } },
  { id: 'sub', name: 'תחנת המשנה המזרחית (תה״ר באר שבע)', status: 'down', location: { lat: 31.255, lng: 34.81 } },
  { id: 'pump', name: 'תחנת שאיבה — רמות', status: 'at_risk', location: { lat: 31.27, lng: 34.81 } },
  { id: 'water', name: 'אספקת מים — רמות', status: 'at_risk', location: { lat: 31.272, lng: 34.812 } },
  { id: 'cell', name: 'רשת סלולרית', status: 'at_risk' },                                   // no place on the map
]
const forecast = [
  { service_id: 'water', service_name: 'אספקת מים — רמות', within_minutes: 26, already_likely: false, confidence: 0.49, chain: ['scada', 'sub', 'pump', 'water'] },
  { service_id: 'cell', service_name: 'רשת סלולרית', within_minutes: 5, already_likely: false, confidence: 0.61, chain: ['scada', 'cell'] },
  { service_id: 'pump', service_name: 'תחנת שאיבה — רמות', within_minutes: 0, already_likely: true, confidence: 0.61, chain: ['scada', 'sub', 'pump'] },
  { service_id: 'sub', service_name: 'תחנת המשנה המזרחית', within_minutes: 0, already_likely: true, confidence: 0.9, chain: ['scada', 'sub'] },
]
const names = Object.fromEntries(services.map((s) => [s.id, s.name]))
const byId = Object.fromEntries(services.map((s) => [s.id, s]))

describe('the forecast on the map', () => {
  it('shows what is on the map and not reported down, soonest first', () => {
    expect(forecastItems({ services, forecast }).map((f) => f.service_id)).toEqual(['pump', 'water'])
  })
  it('says why from the chain, in short names, without repeating the service itself', () => {
    expect(shortName(names.sub)).toBe('תחנת המשנה המזרחית')
    expect(whyText(forecast[2], names)).toBe('כי: מערכת הבקרה של חברת החשמל ← תחנת המשנה המזרחית')
    expect(whyText(forecast[0], names)).toBe('כי: מערכת הבקרה של חברת החשמל ← תחנת המשנה המזרחית ← תחנת שאיבה')
    expect(whyText({ chain: ['a', 'b', 'c', 'd', 'e'] }, {})).toBe('כי: a ← … ← d')
  })
  it('puts the state\'s numbers in the label, and nothing else', () => {
    const html = labelHtml(forecast[0], names)
    expect(html).toContain('תחזית ML')
    expect(html).toContain('בעוד ~26 דק׳')
    expect(html).toContain('ודאות 49%')
    expect(labelHtml(forecast[2], names)).toContain('כנראה כבר נפגע')
  })
  it('the pill on the map is one short line: name, when, how sure', () => {
    const pill = pillHtml(forecast[0], names)
    expect(pill).toContain('אספקת מים — רמות')
    expect(pill).toContain('בעוד ~26 דק׳')
    expect(pill).toContain('49%')
    expect(pill).not.toContain('כי:')                       // the why is the hover
    expect(pillHtml(forecast[2], names)).toContain('>כבר נפגע<')
    expect(pill).toContain('ודאות 49%')
  })
  it('draws the chain once per step, only where both ends are on the map', () => {
    expect(chainEdges([forecast[0], forecast[2], forecast[1]], byId).map((e) => e.key)).toEqual(['scada>sub', 'sub>pump', 'pump>water'])
  })
})
