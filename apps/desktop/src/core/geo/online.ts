import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { RpcError } from '@shared/rpc'
import type { OnlinePlaceDTO } from '@shared/contract/geo'

/**
 * Optional online place search (GEO-08). Off by default; when enabled only the typed search text goes to the chosen
 * provider, through the NetGateway (User-Agent, egress log, offline switch). Reverse geocoding never uses it.
 * Requests are explicit (the UI sends one per Enter/button, not per keystroke), serialized and spaced ≥ 1.1 s apart
 * per the Nominatim usage policy, and repeated queries are answered from a small in-memory cache.
 */

export type GeocoderId = OnlinePlaceDTO['provider']

export const GEOCODERS: Record<GeocoderId, { label: string; url: (q: string, limit: number) => string }> = {
  photon: {
    label: 'Photon by Komoot (photon.komoot.io)',
    url: (q, limit) => `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=${limit}`
  },
  nominatim: {
    label: 'OpenStreetMap Nominatim (nominatim.openstreetmap.org)',
    url: (q, limit) => `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=${limit}&q=${encodeURIComponent(q)}`
  }
}

const Photon = z.object({
  features: z.array(
    z.object({
      geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
      properties: z.object({
        osm_type: z.string().optional(),
        osm_id: z.number().optional(),
        name: z.string().optional(),
        street: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        country: z.string().optional()
      })
    })
  )
})

const Nominatim = z.array(
  z.object({
    place_id: z.number(),
    lat: z.coerce.number(),
    lon: z.coerce.number(),
    name: z.string().optional(),
    display_name: z.string(),
    address: z.record(z.string(), z.string()).optional()
  })
)

const join = (parts: (string | undefined)[]) => [...new Set(parts.filter((s): s is string => !!s))].join(', ')

export function parseGeocoder(provider: GeocoderId, json: unknown): OnlinePlaceDTO[] {
  if (provider === 'photon') {
    return Photon.parse(json).features.map((f, i) => {
      const p = f.properties
      const [lon, lat] = f.geometry.coordinates
      const name = p.name ?? p.street ?? p.city ?? p.country ?? `${lat.toFixed(4)}, ${lon.toFixed(4)}`
      return {
        id: `photon:${p.osm_type ?? ''}${p.osm_id ?? i}`,
        name,
        detail: join([p.city, p.state, p.country].filter((s) => s !== name)),
        lat,
        lon,
        provider
      }
    })
  }
  return Nominatim.parse(json).map((r) => {
    const a = r.address ?? {}
    const name = r.name || r.display_name.split(',')[0]
    return {
      id: `nominatim:${r.place_id}`,
      name,
      detail: join([a.city ?? a.town ?? a.village, a.state, a.country].filter((s) => s !== name)),
      lat: r.lat,
      lon: r.lon,
      provider
    }
  })
}

export interface GeocodeDeps {
  enabled: boolean
  provider: GeocoderId
  isOffline: () => Promise<boolean>
  /** Gateway JSON fetch (main.fetchJson). */
  fetchJson: (url: string) => Promise<unknown>
}

const MIN_INTERVAL_MS = 1100
const CACHE_MAX = 100
const cache = new Map<string, OnlinePlaceDTO[]>()
let queue: Promise<unknown> = Promise.resolve()
let lastAt = 0

/** Online search; refused (no request) while disabled or in offline mode. */
export async function searchOnline(text: string, limit: number, deps: GeocodeDeps): Promise<OnlinePlaceDTO[]> {
  if (!deps.enabled) throw new RpcError('PERMISSION', 'Online place search is off. Turn it on in Settings › Maps & Places.')
  if (await deps.isOffline()) throw new RpcError('UNAVAILABLE', 'Offline mode is on: online place search is unavailable.')
  const q = text.trim()
  const key = `${deps.provider}|${limit}|${q.toLowerCase()}`
  const hit = cache.get(key)
  if (hit) return hit
  const run = queue.then(async () => {
    const wait = lastAt + MIN_INTERVAL_MS - Date.now()
    if (wait > 0) await sleep(wait)
    lastAt = Date.now()
    return parseGeocoder(deps.provider, await deps.fetchJson(GEOCODERS[deps.provider].url(q, limit)))
  })
  queue = run.catch(() => undefined) // a failed request must not block the next one
  const out = await run
  cache.set(key, out)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
  return out
}
