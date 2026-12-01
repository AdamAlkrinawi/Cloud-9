// Materials: the facade shader for extruded OSM buildings (a window grid in real metres, lit windows
// that lose power per building, quake sway in the vertex shader), plus a small shared palette.
import * as THREE from 'three'
import { facadeTextures, FACADE_CELLS, foliageTexture } from './textures.js'

export const shared = {
  uGlobalPower: { value: 1 }, // quake flicker of every lit window
}

// Quake sway, evaluated per vertex: every building shears about its base with an envelope that
// starts when the seismic wave front (from the epicentre uE, speed uV) reaches it.
export const quakeU = {
  uQT: { value: -1 }, // seconds since the quake started, < 0 = no quake
  uE: { value: new THREE.Vector2(15000, -250) },
  uR0: { value: 11000 },
  uV: { value: 3000 },
}

const SWAY_PARS = /* glsl */ `
uniform float uQT;
uniform vec2 uE;
uniform float uR0;
uniform float uV;
attribute vec4 aSway; // building centre x, z, random seed, height
vec3 quakeOffset( vec3 wp ) {
  if ( uQT < 0.0 ) return vec3( 0.0 );
  float tau = uQT - ( distance( aSway.xy, uE ) - uR0 ) / uV;
  if ( tau <= 0.0 ) return vec3( 0.0 );
  float env = ( 1.0 - exp( -tau * 5.0 ) ) * exp( -tau * 0.36 );
  float s = aSway.z;
  float w = 6.2832 * clamp( 30.0 / max( aSway.w, 4.0 ), 0.55, 3.2 ) * ( 0.9 + 0.2 * s );
  float p1 = s * 6.2832, p2 = fract( s * 3.17 ) * 6.2832;
  float kx = 0.03 * env * ( sin( w * uQT + p1 ) + 0.45 * sin( 2.7 * w * uQT + p2 ) );
  float kz = 0.03 * env * ( cos( w * 0.93 * uQT + p2 ) + 0.4 * sin( 2.2 * w * uQT + p1 ) );
  float h = max( wp.y, 0.0 );
  return vec3( kx * h, 0.22 * env * sin( 17.0 * uQT + p1 ), kz * h );
}
`

const SWAY_BEGIN = /* glsl */ `
vec3 transformed = vec3( position );
#ifdef USE_INSTANCING
  transformed += transpose( mat3( instanceMatrix ) ) * quakeOffset( ( instanceMatrix * vec4( position, 1.0 ) ).xyz );
#else
  transformed += quakeOffset( position );
#endif
`

function addSway(shader) {
  Object.assign(shader.uniforms, quakeU)
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + SWAY_PARS)
    .replace('#include <begin_vertex>', SWAY_BEGIN)
}

// any material on geometry that has aSway (buildings, roof clutter)
export function withSway(m) {
  m.onBeforeCompile = (shader) => addSway(shader)
  m.customProgramCacheKey = () => 'sway'
  return m
}

let depthMat
// shadows that sway with the buildings
export function swayDepthMaterial() {
  if (!depthMat) {
    depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    depthMat.onBeforeCompile = (shader) => addSway(shader)
    depthMat.customProgramCacheKey = () => 'sway-depth'
  }
  return depthMat
}

const STYLE = {
  shikun: { bay: 3.6, floor: 3.2, metal: 0.02 },
  modern: { bay: 3.8, floor: 3.25, metal: 0.05 },
  stone: { bay: 3.3, floor: 3.6, metal: 0.0 },
  tower: { bay: 3.0, floor: 3.7, metal: 0.3 },
  office: { bay: 3.6, floor: 3.8, metal: 0.1 },
}
export const FLOOR_H = Object.fromEntries(Object.entries(STYLE).map(([k, v]) => [k, v.floor]))

const texCache = {}
// Facade material for extruded footprints. Geometry attributes: uv = (metres along the walls,
// metres above ground), color = tint, aPower, aHeight, aUvOff, aSway.
export function cityMaterial(style, { roof = 0xc4beb2, emissiveIntensity = 0.85 } = {}) {
  const st = STYLE[style] || STYLE.shikun
  texCache[style] ||= facadeTextures(style, style.length * 7 + 3)
  const tex = texCache[style]
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, map: tex.map, emissive: 0xffffff, emissiveMap: tex.emissive, emissiveIntensity,
    roughnessMap: tex.rough, roughness: 1, metalness: st.metal,
  })
  m.userData.u = { uBay: { value: st.bay }, uFloor: { value: st.floor }, uRoof: { value: new THREE.Color(roof) }, uGlobalPower: shared.uGlobalPower }
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, m.userData.u)
    addSway(shader)
    shader.vertexShader = '#define FACADE_CELLS ' + FACADE_CELLS + '\n' + shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uBay;
uniform float uFloor;
attribute float aPower;
attribute float aHeight;
attribute vec2 aUvOff;
varying float vPower;
varying float vRoof;
varying float vWallY;
varying float vTopY;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
  vPower = aPower;
  vRoof = normal.y > 0.5 ? 1.0 : 0.0;
  vWallY = uv.y;
  vTopY = max( uFloor, floor( ( aHeight - 0.9 ) / uFloor ) * uFloor );
  vMapUv = vec2( uv.x / uBay, uv.y / uFloor ) / float( FACADE_CELLS ) + aUvOff;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uRoof;
