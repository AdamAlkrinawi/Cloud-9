// What a salvo did on the ground, and the reports people send about it.
//
// Ground answers what is at a point of the real map: built-up or open, the neighbourhood, the street,
// the building, the city services nearby. assess() decides, with the battle's seeded dice, what an
// impact did there (collapse, fire, injured). Reporter turns those facts into reports for POST /events:
// every report comes from something that happened in the simulation (where a warhead or a submunition
// came down, what it hit, where interception debris fell), minutes after it happened.
import { rng, toLocal, toLatLng } from './geo.js'

// ---- Hebrew helpers -------------------------------------------------------------------------------

// "שכונה ב" -> "שכונה ב׳", "רמות ד'" -> "רמות ד׳" (as the district labels in the 3D city)
export function normArea(n) {
  let s = String(n || '').trim()
  s = s.replace(/^(שכונה) ([א-ת])['׳]?$/, '$1 $2׳').replace(/ ([א-ת])'$/, ' $1׳')
  if (s === 'אזור התעשייה באר שבע') s = 'אזור התעשייה'
  return s
}

// "ב" + place: "העיר העתיקה" -> "בעיר העתיקה" (the "ה" drops after the prefix)
export const inPlace = (a) => (a.startsWith('ה') ? 'ב' + a.slice(1) : 'ב' + a)

const DIRS = ['צפונית', 'צפון-מזרחית', 'מזרחית', 'דרום-מזרחית', 'דרומית', 'דרום-מערבית', 'מערבית', 'צפון-מערבית']
// direction of a point from the city centre (x east, z south)
export function dirWord(x, z) {
  const brg = (Math.atan2(x, -z) * 180) / Math.PI
  return DIRS[Math.round(((brg + 360) % 360) / 45) % 8]
}

// a street name as it is said: "ברח׳ יהודה הלוי", "בשדרות רגר", "ליד כיכר ..."
function onStreet(name) {
  if (!name) return ''
  if (/^כיכר/.test(name)) return `ליד ${name}`
  if (/^(שדרות|שד׳|דרך|כביש|רחוב|סמטת|סמטה|מעלה|גשר)/.test(name)) return inPlace(name)
  return `ברח׳ ${name}`
}

const TAG_HE = {
  apartments: 'בניין מגורים', residential: 'בניין מגורים', dormitory: 'מעונות סטודנטים', house: 'בית פרטי', detached: 'בית פרטי',
  semidetached_house: 'בית דו-משפחתי', terrace: 'בית טורי', school: 'בית ספר', kindergarten: 'גן ילדים', university: 'מבנה בקמפוס',
  college: 'מבנה במכללה', hospital: 'מבנה במתחם בית החולים', retail: 'מבנה מסחרי', commercial: 'מבנה מסחרי', office: 'בניין משרדים',
  government: 'מבנה ממשלתי', public: 'מבנה ציבורי', civic: 'מבנה ציבורי', synagogue: 'בית כנסת', mosque: 'מסגד', industrial: 'מבנה תעשייה',
  warehouse: 'מחסן', train_station: 'תחנת הרכבת', stadium: 'מתחם האצטדיון', garage: 'חניון', roof: 'סככה', bunker: 'מבנה בטון',
}
export const RESIDENTIAL = new Set(['apartments', 'residential', 'dormitory', 'house', 'detached', 'semidetached_house', 'terrace', 'yes'])

export function floorsOf(h) { return Math.max(1, Math.round(h / 3.2)) }

function buildingHe(b) {
  if (!b) return ''
  const fl = floorsOf(b.h)
  const kind = TAG_HE[b.tag] || (fl >= 2 ? 'בניין' : 'מבנה')
  const floors = fl >= 2 && !['house', 'detached', 'semidetached_house', 'terrace', 'roof', 'garage'].includes(b.tag) ? ` בן ${fl} קומות` : ''
  return `${kind}${floors}${b.name ? ` (${b.name})` : ''}`
}

// ---- the ground -----------------------------------------------------------------------------------

export class Ground {
  constructor(map, scenario, { builtUpRadius = 35, defendedRadius = 150, serviceRadius = 250 } = {}) {
    this.map = map
    this.r = builtUpRadius
    this.rd = defendedRadius
    this.serviceRadius = serviceRadius
    // named neighbourhoods only (the map also has substations and one place without a name)
    this.places = map.places
      .filter((p) => p.name && (p.kind === 'suburb' || p.kind === 'neighbourhood' || p.kind === 'quarter'))
      .map((p) => ({ name: normArea(p.name), x: p.x, z: p.z }))
    this.services = (scenario?.services || []).filter((s) => s.location).map((s) => ({ ...s, ...toLocal(s.location) }))
    this.roads = map.roads.filter((r) => r.name && r.cls >= 1)
    this.popOf = Object.fromEntries((scenario?.services || []).map((s) => [s.id, s.population_served || 0]))
  }

  // something was hit: a building within ~35 m
  builtUp(x, z) { return !!this.map.buildingAt(x, z, this.r) }
  // the area Iron Dome defends: within ~150 m of buildings (a park inside the city is defended too)
  defended(x, z) { return !!this.map.buildingAt(x, z, this.rd) }

  areaAt(x, z) {
    let best = null, bd = Infinity
    for (const p of this.places) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p } }
    return { name: best ? best.name : 'באר שבע', dist: bd }
  }

  streetAt(x, z, maxD = 70) {
    let best = null, bd = maxD
    for (const r of this.roads) {
      const p = r.pts
      for (let i = 1; i < p.length; i++) {
        const ax = p[i - 1].x, az = p[i - 1].y, dx = p[i].x - ax, dz = p[i].y - az
        const l2 = dx * dx + dz * dz || 1
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2))
        const d = Math.hypot(ax + dx * u - x, az + dz * u - z)
        if (d < bd) { bd = d; best = r.name }
      }
    }
    return best
  }

  servicesNear(x, z, r = this.serviceRadius) {
    return this.services.map((s) => ({ id: s.id, name: s.name, dist: Math.hypot(s.x - x, s.z - z) })).filter((s) => s.dist <= r).sort((a, b) => a.dist - b.dist)
  }

  // what an impact, a dud or a piece of debris did at its point. R: the battle's seeded dice.
  assess(f, R) {
    const out = { ...f }
    const area = this.areaAt(f.x, f.z)
    out.area = area.name
    out.inCity = area.dist < 1400 && !!this.map.buildingAt(f.x, f.z, 320)
    out.dir = dirWord(f.x, f.z)
    out.services = this.servicesNear(f.x, f.z)
    out.street = this.streetAt(f.x, f.z)
    out.damage = 0; out.injured = 0; out.fire = false; out.collapse = false; out.trapped = false
    if (!f.built) { out.hit = 'open'; return out }
    const direct = this.map.buildingAt(f.x, f.z, 0)
    const near = direct || this.map.buildingAt(f.x, f.z, f.kind === 'warhead' ? 16 : 6)
    out.building = near ? { id: near.id, h: near.h, tag: near.tag, name: near.name || '', floors: floorsOf(near.h), residential: RESIDENTIAL.has(near.tag), special: !!near.special } : null
    const int = (a, b) => a + Math.floor(R() * (b - a + 1))
    if (f.type === 'debris') {
      out.hit = direct ? 'roof' : 'street'
      out.damage = 1
      out.injured = R() < 0.12 ? 1 : 0
      out.fire = R() < 0.1
      return out
    }
    if (!f.exploded) { out.hit = direct ? 'roof' : 'street'; return out }
    if (f.kind === 'warhead') {
      if (direct) {
        out.hit = 'direct'
        out.collapse = direct.h <= 14 || R() < 0.55
        out.damage = out.collapse ? 3 : 2
        out.trapped = out.collapse && out.building.residential && R() < 0.85
        out.fire = R() < 0.6 || out.collapse   // a building that came down burns
        out.injured = out.collapse ? int(6, 26) : int(3, 14)
        out.dead = out.collapse ? 1 + (out.injured % 3) : 0   // from the injured count: no extra draw, the same salvo
      } else if (near) {
        out.hit = 'near'
        out.damage = 2
        out.fire = R() < 0.4
        out.injured = int(2, 11)
      } else {
        out.hit = 'street'
        out.damage = 1
        out.fire = R() < 0.35
        out.injured = int(0, 6)
      }
    } else {
      out.hit = direct ? 'direct' : 'street'
      out.damage = 1
      out.fire = R() < (direct ? 0.25 : 0.12)
      out.injured = direct ? int(0, 4) : int(0, 2)
    }
    return out
  }
}

