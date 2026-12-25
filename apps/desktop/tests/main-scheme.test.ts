import { describe, expect, it } from 'vitest'
import { normalize, sep } from 'node:path'
import { APP_ORIGIN, appAssetPath, appMime, appUrlMatcher, parseCkUrl, parseRange, pendingStatus, pickThumb, rendererRequestAllowed } from '../src/main/scheme'

const ck = (s: string) => parseCkUrl(new URL(s))

describe('ck:// URL validation', () => {
  it('accepts numeric ids for every photo host', () => {
    expect(ck('ck://original/42')).toEqual({ host: 'original', id: 42 })
    expect(ck('ck://preview/7')).toEqual({ host: 'preview', id: 7 })
    expect(ck('ck://full/7')).toEqual({ host: 'full', id: 7 })
    expect(ck('ck://media/9')).toEqual({ host: 'media', id: 9 })
    expect(ck('ck://live/9')).toEqual({ host: 'live', id: 9 })
  })

  it.each([
    'ck://original/abc',
    'ck://original/-1',
    'ck://original/1.5',
    'ck://original/0x10',
    'ck://original/1e3',
    'ck://original/',
    'ck://original/%31',
    'ck://preview/1234567890123',
    'ck://thumb/abc/320',
    'ck://face/x',
    'ck://region/abc?x=0&y=0&w=1&h=1',
    'ck://media/..',
    'ck://unknown/1',
    'ck://constructor/1'
  ])('rejects %s (404)', (url) => {
    expect(ck(url)).toBeNull()
  })

  it('thumb: default tier 320, only known tiers', () => {
    expect(ck('ck://thumb/5')).toEqual({ host: 'thumb', id: 5, tier: 320 })
    expect(ck('ck://thumb/5/0')).toEqual({ host: 'thumb', id: 5, tier: 0 })
    expect(ck('ck://thumb/5/1024')).toEqual({ host: 'thumb', id: 5, tier: 1024 })
    expect(ck('ck://thumb/5/500')).toBeNull()
    expect(ck('ck://thumb/5/big')).toBeNull()
  })

  it('face: size from ?s (default 192)', () => {
    expect(ck('ck://face/3')).toEqual({ host: 'face', faceId: 3, size: 192 })
    expect(ck('ck://face/3?s=96')).toEqual({ host: 'face', faceId: 3, size: 96 })
  })

  it('region: box must be finite and within 0–1', () => {
    expect(ck('ck://region/4?x=0.1&y=0.2&w=0.3&h=0.4&s=128')).toEqual({ host: 'region', id: 4, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, size: 128 })
    expect(ck('ck://region/4?x=0&y=0&w=1&h=1')).toMatchObject({ size: 256 })
    expect(ck('ck://region/4?x=0&y=0&w=1.5&h=1')).toBeNull()
    expect(ck('ck://region/4?x=-0.1&y=0&w=1&h=1')).toBeNull()
    expect(ck('ck://region/4?x=a&y=0&w=1&h=1')).toBeNull()
    expect(ck('ck://region/4?x=Infinity&y=0&w=1&h=1')).toBeNull()
  })

  it('map: source + remaining path + query, no id check', () => {
    expect(ck('ck://map/ofm/styles/liberty?x=1')).toEqual({ host: 'map', source: 'ofm', path: '/styles/liberty', search: '?x=1' })
    expect(ck('ck://map/')).toEqual({ host: 'map', source: '', path: '/', search: '' })
  })
})

describe('thumbnail choice', () => {
  const rows = [{ tier: 160 }, { tier: 640 }, { tier: 1024 }]
  it('exact, else next larger, else largest for small tiers only', () => {
    expect(pickThumb(rows, 640)).toEqual({ tier: 640 })
    expect(pickThumb(rows, 320)).toEqual({ tier: 640 })
    expect(pickThumb([{ tier: 0 }, { tier: 160 }], 320)).toEqual({ tier: 160 })
    expect(pickThumb([{ tier: 160 }], 640)).toBeUndefined()
    expect(pickThumb([], 160)).toBeUndefined()
  })
})

