import type { HandlerModule } from '@shared/contract'
import type { PlaceTreeCountry } from '@shared/contract/geo'
import type { SelectionDTO } from '@shared/types'
import { RpcError } from '@shared/rpc'
import { core } from '../ctx'
import { log } from '../../node/log'
import { addFtsContributor } from '../fts'
import { resolveSelection } from '../query'
import { tilesFor } from '../tiles'
import { enqueue, registerTask } from '../scheduler'
import { countryNameOf, countryNamesAll } from '../util'
import { touchEvents } from '../events'
import { resolveHome } from '../events/store'
import { geocoder, geocodePhotos, placeDto } from '../geo/service'
import { areaIds, clusters, invalidateMapIndex, noLocationIds } from '../geo/clusters'
import { clearLocation, revertLocation, setLocation } from '../geo/locations'
import { cancelPack, deletePack, estimatePack, listPacks, resumePack, startPack } from '../geo/packs'
import { searchOnline } from '../geo/online'
import { applyTracks, closeTracks, loadTracks, previewTracks } from '../geo/geotag'
import { LOCALES, t } from '@shared/i18n'
import { setting } from '../settings'

/** Map, places, geocoding — feature module (handlers + init). */

const countryLabel = (cc: string): string => countryNameOf(cc) ?? geocoder()?.country(cc)?.name ?? cc
/** UI languages whose country names are in photos_fts (internal `settings` row outside SETTINGS_SCHEMA). */
const FTS_COUNTRY_LOCALES_KEY = 'internal.ftsCountryLocales'

function tiles(ids: number[], offset: number, limit: number) {
  const page = ids.slice(offset, offset + limit)
  const byId = tilesFor(page)
  return { total: ids.length, tiles: page.flatMap((id) => byId.get(id) ?? []) }
}

interface PlaceCountRow {
  cc: string
  admin1: string | null
  city: string | null
  n: number
}

interface LocationNamesRow {
  photo_id: number
  country_cc: string
  admin1: string | null
  city: string | null
}

