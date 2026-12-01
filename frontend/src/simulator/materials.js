// Materials: a facade shader (window grid scaled to each building's real size, lit windows that
// can lose power per building) and a small shared palette.
import * as THREE from 'three'
import { facadeTextures, FACADE_CELLS, foliageTexture } from './textures.js'

export const shared = {
  uGlobalPower: { value: 1 }, // quake flicker of every lit window
}

const STYLE = {
  shikun: { bay: 3.6, floor: 3.2, metal: 0.02 },
  modern: { bay: 3.8, floor: 3.25, metal: 0.05 },
  stone: { bay: 3.3, floor: 3.6, metal: 0.0 },
  tower: { bay: 3.0, floor: 3.7, metal: 0.3 },
  office: { bay: 3.6, floor: 3.8, metal: 0.1 },
}

const facadeCache = {}

export function facadeMaterial(style, { color = 0xffffff, roof = 0xc4beb2, emissiveIntensity = 0.85, seed } = {}) {
  const st = STYLE[style] || STYLE.shikun
  if (!facadeCache[style + (seed || '')]) facadeCache[style + (seed || '')] = facadeTextures(style, seed || style.length * 7 + 3)
  const tex = facadeCache[style + (seed || '')]
  const m = new THREE.MeshStandardMaterial({
    color, map: tex.map, emissive: 0xffffff, emissiveMap: tex.emissive, emissiveIntensity,
    roughnessMap: tex.rough, roughness: 1, metalness: st.metal,
  })
  const u = {
    uBay: { value: st.bay }, uFloor: { value: st.floor }, uRoof: { value: new THREE.Color(roof) },
    uPower: { value: 1 }, uUvOff: { value: new THREE.Vector2() }, uGlobalPower: shared.uGlobalPower,
  }
  m.userData.u = u
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, m.userData.u)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uBay;
uniform float uFloor;
uniform float uPower;
uniform vec2 uUvOff;
#ifdef USE_INSTANCING
attribute float aPower;
attribute vec2 aUvOff;
#endif
varying float vPower;
varying float vRoof;
varying float vWallY;
varying float vTopY;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
{
#ifdef USE_INSTANCING
  mat4 fm = modelMatrix * instanceMatrix;
  vPower = aPower;
  vec2 uvo = aUvOff;
#else
  mat4 fm = modelMatrix;
  vPower = uPower;
  vec2 uvo = uUvOff;
#endif
  vec3 sc = vec3(length(fm[0].xyz), length(fm[1].xyz), length(fm[2].xyz));
  float horiz = abs(normal.x) > 0.5 ? sc.z : sc.x;
  vRoof = normal.y > 0.5 ? 1.0 : 0.0;
  vWallY = uv.y * sc.y;
  vTopY = max(uFloor, floor((sc.y - 0.9) / uFloor) * uFloor);
  vMapUv = vec2(uv.x * horiz / uBay, uv.y * sc.y / uFloor) / float(FACADE_CELLS) + uvo;
}`)
    shader.vertexShader = '#define FACADE_CELLS ' + FACADE_CELLS + '\n' + shader.vertexShader
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uRoof;
uniform float uGlobalPower;
varying float vPower;
varying float vRoof;
varying float vWallY;
varying float vTopY;`)
      .replace('#include <map_fragment>', `
  float plain = (vRoof > 0.5 || vWallY > vTopY) ? 1.0 : 0.0;
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  sampledDiffuseColor = mix( sampledDiffuseColor, vec4( 0.86, 0.85, 0.83, 1.0 ), plain );
  if ( vRoof > 0.5 ) sampledDiffuseColor = vec4( uRoof, 1.0 );
  sampledDiffuseColor.rgb *= mix( 0.6, 1.0, smoothstep( 0.0, 4.5, vWallY + vRoof * 10.0 ) );
  diffuseColor *= sampledDiffuseColor;`)
      .replace('#include <roughnessmap_fragment>', `
  float roughnessFactor = roughness * mix( texture2D( roughnessMap, vMapUv ).g, 0.93, plain );`)
      .replace('#include <emissivemap_fragment>', `
  totalEmissiveRadiance *= texture2D( emissiveMap, vMapUv ).rgb * vPower * uGlobalPower * ( 1.0 - plain );`)
  }
  return m
}

// ground: tiled detail texture multiplied by a big painted macro map (desert / city / parks / wadi)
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
  // patches of dirt, dry grass and paving at yard scale
  float n1 = gNoise( vGXZ / 46.0 ), n2 = gNoise( vGXZ / 13.0 + 17.0 );
  vec3 dirt = vec3( 0.44, 0.34, 0.22 ), grassC = vec3( 0.42, 0.38, 0.2 ), pave = vec3( 0.62, 0.6, 0.56 );
  vec3 patchC = mix( dirt, grassC, smoothstep( 0.45, 0.75, n2 ) );
  patchC = mix( patchC, pave, smoothstep( 0.6, 0.85, n1 * 0.7 + n2 * 0.3 ) );
  vec3 base = mix( macroC, patchC, 0.26 * smoothstep( 0.25, 0.7, n1 ) );
  diffuseColor.rgb *= base * ( 0.55 + det.r * 0.95 ) * ( 0.75 + det2.r * 0.5 );`)
  }
  return m
}

const std = (color, roughness = 0.85, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra })

export const M = {
  concrete: std(0xc2bcb0, 0.92),
  concreteDark: std(0x8f8a80, 0.95),
  white: std(0xeeeae2, 0.8),
  beige: std(0xd8c7a6, 0.9),
  sandstone: std(0xd4b88c, 0.92),
  glass: std(0x34495a, 0.12, 0.6),
  metal: std(0x9aa0a6, 0.42, 0.85),
  darkMetal: std(0x3d4248, 0.55, 0.7),
  transformer: std(0x66705f, 0.6, 0.4),
  insulator: std(0x8a5534, 0.35, 0.1),
  red: std(0xc32b2b, 0.55),
  redSign: std(0xd61f2a, 0.5, 0, { emissive: 0xd61f2a, emissiveIntensity: 0.6 }),
  gravel: std(0x9e988c, 0.98),
  grass: std(0x6f8546, 0.95),
  dryGrass: std(0x8f9156, 0.97),
  tank: std(0xe6e2d8, 0.6, 0.15),
  olive: std(0x5b6b3a, 0.8),
  rubble: std(0x8e8473, 1, 0, { flatShading: true }),
  rubbleDark: std(0x6f685e, 0.97),
  asphalt: std(0x4a4a4c, 0.95),
  trunk: std(0x7b6a55, 0.95),
  palm: std(0x56783a, 0.85),
  tree: std(0xffffff, 0.9, 0, { map: foliageTexture() }),
  bush: std(0x8b8a58, 0.97),
  heaterTank: std(0xeceae4, 0.45, 0.3),
  solar: std(0x1f2f45, 0.22, 0.5),
  acUnit: std(0xdcdcd6, 0.7, 0.2),
  pole: std(0x8d949a, 0.5, 0.7),
  water: std(0x5d8aa0, 0.15, 0.1),
}