// ---- reports --------------------------------------------------------------------------------------

const SOURCE = {
  municipal_hotline: 0.6, police: 0.85, field_team: 0.9, social_media: 0.3, infrastructure: 0.8, iot: 0.95, gsoc: 0.9,
}

// what the infrastructure operator says about one of the city services near a site
const SERVICE_HE = {
  'svc-power-sub-d': (s, a) => `חברת החשמל: נזק לתחנת המשנה המזרחית אחרי פגיעה סמוכה ${a} — חשש להפסקת חשמל`,
  'svc-water-pump-d': (s, a) => `תאגיד המים: נזק לתחנת השאיבה ${a} אחרי פגיעה סמוכה`,
  'svc-water-supply-d': (s, a) => `תאגיד המים: פגיעה בקו אספקת המים ${a}`,
  'svc-soroka': () => 'סורוקה: נזק במתחם בית החולים אחרי פגיעה סמוכה, חדר המיון ממשיך לפעול',
  'svc-road-soroka': () => 'ציר הגישה לסורוקה (שד׳ רגר) נחסם אחרי פגיעה סמוכה',
  'svc-hotline': () => 'מוקד 106: נזק לבניין העירייה אחרי פגיעה סמוכה, המוקד עובר לגיבוי',
}

const pick = (R, arr) => arr[Math.floor(R() * arr.length) % arr.length]