describe('Range parsing', () => {
  const size = 1000
  it('no or unsupported header serves the whole file', () => {
    expect(parseRange(null, size)).toBeNull()
    expect(parseRange('', size)).toBeNull()
    expect(parseRange('items=0-10', size)).toBeNull()
  })
  it('closed, open-ended and suffix ranges', () => {
    expect(parseRange('bytes=0-99', size)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=900-', size)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-100', size)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=0-0', size)).toEqual({ start: 0, end: 0 })
  })
  it('clamps past-the-end and over-long suffix ranges', () => {
    expect(parseRange('bytes=500-5000', size)).toEqual({ start: 500, end: 999 })
    expect(parseRange('bytes=-5000', size)).toEqual({ start: 0, end: 999 })
  })
  it('start at/after EOF is unsatisfiable (416)', () => {
    expect(parseRange('bytes=1000-', size)).toBe('unsatisfiable')
    expect(parseRange('bytes=2000-3000', size)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', size)).toBe('unsatisfiable')
    expect(parseRange('bytes=-', size)).toBe('unsatisfiable')
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable')
  })
  it('last-pos before first-pos is invalid and ignored', () => {
    expect(parseRange('bytes=500-100', size)).toBeNull()
  })
  it('only the first range of a multi-range request is honoured', () => {
    expect(parseRange('bytes=0-9, 20-29', size)).toEqual({ start: 0, end: 9 })
  })
})

describe('pending proxy status', () => {
  it('maps proxy states to HTTP codes', () => {
    expect(pendingStatus('queued')).toBe(202)
    expect(pendingStatus('running')).toBe(202)
    expect(pendingStatus('unsupported')).toBe(415)
    expect(pendingStatus('failed')).toBe(500)
  })
})

describe('app:// assets', () => {
  const root = normalize(`/bundle/renderer${sep}`)
  it('maps / to index.html and confines paths to the bundle', () => {
    expect(appAssetPath(root, '/')).toBe(`${root}index.html`)
    expect(appAssetPath(root, '/assets/app.js')).toBe(`${root}assets${sep}app.js`)
    expect(appAssetPath(root, '/../secrets.txt')).toBeNull()
    expect(appAssetPath(root, '/%2e%2e/%2e%2e/etc/passwd')).toBeNull()
    expect(appAssetPath(root, '/%E0%A4%A')).toBeNull()
  })
  it('MIME by extension', () => {
    expect(appMime('/x/index.html')).toBe('text/html; charset=utf-8')
    expect(appMime('/x/a.wasm')).toBe('application/wasm')
    expect(appMime('/x/blob.bin')).toBe('application/octet-stream')
  })
})

describe('app origin and renderer request policy', () => {
  it('packaged: only app://ckviewer/ frames belong to the app', () => {
    const isApp = appUrlMatcher(undefined)
    expect(isApp(`${APP_ORIGIN}/index.html`)).toBe(true)
    expect(isApp('app://other/index.html')).toBe(false)
    expect(isApp('https://ckviewer.example/')).toBe(false)
    expect(isApp('file:///Applications/CK.app/index.html')).toBe(false)
  })
  it('dev: the Vite server is the app', () => {
    const isApp = appUrlMatcher('http://localhost:5173')
    expect(isApp('http://localhost:5173/index.html')).toBe(true)
    expect(isApp(`${APP_ORIGIN}/index.html`)).toBe(false)
  })
  it('renderer may load only local schemes (and the dev server + its socket)', () => {
    for (const u of ['ck://thumb/1/320', 'app://ckviewer/a.js', 'data:image/png;base64,AA', 'blob:app://ckviewer/x', 'devtools://devtools/x'])
      expect(rendererRequestAllowed(u, undefined)).toBe(true)
    expect(rendererRequestAllowed('https://tiles.openfreemap.org/x', undefined)).toBe(false)
    expect(rendererRequestAllowed('http://localhost:5173/src/main.tsx', undefined)).toBe(false)
    expect(rendererRequestAllowed('http://localhost:5173/src/main.tsx', 'http://localhost:5173')).toBe(true)
    expect(rendererRequestAllowed('ws://localhost:5173/', 'http://localhost:5173')).toBe(true)
    expect(rendererRequestAllowed('https://example.com/', 'http://localhost:5173')).toBe(false)
  })
})