function places(): PlaceTreeCountry[] {
  const rows = core.sql.all<PlaceCountRow>(
    `SELECT l.country_cc AS cc, l.admin1, l.city, count(*) AS n FROM photo_location l JOIN photos p ON p.id = l.photo_id
       WHERE p.hidden = 0 AND l.country_cc IS NOT NULL GROUP BY l.country_cc, l.admin1, l.city`
  )
  const byCc = new Map<string, PlaceTreeCountry>()
  for (const r of rows) {
    let c = byCc.get(r.cc)
    if (!c) byCc.set(r.cc, (c = { cc: r.cc, name: countryLabel(r.cc), count: 0, regions: [] }))
    c.count += r.n
    let reg = c.regions.find((x) => x.admin1 === r.admin1)
    if (!reg) c.regions.push((reg = { admin1: r.admin1, count: 0, cities: [] }))
    reg.count += r.n
    if (r.city) reg.cities.push({ city: r.city, count: r.n })
  }
  const out = [...byCc.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  for (const c of out) {
    c.regions.sort((a, b) => b.count - a.count || (a.admin1 ?? '').localeCompare(b.admin1 ?? ''))
    for (const r of c.regions) r.cities.sort((a, b) => b.count - a.count || a.city.localeCompare(b.city))
  }
  return out
}

export const handlers: HandlerModule = {
  'geo.clusters': ({ spec, bbox, zoom }, ctx) => clusters(spec, bbox, zoom, ctx.signal),
  'geo.areaPhotos': async ({ spec, bbox, offset, limit }, ctx) => tiles(await areaIds(spec, bbox, ctx.signal), offset, limit),
  'geo.noLocation': async ({ spec, offset, limit }, ctx) => tiles(await noLocationIds(spec, ctx.signal), offset, limit),
  'geo.places': () => places(),
  'geo.search': ({ text, limit }) => (geocoder()?.search(text, limit) ?? []).map(placeDto),
  'geo.reverse': ({ lat, lon }) => {
    const p = geocoder()?.reverse(lat, lon)
    return p ? placeDto(p) : null
  },
  'geo.setLocation': async ({ selection, lat, lon, alt }) => {
    const ids = resolveSelection(selection)
    if (!ids.length) throw new RpcError('VALIDATION', t('core.geo.errors.noPhotos'))
    const count = await setLocation(ids, lat, lon, alt ?? null)
    const p = geocoder()?.reverse(lat, lon)
    return { count, place: p ? placeDto(p) : null }
  },
  'geo.clearLocation': ({ selection }) => clearLocation(resolveSelection(selection)),
  'geo.revertLocation': ({ selection }) => revertLocation(resolveSelection(selection)),
  'geo.status': () => {
    const geo = geocoder()
    const home = resolveHome()
    const ungeocoded = core.sql.val('SELECT count(*) AS n FROM photo_location WHERE geocoded = 0') ?? 0
    return {
      geonames: !!geo,
      attribution: t('core.geo.attribution'),
      home: home ? { lat: home.lat, lon: home.lon, label: home.label, source: home.source } : null,
      ungeocoded
    }
  },
  'geo.searchOnline': ({ text, limit }) =>
    searchOnline(text, limit, {
      enabled: setting('geo.onlineSearch'),
      provider: setting('geo.onlineProvider'),
      isOffline: () => core.main.call<boolean>('main.isOffline', {}),
      fetchJson: (url) => core.main.call<unknown>('main.fetchJson', { url, purpose: 'place search' }, { timeoutMs: 20000 })
    }),
  'geo.packs.list': () => listPacks(),
  'geo.packs.estimate': (area) => estimatePack(area),
  'geo.packs.download': (spec) => startPack(spec),
  'geo.packs.resume': ({ id }) => resumePack(id),
  'geo.packs.cancel': ({ id }) => cancelPack(id),
  'geo.packs.delete': ({ id }) => deletePack(id),
  'geo.gpx.load': ({ tokens, trackId }) => loadTracks(tokens, trackId),
  'geo.gpx.preview': ({ trackId, selection, options }) => previewTracks(trackId, gpxIds(selection), options),
  'geo.gpx.apply': ({ trackId, selection, options }) => applyTracks(trackId, gpxIds(selection), options),
  'geo.gpx.close': ({ trackId }) => closeTracks(trackId)
}

function gpxIds(selection: SelectionDTO): number[] {
  const ids = resolveSelection(selection)
  if (!ids.length) throw new RpcError('VALIDATION', t('core.geo.errors.noPhotos'))
  return ids
}

const GB = 1024 ** 3
const EVICT_EVERY_MS = 10 * 60000
let lastEvict = 0
/** Keep the viewed-tile cache within `map.cacheGB` (main deletes the oldest-fetched; offline area packs are exempt). */
function evictTileCache(): void {
  lastEvict = Date.now()
  void core.main
    .call<{ removed: number; total: number }>('main.mapCache.evict', { budget: setting('map.cacheGB') * GB }, { timeoutMs: 120000 })
    .then((r) => r.removed && log.info('map tile cache trimmed', r))
    .catch((err: unknown) => log.warn('map tile cache eviction failed', String(err)))
}

let geoChangedTimer: NodeJS.Timeout | undefined
/** Coalesce place-tree/map refresh notifications during bulk geocoding. */
function geoChanged(): void {
  invalidateMapIndex()
  if (geoChangedTimer) return
  geoChangedTimer = setTimeout(() => {
    geoChangedTimer = undefined
    core.emit('geo.changed', {})
  }, 1500)
  geoChangedTimer.unref?.()
}

const pendingGeocode = new Set<number>()
let flushScheduled = false

export function init(): void {
  registerTask({
    name: 'geocode',
    version: '1',
    label: t('core.geo.jobs.geocode'),
    resource: 'io',
    priority: 40,
    batch: 500,
    enabled: () => !!geocoder(),
    scopeSql: 'p.id IN (SELECT photo_id FROM photo_location WHERE geocoded = 0)',
    after: ['metadata'],
    async run(ids) {
      const changed = geocodePhotos(ids)
      if (changed.length) {
        geoChanged()
        touchEvents(changed)
      }
    }
  })

  // New/changed GPS from metadata extraction → geocode those photos (scope is evaluated at enqueue time).
  core.hooks.on('metadata.written', ({ photoId, record }) => {
    geoChanged()
    if (!record.gps) return
    pendingGeocode.add(photoId)
    if (flushScheduled) return
    flushScheduled = true
    setImmediate(() => {
      flushScheduled = false
      const ids = [...pendingGeocode]
      pendingGeocode.clear()
      try {
        enqueue('geocode', ids, true)
      } catch (err) {
        log.error('geocode enqueue failed', err)
      }
    })
  })
  core.hooks.on('photos.added', () => invalidateMapIndex())
  core.hooks.on('photos.removed', () => geoChanged())
  core.hooks.on('photos.userChanged', () => invalidateMapIndex())
  core.hooks.on('idle.tick', () => {
    if (Date.now() - lastEvict >= EVICT_EVERY_MS) evictTileCache()
  })
  core.hooks.on('settings.changed', ({ key }) => key === 'map.cacheGB' && evictTileCache())

  // FTS: country names in every UI language (ISO code alone is not searchable as "Italy"/"İtalya") plus city/region.
  addFtsContributor((ids) => {
    const out = new Map<number, string>()
    const rows = core.sql.all<LocationNamesRow>(
      'SELECT photo_id, country_cc, admin1, city FROM photo_location WHERE photo_id IN (SELECT value FROM json_each(?)) AND country_cc IS NOT NULL',
      JSON.stringify(ids)
    )
    const geo = geocoder()
    for (const r of rows) {
      const names = new Set([...countryNamesAll(r.country_cc), geo?.country(r.country_cc)?.name, r.city, r.admin1].filter((s): s is string => !!s))
      out.set(r.photo_id, [...names].join(' '))
    }
    return out
  })
  // Photos indexed before a UI language was added lack its country names: reindex them once.
  const locales = JSON.stringify(LOCALES)
  if (core.sql.val<string>('SELECT value FROM settings WHERE key = ?', FTS_COUNTRY_LOCALES_KEY) !== locales)
    core.sql.tx(() => {
      core.sql.q('INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT photo_id FROM photo_location WHERE country_cc IS NOT NULL').run()
      core.sql
        .q(
          'INSERT INTO settings(key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        )
        .run(FTS_COUNTRY_LOCALES_KEY, locales, Date.now())
    })
}