export class Reporter {
  // P: attack params; start: the scenario time of t = 0 (ISO string with offset)
  constructor({ ground, P, seed, population = 215000 }) {
    this.ground = ground
    this.P = P
    this.seed = seed >>> 0
    this.R = rng((seed >>> 0) * 2654435761 + 17) // the callers: who calls, when, what they say
    this.population = population
    this.t0 = Date.parse(P.start)
    const m = /([+-])(\d\d):(\d\d)$/.exec(P.start || '')
    this.off = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
    this.items = [] // { t, ev (no id yet), site }
    this.clusters = new Map() // missile id -> { open: [], built: [], pending: n }
    this.debris = []
    this.sites = [] // every place that got reports, for the camera and the HUD
    this.nextSite = 1
  }

  // ISO timestamp on the scenario clock, in the scenario's own offset (+02:00)
  stamp(t) {
    const d = new Date(this.t0 + Math.round(t) * 1000 + this.off * 60000)
    const sign = this.off < 0 ? '-' : '+', a = Math.abs(this.off)
    return d.toISOString().slice(0, 19) + sign + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0')
  }

  _loc(x, z, area, jitter = true, R = this.R) {
    let jx = 0, jz = 0
    if (jitter) { const a = R() * Math.PI * 2, d = 8 + R() * 32; jx = Math.cos(a) * d; jz = Math.sin(a) * d }
    const p = toLatLng(x + jx, z + jz)
    return { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), area }
  }

  _add(t, ev, site) {
    const base = { timestamp: this.stamp(t), source: ev.source, source_reliability: SOURCE[ev.source] ?? 0.7 }
    const full = { ...base, ...ev }
    if (full.location && !full.location.area) delete full.location.area
    for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k]
    this.items.push({ t, ev: full, site })
  }

  // ---- what happened
  alert(n) {
    this._add(0, {
      source: 'iot', category: 'security',
      title: 'התרעה: שיגור טילים לעבר באר שבע',
      description: `מערך ההתרעה זיהה שיגור של ${n} טילים ממזרח. צבע אדום בכל העיר: להיכנס למרחב המוגן ולהישאר בו עד הודעה.`,
      affected_population: this.population, severity_reported: 4, verified: true, status: 'verified',
      raw: { alert: { kind: 'launch', threats: n, from: 'east' } },
    }, null)
  }

  // a warhead or a submunition reached the ground (fact from Ground.assess)
  impact(th, f) {
    const mid = f.missile
    if (th.kind === 'warhead') {
      if (!f.built) this._open(mid, [f])
      else this._site([f], 'warhead')
      return
    }
    // submunition: wait for the whole cluster of this missile, then group what fell together
    const c = this._cluster(mid, th.parent)
    if (!f.built) c.open.push(f)
    else if (!f.exploded) this._uxo(f)
    else c.built.push(f)
    this._settle(mid)
  }

  // the carrier opened: how many of its submunitions are still to be accounted for
  split(bus, subs) { this._cluster(bus.id, bus).pending = subs.length }
  // a submunition was intercepted: it will not reach the ground itself
  gone(th) {
    if (th.kind !== 'submunition') return
    const c = this._cluster(th.parent.id, th.parent)
    this._settle(th.parent.id, true)
    return c
  }

  _cluster(mid) {
    if (!this.clusters.has(mid)) this.clusters.set(mid, { open: [], built: [], pending: null, done: 0, flushed: false })
    return this.clusters.get(mid)
  }

  _settle(mid) {
    const c = this._cluster(mid)
    c.done++
    if (c.pending != null && c.done >= c.pending) this._flushCluster(mid)
  }

  _flushCluster(mid) {
    const c = this._cluster(mid)
    if (c.flushed) return
    c.flushed = true
    if (c.open.length) this._open(mid, c.open)
    // submunitions that exploded within ~400 m of each other make one site
    const left = c.built.slice().sort((a, b) => a.t - b.t)
    while (left.length) {
      const g = [left.shift()]
      for (let i = 0; i < left.length; i++) {
        if (g.some((q) => Math.hypot(q.x - left[i].x, q.z - left[i].z) < 400)) { g.push(left.splice(i, 1)[0]); i = -1 }
      }
      this._site(g, 'submunition')
    }
  }

  debrisLanded(d, f) {
    if (!f.built || !d.heavy) return
    this.debris.push(f)
  }

  // everything is down: whatever is still waiting
  quiet() {
    for (const mid of this.clusters.keys()) this._flushCluster(mid)
    // pieces within ~500 m are one call; the city hears about the first few places only
    const left = this.debris.slice().sort((a, b) => a.t - b.t)
    this.debris = []
    let n = 0
    while (left.length && n++ < 4) {
      const g = [left.shift()]
      for (let i = 0; i < left.length; i++) if (Math.hypot(g[0].x - left[i].x, g[0].z - left[i].z) < 500) { g.push(left.splice(i, 1)[0]); i-- }
      this._debrisReport(g)
    }
  }

  // ---- report sets
  _newSite(kind, fs) {
    const x = fs.reduce((s, f) => s + f.x, 0) / fs.length, z = fs.reduce((s, f) => s + f.z, 0) / fs.length
    const site = { id: `S${this.nextSite++}`, kind, x, z, t: Math.min(...fs.map((f) => f.t)), facts: fs, area: fs[0].area, reports: [] }
    this.sites.push(site)
    return site
  }

  _site(fs, kind) {
    const R = this.R
    const main = fs.reduce((m, f) => (f.damage > m.damage || (f.damage === m.damage && f.injured > m.injured) ? f : m), fs[0])
    const site = this._newSite(kind, fs)
    const area = main.area, t = site.t
    const inA = inPlace(area)
    const injured = fs.reduce((s, f) => s + f.injured, 0)
    const dead = fs.reduce((s, f) => s + (f.dead || 0), 0)
    const fire = fs.some((f) => f.fire)
    const svcs = [...new Map(fs.flatMap((f) => f.services).map((s) => [s.id, s])).values()].sort((a, b) => a.dist - b.dist)
    const svcIds = svcs.length ? svcs.map((s) => s.id) : undefined
    const raw = (f) => ({ ...(f.building ? { osm_building: f.building.id } : {}), impact: { kind: f.kind, missile: f.missile, threat: f.threat, hit: f.hit } })
    const street = onStreet(main.street)
    const b = main.building
    const pop = b ? Math.max(8, b.floors * (b.residential ? 12 : 30)) : 60 + Math.round(R() * 140)
    const multi = fs.length > 1
    const minor = kind === 'submunition' && !multi && !fire && injured <= 1

    // 1. the first callers to 106 (a single bomblet in a street: the police report is enough)
    const what = main.collapse ? 'בניין נפגע ועשן' : fire ? 'עשן ואש' : 'עשן'
    if (!minor) this._add(t + 45 + R() * 100, {
      source: 'municipal_hotline', category: 'emergency',
      title: multi ? `פיצוצים חזקים ${inA}, עשן` : `פיצוץ חזק ${inA}, עשן`,
      description: pick(R, [
        `תושבת מתקשרת ל-106: שמעה בום חזק ${street || 'ליד הבית'}, רואה ${what}.`,
        `תושב מדווח למוקד: פיצוץ ${street || 'ברחוב הסמוך'}, החלונות נופצו, ${what}.`,
        `כמה פניות ל-106 מאותו אזור: בום חזק ${street || ''} ו${what}.`.replace('  ', ' '),
      ]),
      location: this._loc(main.x, main.z, area), affected_population: pop,
      severity_reported: main.damage >= 2 || fire ? 4 : 3, verified: false, status: 'new', raw: raw(main),
    }, site)

    // 2. sometimes a post that makes it bigger than it is
    if (kind === 'warhead' && main.damage >= 2 && R() < 0.45) {
      this._add(t + 90 + R() * 170, {
        source: 'social_media', category: 'emergency',
        title: pick(R, [`פיצוץ ענק ${inA}!!! רחוב שלם נמחק, עשרות הרוגים`, `${inA} — בניינים שלמים קרסו, אמבולנסים לא מגיעים, תפיצו!!`, `טיל ענק נפל ${inA}, מאות פצועים, אל תצאו מהבית`]),
        description: 'פוסט שמופץ ברשתות החברתיות עם תמונה מטושטשת של עשן.',
        location: this._loc(main.x, main.z, area), affected_population: 5000 + Math.round(R() * 20000),
        severity_reported: 5, verified: false, status: 'new', raw: { ...raw(main), shares: 200 + Math.round(R() * 3000) },
      }, site)
    }

    // 3. the police at the site: what was hit
    let what2
    if (main.hit === 'direct' && b) {
      what2 = `${buildingHe(b)} ${street}`.trim()
      if (main.collapse) what2 += b.floors > 4 ? ', הקומות העליונות קרסו' : ', הבניין קרס'
      else if (main.damage >= 2) what2 += ', נזק כבד לבניין'
      if (main.trapped) what2 += ', יש לכודים'
    } else if (multi) {
      what2 = `${fs.length} נפילות של תת-חימושים ${street}, נזק לבתים ולרכבים`.replace('  ', ' ')
    } else if (main.hit === 'near' && b) {
      what2 = `נפילה ליד ${buildingHe(b)} ${street}, נזק כבד לחזית ולרכבים`.replace('  ', ' ')
    } else {
      what2 = `נפילה ${street || 'ברחוב'}, נזק לבתים ולרכבים`
    }
    if (fire) what2 += main.trapped ? ' ושריפה' : ', שריפה'
    const sevPolice = main.collapse ? 5 : main.damage >= 2 || injured >= 4 ? 4 : 3
    this._add(t + 150 + R() * 210, {
      source: 'police', category: 'emergency',
      title: `${kind === 'submunition' ? 'פגיעת טיל מתפצל' : 'פגיעת טיל'} ${inA}: ${what2}`,
      description: `ניידת במקום. ${main.collapse ? 'כוחות חילוץ נדרשים. ' : ''}${fire ? 'כבאות נדרשת. ' : ''}הרחקת אנשים מהזירה, ${injured ? (minor ? 'פצוע קל אחד' : 'יש פצועים') : 'אין דיווח על פצועים'}.`,
      location: this._loc(main.x, main.z, area), affected_services: svcIds, affected_population: pop,
      severity_reported: sevPolice, verified: true, status: 'verified', raw: { ...raw(main), impacts: fs.length },
    }, site)

    // 4. MDA counts the injured
    if (injured > 0 && !minor) {
      const severe = injured >= 6 ? 1 + Math.floor(R() * Math.min(4, injured / 5)) : R() < 0.25 ? 1 : 0
      const moderate = Math.min(injured - severe, Math.floor(R() * (injured / 3 + 1)))
      const light = injured - severe - moderate
      const parts = [severe && `${severe} במצב קשה`, moderate && `${moderate} במצב בינוני`, light && `${light} במצב קל`].filter(Boolean)
      this._add(t + 300 + R() * 360, {
        source: 'field_team', category: 'emergency',
        title: `מד״א בזירה ${inA}: ${dead ? `${dead === 1 ? 'הרוג אחד' : `${dead} הרוגים`} ו-` : ''}${injured === 1 ? 'פצוע אחד' : `${injured} פצועים`}`,
        description: `צוותי מד״א מטפלים ${street || 'בזירה'}${fire ? ', בבניין בוער' : ''}: ${dead ? `${dead} הרוגים, ` : ''}${parts.join(', ')}. הפצועים מפונים לסורוקה.`,
        location: this._loc(main.x, main.z, area), affected_population: injured,
        severity_reported: dead || injured >= 10 ? 5 : injured >= 4 ? 4 : 3, verified: true, status: 'verified', raw: { ...raw(main), injured: { severe, moderate, light, dead } },
      }, site)
    }

    // 5. a city service within ~250 m
    const s = svcs[0]
    if (s) {
      const say = SERVICE_HE[s.id] || ((sv, a) => `${sv.name}: נזק אחרי פגיעה סמוכה ${a}`)
      this._add(t + 200 + R() * 300, {
        source: 'infrastructure', category: 'infrastructure',
        title: say(s, inA),
        description: `פגיעה במרחק של כ-${Math.max(10, Math.round(s.dist / 10) * 10)} מטר מ${s.name}. צוותים בודקים את היקף הנזק.`,
        location: this._loc(main.x, main.z, area, false), affected_services: [s.id], affected_population: this.ground.popOf[s.id] || undefined,
        severity_reported: s.dist < 120 ? 4 : 3, verified: true, status: 'verified', raw: { ...raw(main), service_distance_m: Math.round(s.dist) },
      }, site)
    }
    return site
  }

  _uxo(f) {
    const R = this.R
    const site = this._newSite('uxo', [f])
    const street = onStreet(f.street)
    this._add(f.t + 420 + R() * 480, {
      source: 'police', category: 'security',
      title: `תת-חימוש שלא התפוצץ ${inPlace(f.area)}, הרחקת אנשים`,
      description: `נמצא פצצון של טיל מתפצל ${street || 'ברחוב'}${f.hit === 'roof' ? ', על גג בניין' : ''}. השוטרים מרחיקים את התושבים, נדרש חבלן.`,
      location: this._loc(f.x, f.z, f.area), affected_services: f.services.length ? f.services.map((s) => s.id) : undefined,
      affected_population: 120 + Math.round(R() * 200), severity_reported: 4, verified: true, status: 'verified',
      raw: { ...(f.building && f.hit === 'roof' ? { osm_building: f.building.id } : {}), impact: { kind: 'submunition', missile: f.missile, threat: f.threat, exploded: false } },
    }, site)
  }

  _open(mid, fs) {
    const R = this.R
    const x = fs.reduce((s, f) => s + f.x, 0) / fs.length, z = fs.reduce((s, f) => s + f.z, 0) / fs.length
    const site = this._newSite('open', fs)
    const f = fs[0]
    const inCity = fs.every((q) => q.inCity)
    const where = inCity ? `בשטח פתוח ${inPlace(f.area)}` : `בשטח פתוח ${f.dir} לעיר`
    this._add(site.t + 400 + R() * 600, {
      source: 'police', category: 'emergency',
      title: `נפילה ${where}, אין נפגעים`,
      description: `${fs.length > 1 ? `${fs.length} נקודות נפילה של תת-חימושים` : 'נקודת נפילה'} ${where}. אין נפגעים ואין נזק לרכוש. האזור נסרק.`,
      location: this._loc(x, z, inCity ? f.area : `${f.dir} לעיר`), severity_reported: 1, verified: true, status: 'verified',
      raw: { impact: { kind: fs[0].kind, missile: mid, points: fs.length } },
    }, site)
  }

  _debrisReport(fs) {
    const R = this.R
    const site = this._newSite('debris', fs)
    const f = fs[0]
    const street = onStreet(f.street)
    const roof = fs.some((q) => q.hit === 'roof')
    this._add(site.t + 120 + R() * 280, {
      source: 'municipal_hotline', category: 'emergency',
      title: `נפילת רסיסי יירוט ${inPlace(f.area)}, ${roof ? 'נזק לגג בניין' : 'נזק לרכבים'}`,
      description: `תושב מדווח ל-106: חלק גדול של טיל נפל ${street || 'ברחוב'}${roof ? ' על גג בניין' : ' בין המכוניות'}${f.fire ? ' ועלה באש' : ''}.`,
      location: this._loc(f.x, f.z, f.area), affected_population: 20 + Math.round(R() * 60),
      severity_reported: 2, verified: false, status: 'new',
      raw: { ...(f.building && f.hit === 'roof' ? { osm_building: f.building.id } : {}), impact: { kind: 'debris', missile: f.missile, of: f.of, pieces: fs.length } },
    }, site)
  }

  // ---- the cyber attack on the power grid (blackout.js), at scenario second T. f: what went dark. What
  // the electric company's security centre (GSOC), the electric company, the callers to 106 and the
  // hospital say, minutes apart. Its own dice: the salvo's reports stay the same whether or when it comes.
  powerCut(T, f) {
    const R = rng(((this.seed * 2246822519) ^ 0x2c1b3c6d) >>> 0)
    const svc = (id) => this.ground.services.find((s) => s.id === id)
    const locOf = (s) => ({ lat: s.location.lat, lng: s.location.lng, area: s.location.area })
    let n = 0
    const site = (x, z, area) => ({ id: `P${++n}`, kind: 'power', x, z, area, t: T, facts: [], reports: [] })
    const subs = f.substations || []
    const dark = f.areas.filter((a) => a.share >= 0.6) // neighbourhoods (nearly) all in the dark
    const names = dark.map((a) => a.name)
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} ו${names[names.length - 1]}` : names[0] || f.he

    // 1. the electric company's security operations centre: the commands nobody authorised
    this._add(T + 40 + R() * 30, {
      source: 'gsoc', category: 'cyber', source_reliability: 0.9,
      title: 'חשד למתקפת סייבר על מערכת הבקרה של חברת החשמל: פקודות ניתוק לא מורשות לתחנות המשנה',
      description: `מערכת הבקרה (SCADA) שלחה פקודות לפתיחת מפסקים ב${subs.length > 1 ? `-${subs.length} תחנות משנה` : 'תחנת משנה'} בלי אישור של מוקד ההפעלה, בזמן מטח הטילים. הגישה מרחוק למערכת נחסמה, צוות תגובה לאירועי סייבר בודק.`,
      affected_services: f.target ? [f.target] : undefined, severity_reported: 5, verified: true, status: 'verified',
      raw: { cyber: { target: f.target, commands: 'open_breakers', substations: subs, dark_half: f.half } },
    }, null)

    // 2. the electric company: how much of the city is dark (from the homes that went dark)
    const k = f.residents >= 20000 ? Math.round(f.residents / 5000) * 5 : Math.max(1, Math.round(f.residents / 1000))
    const s0 = subs.map(svc).find(Boolean)
    this._add(T + 100 + R() * 60, {
      source: 'infrastructure', category: 'infrastructure', source_reliability: 0.85,
      title: `הפסקת חשמל רחבה ${inPlace(f.he)}: תחנות המשנה מנותקות, כ-${k} אלף תושבים בלי חשמל`,
      description: `חברת החשמל: ${subs.length > 1 ? `${subs.length === 2 ? 'שתי' : subs.length} תחנות המשנה שמזינות את ${f.he} נותקו` : `תחנת המשנה שמזינה את ${f.he} נותקה`} מרחוק. בלי חשמל: ${list}. תאורת הרחובות כבויה, ${f.junctions} צמתים מרומזרים בלי רמזורים. צוותים בדרך להחזיר את התחנות ידנית.`,
      location: s0 ? locOf(s0) : this._loc(f.center.x, f.center.z, f.he, false, R), affected_services: subs.length ? subs : undefined,
      affected_population: k * 1000, severity_reported: 5, verified: true, status: 'verified',
      raw: { power: { dark_half: f.half, residents_estimate: f.residents, homes_dark: f.homes, street_lamps_dark: f.lamps, traffic_lights_dark: f.junctions, areas: names, cause: 'remote_disconnect' } },
    }, s0 ? site(s0.x, s0.z, s0.location.area) : null)

    // 3. callers to 106 from neighbourhoods that are dark, minutes apart
    const pool = dark.slice()
    const take = (need) => {
      const c = pool.filter(need)
      if (!c.length) return null
      let x = R() * c.reduce((s, a) => s + a.dark, 0), a = c[c.length - 1]
      for (const q of c) { x -= q.dark; if (x <= 0) { a = q; break } }
      pool.splice(pool.indexOf(a), 1)
      return a
    }
    const elevator = (t, a) => {
      const b = a.tall[Math.floor(R() * a.tall.length)]
      const street = onStreet(this.ground.streetAt(b.x, b.z))
      this._add(t, {
        source: 'municipal_hotline', category: 'emergency',
        title: `אין חשמל ${inPlace(a.name)}, אנשים תקועים במעליות`,
        description: `${pick(R, ['תושבת מתקשרת ל-106', 'תושב מדווח למוקד', 'כמה פניות ל-106 מאותו בניין'])}: החשמל נפל ${street || 'בכל השכונה'}, שכנים תקועים במעלית בבניין בן ${b.floors} קומות. חדר המדרגות חשוך.`,
        location: this._loc(b.x, b.z, a.name, true, R), affected_population: b.floors * 12,
        severity_reported: 3, verified: false, status: 'new', raw: { osm_building: b.id, power: { dark_half: f.half, elevator: true } },
      }, site(b.x, b.z, a.name))
    }
    const traffic = (t, a) => {
      const j = a.junctions[Math.floor(R() * a.junctions.length)]
      const where = j.names.length >= 2 ? `בצומת ${j.names[0]} ו${j.names[1]}` : j.names[0] ? onStreet(j.names[0]) : 'בצומת הראשי'
      this._add(t, {
        source: 'municipal_hotline', category: 'infrastructure',
        title: `אין חשמל ${inPlace(a.name)}, הרמזורים כבויים`,
        description: `${pick(R, ['תושב מדווח למוקד', 'נהג מתקשר ל-106'])}: הרמזורים ${where} כבויים, ${pick(R, ['רכבים חוצים את הצומת בלי רמזור', 'הצומת חשוך ואין תאורת רחוב'])}.`,
        location: this._loc(j.x, j.z, a.name, true, R), affected_population: 150 + Math.round(R() * 350),
        severity_reported: 3, verified: false, status: 'new', raw: { power: { dark_half: f.half, junction: j.names } },
      }, site(j.x, j.z, a.name))
    }
    const a1 = take((a) => a.tall.length)
    if (a1) elevator(T + 150 + R() * 90, a1)
    const a2 = take((a) => a.junctions.length)
    if (a2) traffic(T + 330 + R() * 120, a2)
    const lift = R() < 0.5
    const a3 = take((a) => (lift ? a.tall.length : a.junctions.length))
    if (a3) (lift ? elevator : traffic)(T + 520 + R() * 180, a3)

    // 4. the hospital, when it is in the dark half: on its generators
    if (f.soroka) {
      const so = svc('svc-soroka')
      this._add(T + 200 + R() * 100, {
        source: 'infrastructure', category: 'infrastructure',
        title: 'סורוקה עברה לגנרטורים: פעילות חירום בלבד',
        description: 'המרכז הרפואי סורוקה נותק מרשת החשמל ועבר לגנרטורים. ניתוחים וטיפולים שאינם דחופים נדחו, חדר המיון ממשיך לקלוט פצועים.',
        location: so ? locOf(so) : undefined, affected_services: ['svc-soroka'], affected_population: this.ground.popOf['svc-soroka'] || undefined,
        severity_reported: 4, verified: true, status: 'verified', raw: { power: { dark_half: f.half, generators: true } },
      }, so ? site(so.x, so.z, so.location.area) : null)
    }
  }

  // reports due by scenario second t, in time order (ids are given when they are sent)
  takeDue(t) {
    if (!this.items.length) return []
    this.items.sort((a, b) => a.t - b.t)
    const out = []
    while (this.items.length && this.items[0].t <= t) out.push(this.items.shift())
    return out
  }
}
