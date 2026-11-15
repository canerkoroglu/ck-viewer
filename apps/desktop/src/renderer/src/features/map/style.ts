import type { LayerSpec, SourceSpec, StyleSpec } from './maplibre'

/**
 * Map styles. Every resource goes through the main-process proxy `ck://map/<source>/…`
 * (OpenFreeMap vector tiles/fonts/sprites, OSM raster, EOX Sentinel-2 cloudless imagery, AWS terrarium DEM), which caches
 * tiles for offline use. Style JSON fetched through the proxy already has upstream URLs rewritten.
 */

export type BaseStyle = 'vector' | 'raster' | 'satellite'

export interface MapLook {
  base: BaseStyle
  terrain: boolean
  buildings: boolean
}

export interface BuiltStyle {
  style: StyleSpec
  /** The base style could not be loaded (offline, not cached): a minimal fallback is shown. */
  fallback: boolean
  attribution: string[]
}

const OSM = '© OpenStreetMap contributors'
export const TERRAIN_EXAGGERATION = 1.2

const DEM: SourceSpec = {
  type: 'raster-dem',
  tiles: ['ck://map/terrain/{z}/{x}/{y}.png'],
  tileSize: 256,
  maxzoom: 15,
  encoding: 'terrarium'
}

const OMT: SourceSpec = { type: 'vector', url: 'ck://map/ofm/planet' }

const SKY: StyleSpec['sky'] = {
  'sky-color': '#0b1a2e',
  'horizon-color': '#3a6f9e',
  'fog-color': '#9cb7cf',
  'sky-horizon-blend': 0.6,
  'horizon-fog-blend': 0.6,
  'fog-ground-blend': 0.4,
  'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 6, 0.8, 10, 0]
}

const buildings3d = (color: string, opacity: number): LayerSpec => ({
  id: 'ck-buildings-3d',
  type: 'fill-extrusion',
  source: 'openmaptiles',
  'source-layer': 'building',
  minzoom: 14,
  filter: ['!', ['has', 'hide_3d']],
  paint: {
    'fill-extrusion-color': color,
    'fill-extrusion-height': ['get', 'render_height'],
    'fill-extrusion-base': ['get', 'render_min_height'],
    'fill-extrusion-opacity': opacity
  }
})

const BUILDINGS_FLAT: LayerSpec = {
  id: 'ck-buildings-flat',
  type: 'fill',
  source: 'openmaptiles',
  'source-layer': 'building',
  minzoom: 14,
  paint: { 'fill-color': 'hsl(35,8%,85%)', 'fill-outline-color': 'hsl(35,6%,79%)' }
}

function isStyle(x: unknown): x is StyleSpec {
  return (
    !!x && typeof x === 'object' && 'version' in x && 'layers' in x && Array.isArray(x.layers) && 'sources' in x && !!x.sources && typeof x.sources === 'object'
  )
}

let liberty: StyleSpec | null = null
async function loadLiberty(): Promise<StyleSpec | null> {
  if (liberty) return structuredClone(liberty)
  try {
    const res = await fetch('ck://map/ofm/styles/liberty')
    if (res.status !== 200) return null
    const json: unknown = await res.json()
    if (!isStyle(json)) return null
    liberty = json
    return structuredClone(json)
  } catch {
    // Offline / not cached (the proxy refuses) or a bad response: callers show the fallback style and its notice.
    return null
  }
}

function raster(id: string, tiles: string, maxzoom: number): { sources: StyleSpec['sources']; layers: LayerSpec[] } {
  return {
    sources: { [id]: { type: 'raster', tiles: [tiles], tileSize: 256, maxzoom } },
    layers: [
      { id: 'ck-bg', type: 'background', paint: { 'background-color': '#0e1a26' } },
      { id, type: 'raster', source: id }
    ]
  }
}

/** Natural Earth shaded relief from OpenFreeMap (z0–6, usually cached) when the full style is unavailable. */
const fallbackStyle = (): StyleSpec => ({ version: 8, ...raster('ck-ne', 'ck://map/ofm/natural_earth/ne2sr/{z}/{x}/{y}.png', 6) })

export async function buildStyle(look: MapLook): Promise<BuiltStyle> {
  let style: StyleSpec
  let fallback = false
  const attribution: string[] = []
  if (look.base === 'vector') {
    const lib = await loadLiberty()
    if (lib) {
      style = lib
      // Replace the style's own building layers with ours so the 3D toggle is honoured.
      const i = style.layers.findIndex((l) => l.id === 'building-3d')
      const at = i >= 0 ? i : style.layers.findIndex((l) => l.type === 'symbol')
      style.layers = style.layers.filter((l) => l.id !== 'building-3d')
      style.layers.splice(at < 0 ? style.layers.length : at, 0, look.buildings ? buildings3d('hsl(35,8%,85%)', 0.85) : BUILDINGS_FLAT)
      attribution.push('OpenFreeMap', '© OpenMapTiles', OSM)
    } else {
      style = fallbackStyle()
      fallback = true
      attribution.push('Natural Earth', 'OpenFreeMap')
    }
  } else {
    const base = look.base === 'satellite' ? raster('ck-eox', 'ck://map/eox/{z}/{y}/{x}.jpg', 14) : raster('ck-osm', 'ck://map/osm/{z}/{x}/{y}.png', 19)
    style = { version: 8, sources: base.sources, layers: base.layers }
    if (look.buildings) {
      style.sources.openmaptiles = OMT
      style.layers.push(buildings3d(look.base === 'satellite' ? 'hsl(30,10%,70%)' : 'hsl(35,8%,82%)', 0.75))
    }
    attribution.push(
      look.base === 'satellite' ? 'Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)' : OSM
    )
    if (look.buildings) attribution.push('OpenFreeMap', OSM)
  }
  if (look.terrain) {
    style.sources['ck-dem'] = DEM
    style.terrain = { source: 'ck-dem', exaggeration: TERRAIN_EXAGGERATION }
    attribution.push('Terrain: Mapzen / AWS Terrain Tiles')
  }
  style.projection = { type: 'globe' }
  style.sky = SKY
  return { style, fallback, attribution: [...new Set(attribution)] }
}
