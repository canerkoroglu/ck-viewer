import { describe, expect, it } from 'vitest'
import {
  checkGatewayUrl,
  DEFAULT_ALLOWED_HOSTS,
  hostAllowed,
  MAP_SOURCES,
  mapPlan,
  mapUpstream,
  offlineFromCoreEvent,
  OfflineError,
  rewriteMapJson,
  tileCacheFile,
  TILE_TTL
} from '../src/main/gateway'
import { nextRestart } from '../src/main/backoff'

const allowed = new Set(DEFAULT_ALLOWED_HOSTS)

describe('gateway request gate', () => {
  it('offline blocks all gateway traffic, even allowlisted https hosts', () => {
    for (const url of ['https://huggingface.co/x', 'https://github.com/a/b', 'http://huggingface.co/x', 'https://evil.example/', 'not a url'])
      expect(() => checkGatewayUrl(url, true, allowed)).toThrow(OfflineError)
  })

  it('rejects plain http', () => {
    expect(() => checkGatewayUrl('http://huggingface.co/model.onnx', false, allowed)).toThrow('https only')
  })

  it('rejects hosts outside the allowlist', () => {
    expect(() => checkGatewayUrl('https://evil.example/model.onnx', false, allowed)).toThrow('host not allowed: evil.example')
    // An address the user entered may use any host; offline mode and https still apply.
    expect(checkGatewayUrl('https://mirror.example/model.onnx', false, null).hostname).toBe('mirror.example')
    expect(() => checkGatewayUrl('http://mirror.example/model.onnx', false, null)).toThrow('https only')
    expect(() => checkGatewayUrl('https://mirror.example/model.onnx', true, null)).toThrow(OfflineError)
    // Suffix tricks do not pass the allowlist.
    expect(() => checkGatewayUrl('https://huggingface.co.evil.example/x', false, allowed)).toThrow('host not allowed')
    expect(() => checkGatewayUrl('https://evilhf.co/x', false, allowed)).toThrow('host not allowed')
  })

  it('passes allowlisted https hosts and returns the parsed URL', () => {
    expect(checkGatewayUrl('https://huggingface.co/a/resolve/main/m.onnx', false, allowed).hostname).toBe('huggingface.co')
    expect(checkGatewayUrl('https://cdn-lfs-eu-1.hf.co/x', false, allowed).hostname).toBe('cdn-lfs-eu-1.hf.co')
  })

  it('allowlist: exact hosts plus Hugging Face CDN families', () => {
    expect(hostAllowed(allowed, 'github.com')).toBe(true)
    expect(hostAllowed(allowed, 'us.cas-bridge.xethub.hf.co')).toBe(true)
    expect(hostAllowed(allowed, 'x.huggingface.co')).toBe(true)
    expect(hostAllowed(allowed, 'gist.github.com')).toBe(false)
    expect(hostAllowed(new Set(['api.example.com']), 'api.example.com')).toBe(true)
  })
})

describe('map sources', () => {
  it('maps known sources to their upstream and nothing else', () => {
    expect(mapUpstream('ofm', '/planet/1/2/3.pbf', '')).toBe('https://tiles.openfreemap.org/planet/1/2/3.pbf')
    expect(mapUpstream('osm', '/1/2/3.png', '?v=1')).toBe('https://tile.openstreetmap.org/1/2/3.png?v=1')
    expect(mapUpstream('evil', '/x', '')).toBeNull()
    expect(mapUpstream('', '/x', '')).toBeNull()
    expect(mapUpstream('constructor', '/x', '')).toBeNull()
    for (const base of Object.values(MAP_SOURCES)) expect(base.startsWith('https://')).toBe(true)
  })

  it('rewrites upstream URLs in style documents to ck://map', () => {
    const style = JSON.stringify({ sources: { a: { url: 'https://tiles.openfreemap.org/planet' } }, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}' })
    const out = rewriteMapJson(style)
    expect(out).not.toContain('https://tiles.openfreemap.org')
    expect(JSON.parse(out)).toEqual({ sources: { a: { url: 'ck://map/ofm/planet' } }, glyphs: 'ck://map/ofm/fonts/{fontstack}' })
  })

  it('cache file is sharded by the hash of path + query', () => {
    const a = tileCacheFile('/c', 'ofm', '/1/2/3.pbf')
    expect(a.replaceAll('\\', '/')).toMatch(/^\/c\/ofm\/[0-9a-f]{2}\/[0-9a-f]{40}$/)
    expect(tileCacheFile('/c', 'ofm', '/1/2/3.pbf?x')).not.toBe(a)
  })

  it('offline never goes to the network; fresh cache is served, stale cache refetched online', () => {
    const now = 10 * TILE_TTL
    const plan = (cachedMtimeMs: number | null, offline: boolean) => mapPlan({ cachedMtimeMs, pinned: false, tile: true, now, offline })
    expect(plan(null, true)).toBe('none')
    expect(plan(now - 2 * TILE_TTL, true)).toBe('cache')
    expect(plan(now - 1000, false)).toBe('cache')
    expect(plan(now - 2 * TILE_TTL, false)).toBe('fetch')
    expect(plan(null, false)).toBe('fetch')
  })
})

describe('offline switch from Core events', () => {
  it('reads privacy.offline from settings.changed only', () => {
    expect(offlineFromCoreEvent('settings.changed', { key: 'privacy.offline', value: true })).toBe(true)
    expect(offlineFromCoreEvent('settings.changed', { key: 'privacy.offline', value: false })).toBe(false)
    expect(offlineFromCoreEvent('settings.changed', { key: 'privacy.offline', value: 'yes' })).toBe(false)
    expect(offlineFromCoreEvent('settings.changed', { key: 'grid.size', value: true })).toBeNull()
    expect(offlineFromCoreEvent('jobs.progress', { key: 'privacy.offline', value: true })).toBeNull()
    expect(offlineFromCoreEvent('settings.changed', null)).toBeNull()
  })
})

describe('child restart backoff', () => {
  it('doubles within a minute, caps at 10 s, forgets old crashes', () => {
    let history: number[] = []
    const delays: number[] = []
    for (let i = 0; i < 7; i++) {
      const r = nextRestart(history, 1000 * i)
      history = r.history
      delays.push(r.delay)
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000])
    expect(nextRestart(history, 1000 * 6 + 60_000)).toEqual({ history: [66_000], delay: 500 })
  })
})
