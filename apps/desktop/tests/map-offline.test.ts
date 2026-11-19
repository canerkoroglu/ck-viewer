import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { writePmtiles } from '../src/node/pmtiles-write'
import { Basemap, basemapTilePath } from '../src/main/basemap'
import { isTilePath, mapPlan, TILE_TTL, validPackId } from '../src/main/gateway'
import { MapStore } from '../src/main/map-store'
import {
  countTiles,
  deletePack,
  estimatePack,
  layerUrls,
  MAX_PACK_ITEMS,
  packLayers,
  startPack,
  styleDocUrls,
  tileRanges,
  GLYPH_RANGES
} from '../src/core/geo/packs'
import { parseGeocoder, searchOnline, type GeocodeDeps } from '../src/core/geo/online'
import { buildStyle } from '../src/renderer/src/features/map/style'
import Database from 'better-sqlite3'
import { RpcPeer, type Endpoint } from '@shared/rpc'
import { core } from '../src/core/ctx'
import { loadMigrations, migrate, Sql } from '../src/core/db'
import { setImmediate as turn } from 'node:timers/promises'

/** Offline maps (GEO-07) and opt-in online place search (GEO-08). */

const tmp = mkdtempSync(join(tmpdir(), 'ck-map-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const bytes = (s: string) => new Uint8Array(Buffer.from(s))

describe('bundled world map (PMTiles)', () => {
  const file = join(tmp, 'world.pmtiles')
  writeFileSync(
    file,
    writePmtiles(
      [
        { z: 0, x: 0, y: 0, data: bytes('world') },
        { z: 1, x: 0, y: 0, data: bytes('ocean') },
        { z: 1, x: 1, y: 0, data: bytes('ocean') }, // deduplicated + run-length encoded
        { z: 1, x: 1, y: 1, data: bytes('land') }
      ],
      { tileType: 4, metadata: { name: 'fixture' } }
    )
  )

  it('serves tiles from the archive, null outside it', async () => {
    const b = await Basemap.open(file)
    expect(b).not.toBeNull()
    expect(b!.type).toBe('image/webp')
    expect(b!.maxZoom).toBe(1)
    expect((await b!.tile(0, 0, 0))?.toString()).toBe('world')
    expect((await b!.tile(1, 0, 0))?.toString()).toBe('ocean')
    expect((await b!.tile(1, 1, 0))?.toString()).toBe('ocean')
    expect((await b!.tile(1, 1, 1))?.toString()).toBe('land')
    expect(await b!.tile(1, 0, 1)).toBeNull() // not in the archive
    expect(await b!.tile(2, 0, 0)).toBeNull() // deeper than the archive
    expect(await b!.tile(1, 2, 0)).toBeNull() // invalid coordinates
  })

  it('a missing archive is not an error (map falls back to cached / online tiles)', async () => {
    expect(await Basemap.open(join(tmp, 'absent.pmtiles'))).toBeNull()
  })

  it('parses ck://map/base tile paths only', () => {
    expect(basemapTilePath('/3/4/5.webp')).toEqual({ z: 3, x: 4, y: 5 })
    expect(basemapTilePath('/0/0/0')).toEqual({ z: 0, x: 0, y: 0 })
    expect(basemapTilePath('/1/2/0.webp')).toBeNull()
    expect(basemapTilePath('/../x')).toBeNull()
    expect(basemapTilePath('/styles/liberty')).toBeNull()
  })

  it('styles use the bundled map when the base style is unavailable and under raster tiles that are not cached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
    try {
      const vector = await buildStyle({ base: 'vector', terrain: false, buildings: false })
      expect(vector.fallback).toBe(true)
      expect(vector.style.sources['ck-world']).toMatchObject({ type: 'raster', tiles: ['ck://map/base/{z}/{x}/{y}.webp'] })
      expect(vector.attribution).toContain('Natural Earth')
      const sat = await buildStyle({ base: 'satellite', terrain: false, buildings: false })
      const ids = sat.style.layers.map((l) => l.id)
      expect(ids.indexOf('ck-world')).toBeGreaterThan(-1)
      expect(ids.indexOf('ck-world')).toBeLessThan(ids.indexOf('ck-eox'))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('map resource plan with pinned packs', () => {
  const now = 10 * TILE_TTL
  it('pinned tiles win, online and offline; pinned documents only offline', () => {
    expect(mapPlan({ cachedMtimeMs: null, pinned: true, tile: true, now, offline: false })).toBe('pinned')
    expect(mapPlan({ cachedMtimeMs: now - 1000, pinned: true, tile: true, now, offline: true })).toBe('pinned')
    // Style / TileJSON: follow upstream while online, the pack's copy while offline.
    expect(mapPlan({ cachedMtimeMs: null, pinned: true, tile: false, now, offline: false })).toBe('fetch')
    expect(mapPlan({ cachedMtimeMs: null, pinned: true, tile: false, now, offline: true })).toBe('pinned')
    expect(mapPlan({ cachedMtimeMs: null, pinned: false, tile: true, now, offline: true })).toBe('none')
  })

  it('recognises tile paths and pack ids', () => {
    expect(isTilePath('/planet/20261101_080013_pt/14/8710/5960.pbf')).toBe(true)
    expect(isTilePath('/7/1/2.png')).toBe(true)
    expect(isTilePath('/styles/liberty')).toBe(false)
    expect(isTilePath('/sprites/ofm_f384/ofm@2x.png')).toBe(false)
    expect(validPackId('pmabc12xy')).toBe(true)
    expect(validPackId('../etc')).toBe(false)
    expect(validPackId('p')).toBe(false)
  })
})

describe('offline area packs: tile enumeration', () => {
  it('counts the whole world per zoom', () => {
    const world = { west: -180, south: -90, east: 180, north: 90 }
    expect(countTiles(world, 0, 2)).toBe(1 + 4 + 16)
    expect(tileRanges(world, 3)).toEqual([{ z: 3, x0: 0, x1: 7, y0: 0, y1: 7 }])
  })

  it('covers a city box at street zoom', () => {
    // Rome, ~ 0.1° × 0.1°.
    const rome = { west: 12.45, south: 41.85, east: 12.55, north: 41.95 }
    const [r] = tileRanges(rome, 14)
    expect(r).toEqual({ z: 14, x0: 8758, x1: 8763, y0: 6085, y1: 6091 })
    expect(countTiles(rome, 14, 14)).toBe(6 * 7)
    const urls = [...layerUrls(rome, packLayers({ bbox: rome, minZoom: 14, maxZoom: 14, base: 'satellite', terrain: false, buildings: false }))]
    expect(urls).toHaveLength(42)
    expect(urls[0]).toBe('ck://map/eox/14/6085/8758.jpg') // EOX WMTS is {z}/{y}/{x}
  })

  it('splits boxes across the antimeridian', () => {
    const fiji = { west: 177, south: -19, east: 182, north: -15 }
    const r = tileRanges(fiji, 4)
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ x0: 15, x1: 15 })
    expect(r[1]).toMatchObject({ x0: 0, x1: 0 })
  })

  it('estimates layers, documents and refuses nothing silently', () => {
    const rome = { west: 12.45, south: 41.85, east: 12.55, north: 41.95 }
    const est = estimatePack({ bbox: rome, minZoom: 10, maxZoom: 14, base: 'vector', terrain: true, buildings: true })
    const tiles = countTiles(rome, 10, 14)
    expect(est.items).toBe(2 * tiles + 2 + 4 + 3 * GLYPH_RANGES.length)
    expect(est.bytes).toBeGreaterThan(9e6)
    expect(est.maxItems).toBe(MAX_PACK_ITEMS)
    const europe = estimatePack({
      bbox: { west: -10, south: 35, east: 30, north: 60 },
      minZoom: 0,
      maxZoom: 14,
      base: 'vector',
      terrain: false,
      buildings: false
    })
    expect(europe.items).toBeGreaterThan(MAX_PACK_ITEMS)
  })

  it('pins the sprites and glyph ranges of the style’s fonts', () => {
    const urls = styleDocUrls({
      sprite: 'ck://map/ofm/sprites/ofm_f384/ofm',
      glyphs: 'ck://map/ofm/fonts/{fontstack}/{range}.pbf',
      sources: {},
      layers: [{ layout: { 'text-font': ['Noto Sans Regular'] } }, { layout: { 'text-font': ['Noto Sans Regular'] } }, {}]
    })
    expect(urls.slice(0, 4)).toEqual([
      'ck://map/ofm/sprites/ofm_f384/ofm.json',
      'ck://map/ofm/sprites/ofm_f384/ofm.png',
      'ck://map/ofm/sprites/ofm_f384/ofm@2x.json',
      'ck://map/ofm/sprites/ofm_f384/ofm@2x.png'
    ])
    expect(urls).toHaveLength(4 + GLYPH_RANGES.length)
    expect(urls[4]).toBe('ck://map/ofm/fonts/Noto Sans Regular/0-255.pbf')
  })
})

describe('offline area packs: pinned store', () => {
  const store = new MapStore(join(tmp, 'cache', 'tiles'), join(tmp, 'maps', 'packs'))
  const put = (file: string, size: number, ageSec: number) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, Buffer.alloc(size))
    writeFileSync(`${file}.type`, 'image/png')
    const t = new Date(Date.now() - ageSec * 1000)
    utimesSync(file, t, t)
  }

  it('cache eviction removes the oldest viewed tiles and never touches packs', async () => {
    const old = store.cacheFile('ofm', '/planet/v/1/0/0.pbf')
    const mid = store.cacheFile('ofm', '/planet/v/1/1/0.pbf')
    const fresh = store.cacheFile('ofm', '/planet/v/1/1/1.pbf')
    put(old, 400, 300)
    put(mid, 400, 200)
    put(fresh, 400, 10)
    await store.writePackItem('ptest01', 'ofm', '/planet/v/1/0/0.pbf', new Uint8Array(5000), 'application/x-protobuf')
    const pinned = store.packFile('ptest01', 'ofm', '/planet/v/1/0/0.pbf')
    const r = await store.evictCache(500)
    expect(r).toEqual({ removed: 2, total: 1200 })
    expect(existsSync(old)).toBe(false)
    expect(existsSync(`${old}.type`)).toBe(false)
    expect(existsSync(mid)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
    // The pinned copy survives and is still found for the evicted tile.
    expect(existsSync(pinned)).toBe(true)
    expect(await store.pinned('ofm', '/planet/v/1/0/0.pbf')).toBe(pinned)
    expect(await store.pinned('ofm', '/planet/v/9/9/9.pbf')).toBeNull()
  })

  it('lists and deletes pack manifests', async () => {
    await store.writeManifest('ptest01', { id: 'ptest01', name: 'Rome' })
    expect(await store.manifests()).toEqual([{ id: 'ptest01', name: 'Rome' }])
    await store.deletePack('ptest01')
    expect(await store.manifests()).toEqual([])
    expect(await store.pinned('ofm', '/planet/v/1/0/0.pbf')).toBeNull()
    await expect(store.deletePack('../cache')).rejects.toThrow('invalid pack id')
  })
})

describe('offline area packs: download job', () => {
  function pair(): [Endpoint, Endpoint] {
    let a: ((m: unknown) => void) | null = null
    let b: ((m: unknown) => void) | null = null
    return [
      { post: (m) => queueMicrotask(() => b?.(structuredClone(m))), listen: (cb) => void (a = cb) },
      { post: (m) => queueMicrotask(() => a?.(structuredClone(m))), listen: (cb) => void (b = cb) }
    ]
  }
  afterAll(() => {
    core.main.clear()
    core.sql?.db.close()
  })

  it('deleting a downloading pack waits for an in-flight manifest save, so the write cannot recreate the pack', async () => {
    const db = new Database(':memory:')
    migrate(db, loadMigrations())
    core.sql = new Sql(db)
    const events: string[] = []
    const fetchGate = Promise.withResolvers<void>()
    let releaseSave: (() => void) | null = null
    let saves = 0
    const [coreEnd, mainEnd] = pair()
    // oxlint-disable-next-line no-new -- the peer lives on through its endpoint listener
    new RpcPeer(mainEnd, {
      'main.isOffline': () => false,
      'main.mapPacks.save': () => {
        if (++saves === 1) return null // startPack's own first write
        const { promise, resolve } = Promise.withResolvers<null>()
        releaseSave = () => {
          events.push('save written')
          resolve(null)
        }
        return promise
      },
      'main.mapPacks.fetch': async ({ urls }: { urls: string[] }) => {
        await fetchGate.promise
        return urls.map(() => ({ ok: true, bytes: 10 }))
      },
      'main.mapPacks.delete': () => {
        events.push('deleted')
        return null
      }
    })
    core.main.set(new RpcPeer(coreEnd, {}))
    const bbox = { west: 12.4, south: 41.8, east: 12.6, north: 42 }
    const p = await startPack({ name: 'Rome', bbox, minZoom: 0, maxZoom: 0, base: 'satellite', terrain: false, buildings: false })
    // Main is an in-process fake whose messages travel as microtasks: one event-loop turn settles every pending step.
    await turn()
    expect(releaseSave).not.toBeNull() // the job's first progress save is with main
    const deleted = deletePack(p.id)
    fetchGate.resolve()
    await turn()
    expect(events).toEqual([]) // the job is done downloading but its manifest write is still running
    releaseSave!()
    await deleted
    expect(events).toEqual(['save written', 'deleted'])
    expect(saves).toBe(2) // no final save for a deleted pack
  })
})

describe('online place search', () => {
  const photon = {
    features: [
      {
        geometry: { coordinates: [12.4924, 41.8902] },
        properties: { osm_type: 'W', osm_id: 1, name: 'Colosseum', city: 'Rome', state: 'Lazio', country: 'Italy' }
      }
    ]
  }
  const deps = (over: Partial<GeocodeDeps>) => {
    const fetchJson = vi.fn<(url: string) => Promise<unknown>>(() => Promise.resolve(photon))
    return { fetchJson, d: { enabled: true, provider: 'photon' as const, isOffline: () => Promise.resolve(false), fetchJson, ...over } }
  }

  it('is refused without any request when disabled', async () => {
    const { fetchJson, d } = deps({ enabled: false })
    await expect(searchOnline('colosseum', 5, d)).rejects.toMatchObject({ code: 'PERMISSION' })
    expect(fetchJson).not.toHaveBeenCalled()
  })

  it('is refused without any request in offline mode', async () => {
    const { fetchJson, d } = deps({ isOffline: () => Promise.resolve(true) })
    await expect(searchOnline('colosseum', 5, d)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    expect(fetchJson).not.toHaveBeenCalled()
  })

  it('queries the chosen provider when enabled and online', async () => {
    const { fetchJson, d } = deps({})
    const r = await searchOnline('colosseum', 5, d)
    expect(fetchJson).toHaveBeenCalledWith('https://photon.komoot.io/api/?q=colosseum&limit=5')
    expect(r).toEqual([{ id: 'photon:W1', name: 'Colosseum', detail: 'Rome, Lazio, Italy', lat: 41.8902, lon: 12.4924, provider: 'photon' }])
    // Repeated query: served from memory, no second request.
    await searchOnline('Colosseum ', 5, d)
    expect(fetchJson).toHaveBeenCalledTimes(1)
  })

  it('parses Nominatim results', () => {
    const r = parseGeocoder('nominatim', [
      {
        place_id: 7,
        lat: '48.8584',
        lon: '2.2945',
        name: 'Tour Eiffel',
        display_name: 'Tour Eiffel, Paris, France',
        address: { city: 'Paris', country: 'France' }
      }
    ])
    expect(r).toEqual([{ id: 'nominatim:7', name: 'Tour Eiffel', detail: 'Paris, France', lat: 48.8584, lon: 2.2945, provider: 'nominatim' }])
  })
})
