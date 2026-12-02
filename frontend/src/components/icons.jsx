// Line icons, 24x24
export const ICON_PATHS = {
  prev: 'M9 6l6 6-6 6',
  next: 'M15 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6 6 18',
  play: 'M8 5v14l11-7z',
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
