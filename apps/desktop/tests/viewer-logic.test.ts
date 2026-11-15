import { describe, expect, it } from 'vitest'
import {
  centeredPan,
  fillScale,
  inside,
  loupeBackground,
  nextBackground,
  parseBackground,
  parseInfoMode,
  parseLoupeZoom,
  rawBadge,
  stepLoupeZoom,
  viewerGeometry,
  wheelZoom
} from '../src/renderer/src/components/viewer/logic'
import { videoKeyCommand, viewerKeyCommand, type ViewerKey } from '../src/renderer/src/components/viewer/keys'
import { stepCounter } from '../src/renderer/src/features/viewer/logic'

const key = (k: string, mods: Partial<ViewerKey> = {}): ViewerKey => ({
  key: k,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
  capsLock: false,
  ...mods
})
const still = { isVideo: false, autoAdvance: false, isMac: true }

describe('viewer prefs', () => {
  it('parses stored values and rejects junk', () => {
    expect(parseInfoMode('exif')).toBe('exif')
    expect(parseInfoMode('full')).toBeNull()
    expect(parseBackground('checker')).toBe('checker')
    expect(parseBackground('white')).toBeNull()
    expect(parseLoupeZoom('2.5')).toBe(2.5)
    expect(parseLoupeZoom('5')).toBeNull()
    expect(parseLoupeZoom('x')).toBeNull()
  })

  it('cycles backgrounds both ways', () => {
    expect(nextBackground('black', 1)).toBe('dark')
    expect(nextBackground('black', -1)).toBe('checker')
    expect(nextBackground('checker', 1)).toBe('black')
  })

  it('steps the loupe in 50 % increments within 100–400 %', () => {
    expect(stepLoupeZoom(2, -100)).toBe(2.5)
    expect(stepLoupeZoom(2, 100)).toBe(1.5)
    expect(stepLoupeZoom(4, -1)).toBe(4)
    expect(stepLoupeZoom(1, 1)).toBe(1)
  })
})

describe('viewer geometry', () => {
  const box = { w: 1000, h: 500 }

  it('fits without upscaling and centres the image', () => {
    const g = viewerGeometry({ w: 2000, h: 1000 }, { w: 1, h: 1 }, 0, box, 'fit', { x: 0, y: 0 })
    expect(g.fitScale).toBe(0.5)
    expect(g.rect).toEqual({ x: 0, y: 0, w: 1000, h: 500 })
    const small = viewerGeometry({ w: 100, h: 50 }, { w: 1, h: 1 }, 0, box, 'fit', { x: 0, y: 0 })
    expect(small.scale).toBe(1)
    expect(small.rect).toEqual({ x: 450, y: 225, w: 100, h: 50 })
  })

  it('swaps the natural size when rotated, but not the catalog fallback', () => {
    const g = viewerGeometry({ w: 2000, h: 1000 }, { w: 1, h: 1 }, 90, box, 1, { x: 10, y: -5 })
    expect([g.nw, g.nh, g.rotated]).toEqual([1000, 2000, true])
    expect(g.rect).toEqual({ x: 10, y: -755, w: 1000, h: 2000 })
    const f = viewerGeometry(null, { w: 300, h: 200 }, 90, box, 'fit', { x: 0, y: 0 })
    expect([f.nw, f.nh]).toEqual([300, 200])
  })

  it('keeps the point under the cursor fixed while wheel-zooming', () => {
    const scale = 0.5
    const pan = { x: 20, y: 10 }
    const cursor = { x: 700, y: 100 }
    const r = wheelZoom(scale, -200, cursor, box, pan)
    expect(r.zoom).toBeGreaterThan(scale)
    // Image point under the cursor, relative to the image centre, before and after.
    const before = (cursor.x - box.w / 2 - pan.x) / scale
    const after = (cursor.x - box.w / 2 - r.pan.x) / r.zoom
    expect(after).toBeCloseTo(before, 9)
    expect(wheelZoom(10, -1e4, cursor, box, pan).zoom).toBe(16)
    expect(wheelZoom(0.1, 1e4, cursor, box, pan).zoom).toBe(0.05)
  })

  it('zooms around the centre and computes fill', () => {
    expect(centeredPan({ x: 10, y: -4 }, 0.5, 1)).toEqual({ x: 20, y: -8 })
    expect(fillScale(box, 2000, 2000)).toBe(0.5)
  })

  it('places the loupe background under the mouse', () => {
    const rect = { x: 100, y: 50, w: 400, h: 200 }
    expect(inside({ x: 100, y: 250 }, rect)).toBe(true)
    expect(inside({ x: 99, y: 100 }, rect)).toBe(false)
    // Mouse at the image centre: the natural centre pixel sits at the loupe centre.
    expect(loupeBackground({ x: 300, y: 150 }, rect, 4000, 2000, 2, 120)).toEqual({ size: '8000px 4000px', position: '-3880px -1880px' })
  })
})

