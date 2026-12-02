// One marker per incident and place, for the 2D map and the 3D world alike: reports the ML joined into one incident
// (state.events[].incident_id) that lie within MERGE_M of each other are one spot. Its lead is the most dangerous
// report; the spot stands for all of them (×N). Nothing is computed anew: it is the ML's grouping, drawn once per place.
export const MERGE_M = 150

const metres = (a, b) => {
  const k = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180)
  return Math.hypot((a.lng - b.lng) * 111320 * k, (a.lat - b.lat) * 110540)
}

// events: the reports to draw (with a location). Returns { spots: [{ key, lead, at, events, incident }], spotOf: id -> spot }
export function spotsOf(events, mergeM = MERGE_M) {
  const spotOf = new Map()
  const spots = []
  const byIncident = new Map()
  events.filter((x) => x.location)
    .sort((a, b) => (b.risk?.score || 0) - (a.risk?.score || 0))
    .forEach((e) => {
      const key = e.incident_id || e.id
      const mine = byIncident.get(key) || []
      let spot = mine.find((x) => metres(x.at, e.location) <= mergeM)
      if (!spot) {
        spot = { lead: e, at: e.location, events: [], incident: key }
        mine.push(spot); spots.push(spot); byIncident.set(key, mine)
      }
      spot.events.push(e)
      spotOf.set(e.id, spot)
    })
  // a stable key: the incident and the spot's first report in time
  spots.forEach((x) => { x.key = `${x.incident}|${[...x.events].sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))[0].id}` })
  return { spots, spotOf }
}
