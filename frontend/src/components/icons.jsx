// Line icons, 24x24
export const ICON_PATHS = {
  prev: 'M9 6l6 6-6 6',
  next: 'M15 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6 6 18',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5h3v14H8zM13 5h3v14h-3z',
  reset: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4 4.5v4h4',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  doc: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  target: 'M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z',
  // units and services
  phone: 'M6.5 3.5h3l1.5 4.5-2 1.3a11 11 0 0 0 5.7 5.7l1.3-2 4.5 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2z',
  cloud: 'M7 18.5h10a4.2 4.2 0 0 0 .6-8.4 6 6 0 0 0-11.4-.9A4.7 4.7 0 0 0 7 18.5z',
  antenna: 'M12 11v10M9 21h6M8.2 7.2a5.3 5.3 0 0 1 7.6 0M5.4 4.4a9.3 9.3 0 0 1 13.2 0M12 9.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  camera: 'M3 8h4l2-3h6l2 3h4v11H3zM12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z',
  bolt: 'M13.5 2.5 4.5 14h7l-1 7.5 9-11.5h-7z',
  drop: 'M12 3s6.5 7.2 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 10.2 12 3 12 3z',
  traffic: 'M8.5 2.5h7v19h-7zM12 6.5v.3M12 11.8v.3M12 17v.3',
  megaphone: 'M3.5 9.5v5h3l8 5v-15l-8 5zM18 9a4.5 4.5 0 0 1 0 6',
  cross: 'M9.5 3.5h5v6h6v5h-6v6h-5v-6h-6v-5h6z',
  road: 'M8 3 4.5 21M16 3l3.5 18M12 4v3M12 10.5v3M12 17v3.5',
  flame: 'M12 2.5c1 4.2 5.5 5.6 5.5 10.6a5.5 5.5 0 0 1-11 0c0-2.8 1.6-4.4 2.7-5.5.5 2.2 1.6 3.3 2.7 3.3 0-3.2-1-5.4.1-8.4z',
  wrench: 'M14.7 5.3a4.2 4.2 0 0 0-5.4 5.4L3.5 16.5l4 4 5.8-5.8a4.2 4.2 0 0 0 5.4-5.4l-2.6 2.6-2.7-.6-.6-2.7z',
  hardhat: 'M2.5 18h19M4.5 18v-3.5a7.5 7.5 0 0 1 15 0V18M9.5 7.5V5h5v2.5',
  ruler: 'M4 3.5v17h17zM8 12.5v4h4M4 8h2.5M4 12h2',
  monitor: 'M3 4h18v12H3zM8 20.5h8M12 16v4.5',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  dot: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  // full map mode
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  collapse: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.5v.01',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 13.5a6.5 6.5 0 0 1 3.5 6.5',
  alert: 'M12 3.5 2.5 20h19zM12 10v4.5M12 17.2v.01',
  // mission control navigation and workflow stages
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  map: 'M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6zM9 4v14M15 6v14',
  tasks: 'M9 6h11M9 12h11M9 18h11M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5',
  truck: 'M2.5 6.5h11v9h-11zM13.5 9.5h4l3 3v3h-7zM6.5 18.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM17 18.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  radio: 'M5 12a7 7 0 0 1 14 0M8 12a4 4 0 0 1 8 0M12 12v8M9 20h6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  chevron: 'M15 6l-6 6 6 6',
  pulse: 'M3 12h4l2-6 4 12 2-6h6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2',
}

export function Icon({ name, size = 18, filled, title }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}
      fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={filled ? 0 : name === 'more' ? 3.2 : 2}
      strokeLinecap="round" strokeLinejoin="round">
      {title && <title>{title}</title>}
      <path d={ICON_PATHS[name] || ICON_PATHS.dot} />
    </svg>
  )
}

// the same icon as an HTML string, for map markers
export const svgIcon = (name, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name] || ICON_PATHS.dot}"/></svg>`

// report categories (data/schema/event.schema.json) -> a picture for the map pin (display only)
export const CATEGORY_ICON = {
  cyber: 'monitor', infrastructure: 'bolt', communications: 'antenna', security: 'shield',
  load: 'people', emergency: 'cross', disinformation: 'megaphone',
}
export const categoryIcon = (c) => CATEGORY_ICON[c] || 'alert'

export const RESOURCE_ICON = {
  search_rescue: 'hardhat', fire_team: 'flame', ambulance: 'cross', security_patrol: 'shield', field_team: 'wrench',
  engineer: 'ruler', generator: 'bolt', it_team: 'monitor', backup_facility: 'phone', communications: 'megaphone',
}

// services have no type in the state: pick a picture from the id (display only)
export function serviceIcon(id = '') {
  const rules = [[/soroka|hospital|medical/, 'cross'], [/road|route|axis/, 'road'], [/power|electric|sub/, 'bolt'],
    [/water/, 'drop'], [/hotline|call/, 'phone'], [/telephony|cloud/, 'cloud'], [/cellular|comms|network/, 'antenna'],
    [/camera/, 'camera'], [/traffic/, 'traffic'], [/alert/, 'megaphone']]
  return (rules.find(([re]) => re.test(id)) || [null, 'dot'])[1]
}

export const Spinner = () => <span className="spinner" aria-hidden="true" />
