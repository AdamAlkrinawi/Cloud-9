import { Icon } from './icons'

// What the AI wrote, with every report or incident id in it ("M2", "INC-M2") as a button that takes you there: the
// map goes to the incident, its card opens, and a pop-up keeps what the AI said about it. Only ids that exist in the
// state become buttons (the checks already reject an AI sentence with an id the state does not have).
const ID = /(INC-[A-Z]+\d+|\b[A-Z]{1,3}\d{1,3}\b)/

export function resolveRef(state, token) {
  const inc = state.incidents.find((i) => i.id === token)
  if (inc) return { eventId: inc.lead_event_id, incidentId: inc.id }
  const ev = state.events.find((e) => e.id === token)
  return ev?.incident_id ? { eventId: ev.id, incidentId: ev.incident_id } : null
}

// the sentence of `text` that names `token`, to show with the incident (the whole text if it is one sentence)
export function sentenceWith(text, token) {
  const parts = String(text).split(/(?<=[.!?])\s+/)
  return (parts.find((p) => p.includes(token)) || String(text)).trim()
}

export default function AiText({ text, state, onOpen }) {
  if (!text || !onOpen) return text || null
  return String(text).split(ID).map((piece, n) => {
    if (n % 2 === 0) return piece
    const ref = resolveRef(state, piece)
    if (!ref) return piece
    return <RefButton key={n} token={piece} onClick={() => onOpen(ref.eventId, sentenceWith(text, piece))} />
  })
}

export function RefButton({ token, onClick }) {
  return (
    <button type="button" className="airef" onClick={onClick} title="מעבר לאירוע: המפה והכרטיס, עם מה שה-AI אמר עליו">
      <Icon name="target" size={12} />
      <bdi>{token}</bdi>
    </button>
  )
}