describe('raw badge', () => {
  it('tells full decodes from embedded previews', () => {
    expect(rawBadge(null)).toBeNull()
    expect(rawBadge({ mt: 'image', fullRes: 'full', fullCapped: false })).toBeNull()
    expect(rawBadge({ mt: 'raw', fullRes: 'full', fullCapped: true })?.label).toBe('RAW — full decode (capped)')
    expect(rawBadge({ mt: 'raw', fullRes: 'preview', fullCapped: false })?.label).toBe('RAW — embedded preview')
  })
})

describe('viewer keys', () => {
  it('maps navigation, view and loupe keys', () => {
    expect(viewerKeyCommand(key('ArrowRight'), still)).toBe('next')
    expect(viewerKeyCommand(key('ArrowUp'), still)).toBe('prev')
    expect(viewerKeyCommand(key('Home'), still)).toBe('first')
    expect(viewerKeyCommand(key('Escape'), still)).toBe('close')
    expect(viewerKeyCommand(key('Tab'), still)).toBe('info')
    expect(viewerKeyCommand(key('Z', { capsLock: true }), still)).toBe('toggle-zoom')
    expect(viewerKeyCommand(key('R', { shiftKey: true }), still)).toBe('rotate-ccw')
    expect(viewerKeyCommand(key('r'), still)).toBe('rotate-cw')
    expect(viewerKeyCommand(key('B', { shiftKey: true }), still)).toBe('bg-prev')
    expect(viewerKeyCommand(key('f'), still)).toBe('strip')
    expect(viewerKeyCommand(key('F', { shiftKey: true }), still)).toBeNull()
    expect(viewerKeyCommand(key('l'), still)).toBe('loupe-hold')
    expect(viewerKeyCommand(key('l', { repeat: true }), still)).toBeNull()
    expect(viewerKeyCommand(key('L', { shiftKey: true }), still)).toBe('loupe-toggle')
    expect(viewerKeyCommand(key('l'), { ...still, isVideo: true })).toBeNull()
  })

  it('leaves modified keys to menus except Mod+0', () => {
    expect(viewerKeyCommand(key('0', { metaKey: true }), still)).toBe('fit')
    expect(viewerKeyCommand(key('ArrowRight', { metaKey: true }), still)).toBeNull()
    expect(viewerKeyCommand(key('ArrowRight', { altKey: true }), still)).toBeNull()
    expect(viewerKeyCommand(key('F11'), still)).toBe('fullscreen')
    expect(viewerKeyCommand(key('F11'), { ...still, isMac: false })).toBeNull()
  })

  it('auto-advances after culling keys only when enabled or Caps Lock is on', () => {
    expect(viewerKeyCommand(key('3'), still)).toBeNull()
    expect(viewerKeyCommand(key('3'), { ...still, autoAdvance: true })).toBe('advance')
    expect(viewerKeyCommand(key('P', { capsLock: true }), still)).toBe('advance')
    expect(viewerKeyCommand(key('x'), still)).toBeNull()
  })

  it('maps the video shuttle', () => {
    expect(videoKeyCommand(key('J'))).toBe('j')
    expect(videoKeyCommand(key(','))).toBe('frame-back')
    expect(videoKeyCommand(key('.'))).toBe('frame-forward')
    expect(videoKeyCommand(key('.', { metaKey: true }))).toBeNull()
    expect(videoKeyCommand(key('a'))).toBeNull()
  })
})

describe('step counter', () => {
  it('labels the position in the view or the selection', () => {
    expect(stepCounter({ active: false, ordinal: 0, count: 1 }, 40, 980)).toBe('41 / 980')
    expect(stepCounter({ active: true, ordinal: 3, count: 12 }, 40, 980)).toBe('3 / 12 selected')
    expect(stepCounter({ active: true, ordinal: 0, count: 12 }, 40, 980)).toBe('12 selected')
  })
})