uniform float uGlobalPower;
varying float vPower;
varying float vRoof;
varying float vWallY;
varying float vTopY;`)
      .replace('#include <map_fragment>', `
  float plain = ( vRoof > 0.5 || vWallY > vTopY || vWallY < 0.0 ) ? 1.0 : 0.0;
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  sampledDiffuseColor = mix( sampledDiffuseColor, vec4( 0.86, 0.85, 0.83, 1.0 ), plain );
  if ( vRoof > 0.5 ) sampledDiffuseColor = vec4( uRoof, 1.0 );
  sampledDiffuseColor.rgb *= mix( 0.6, 1.0, smoothstep( 0.0, 4.5, vWallY + vRoof * 10.0 ) );
  // aPower < 0: the district lost power, the blocks read darker
  if ( vPower < -0.5 ) sampledDiffuseColor.rgb *= vec3( 0.56, 0.61, 0.76 );
  diffuseColor *= sampledDiffuseColor;`)
      .replace('#include <roughnessmap_fragment>', `
  float roughnessFactor = roughness * mix( texture2D( roughnessMap, vMapUv ).g, 0.93, plain );`)
      .replace('#include <emissivemap_fragment>', `
  totalEmissiveRadiance *= texture2D( emissiveMap, vMapUv ).rgb * max( vPower, 0.0 ) * uGlobalPower * ( 1.0 - plain );`)
  }
  m.customProgramCacheKey = () => 'city-facade'
  return m
}

// ground: tiled detail texture multiplied by a big painted macro map (desert / city / parks)
export function groundMaterial(detail, macro, macroSize) {
  const m = new THREE.MeshStandardMaterial({ map: detail, roughness: 0.97, metalness: 0 })
  const u = { uMacro: { value: macro }, uMacroSize: { value: macroSize } }
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGXZ = ( modelMatrix * vec4( position, 1.0 ) ).xz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uMacro;
uniform float uMacroSize;
varying vec2 vGXZ;
float gHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float gNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( gHash( i ), gHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( gHash( i + vec2( 0.0, 1.0 ) ), gHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}`)
      .replace('#include <map_fragment>', `
  vec3 macroC = texture2D( uMacro, vGXZ / uMacroSize + 0.5 ).rgb;
  vec3 det = texture2D( map, vMapUv ).rgb;
  vec3 det2 = texture2D( map, vMapUv * 0.137 + 0.31 ).rgb;
  float n1 = gNoise( vGXZ / 46.0 ), n2 = gNoise( vGXZ / 13.0 + 17.0 );
  vec3 dirt = vec3( 0.44, 0.34, 0.22 ), grassC = vec3( 0.42, 0.38, 0.2 ), pave = vec3( 0.62, 0.6, 0.56 );
  vec3 patchC = mix( dirt, grassC, smoothstep( 0.45, 0.75, n2 ) );
  patchC = mix( patchC, pave, smoothstep( 0.6, 0.85, n1 * 0.7 + n2 * 0.3 ) );
  vec3 base = mix( macroC, patchC, 0.22 * smoothstep( 0.25, 0.7, n1 ) );
  diffuseColor.rgb *= base * ( 0.55 + det.r * 0.95 ) * ( 0.75 + det2.r * 0.5 );`)
  }
  m.customProgramCacheKey = () => 'ground'
  return m
}

const std = (color, roughness = 0.85, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra })

export const M = {
  concrete: std(0xc2bcb0, 0.92),
  concreteDark: std(0x8f8a80, 0.95),
  white: std(0xeeeae2, 0.8),
  glass: std(0x34495a, 0.12, 0.6),
  metal: std(0x9aa0a6, 0.42, 0.85),
  darkMetal: std(0x3d4248, 0.55, 0.7),
  transformer: std(0x66705f, 0.6, 0.4),
  insulator: std(0x8a5534, 0.35, 0.1),
  redSign: std(0xd61f2a, 0.5, 0, { emissive: 0xd61f2a, emissiveIntensity: 0.6 }),
  gravel: std(0x9e988c, 0.98),
  dryGrass: std(0x8f9156, 0.97),
  tank: std(0xe6e2d8, 0.6, 0.15),
  rubble: std(0x8e8473, 1, 0, { flatShading: true }),
  rubbleDark: std(0x6f685e, 0.97),
  asphalt: std(0x4a4a4c, 0.95),
  trunk: std(0x7b6a55, 0.95),
  palm: std(0x56783a, 0.85, 0, { side: THREE.DoubleSide }),
  tree: std(0xffffff, 0.9, 0, { map: foliageTexture() }),
  bush: std(0x8b8a58, 0.97),
  heaterTank: withSway(std(0xeceae4, 0.45, 0.3)),
  solar: withSway(std(0x1f2f45, 0.22, 0.5)),
  acUnit: withSway(std(0xdcdcd6, 0.7, 0.2)),
  hut: withSway(std(0xffffff, 0.92)),
  pole: std(0x8d949a, 0.5, 0.7),
}
