import { describe, expect, it } from 'vitest'
import type { MapItemDTO } from '@shared/contract/geo'
import {
  WORLD,
  abbreviate,
  bboxOf,
  circleSize,
  focusOf,
  isTinyDrag,
  markerClick,
  markerKey,
  stripRule,
  viewBounds,
  wrapLon
} from '../src/renderer/src/features/map/mapModel'
import { parsePhotoDrag, readPhotoDrag } from '../src/renderer/src/lib/photoDrag'

const item = (over: Partial<MapItemDTO>): MapItemDTO => ({
  clusterId: null,
  photoId: 7,
  count: 1,
  lat: 41.9,
  lon: 12.5,
  tv: 3,
  expandZoom: null,
  ...over
})

describe('map model', () => {
  it('reads the "Show on Map" focus from nav params', () => {
    expect(focusOf({ focus: { lat: 1, lon: 2, zoom: 15 }, photoId: 9 })).toEqual({ lat: 1, lon: 2, zoom: 15, photoId: 9 })
    expect(focusOf({ focus: { lat: 1, lon: 2 } })).toEqual({ lat: 1, lon: 2, zoom: 14, photoId: null })
    expect(focusOf({ focus: { lat: '1', lon: 2 } })).toBeNull()
    expect(focusOf(undefined)).toBeNull()
  })

  it('abbreviates counts and sizes count circles', () => {
    expect(abbreviate(999)).toBe('999')
    expect(abbreviate(1250)).toBe('1.3k')
    expect(abbreviate(12500)).toBe('13k')
    expect(circleSize(1)).toBe(12)
    expect(circleSize(10)).toBe(33)
  })

  it('keys markers by kind, cluster/photo, position and thumbnail version', () => {
    expect(markerKey(item({}), true)).toBe('t:p7:41.9,12.5:3')
    expect(markerKey(item({ clusterId: 4, count: 12 }), false)).toBe('c:c4:12:41.9,12.5:3')
    // A photo whose location was edited gets a new marker at its new position.
    expect(markerKey(item({ lat: 48.1 }), true)).not.toBe(markerKey(item({}), true))
  })

  it('wraps longitudes and clamps the view to the poles', () => {
    expect(wrapLon(190)).toBe(-170)
    expect(wrapLon(-190)).toBe(170)
    expect(wrapLon(12)).toBe(12)
    expect(viewBounds(1, { west: 0, south: 0, east: 1, north: 1 })).toBe(WORLD)
    expect(viewBounds(5, { west: -10, south: -95, east: 10, north: 95 })).toEqual({ west: -10, south: -90, east: 10, north: 90 })
  })

  it('decides what a marker click does', () => {
    expect(markerClick(item({ clusterId: 1, count: 5, expandZoom: 8 }), 4)).toEqual({ kind: 'expand', zoom: 8.3 })
    expect(markerClick(item({ clusterId: 1, count: 5, expandZoom: 19 }), 4)).toEqual({ kind: 'expand', zoom: 19 })
    expect(markerClick(item({ clusterId: 1, count: 5, expandZoom: 20 }), 4)).toEqual({
      kind: 'area',
      bbox: { west: expect.closeTo(12.4992), south: expect.closeTo(41.8992), east: expect.closeTo(12.5008), north: expect.closeTo(41.9008) }
    })
    expect(markerClick(item({}), 4)).toEqual({ kind: 'open' })
  })

  it('normalises drag rectangles and corners', () => {
    expect(isTinyDrag({ x0: 0, y0: 0, x1: 5, y1: 50 })).toBe(true)
    expect(isTinyDrag({ x0: 0, y0: 0, x1: 6, y1: -6 })).toBe(false)
    expect(bboxOf({ lng: 5, lat: -1 }, { lng: -3, lat: 2 })).toEqual({ west: -3, east: 5, south: -1, north: 2 })
  })

  it('parses photo drag payloads defensively', () => {
    expect(parsePhotoDrag('[1,"x",2]')).toEqual([1, 2])
    expect(parsePhotoDrag('{"a":1}')).toEqual([])
    expect(parsePhotoDrag('not json')).toEqual([])
    expect(readPhotoDrag({ getData: () => '' })).toEqual([])
    expect(readPhotoDrag({ getData: (t) => (t === 'application/x-ck-photos' ? '[3]' : '') })).toEqual([3])
  })

  it('builds the strip rule for "Show in Grid"', () => {
    expect(stripRule('nogps', WORLD)).toEqual({ field: 'has_gps', cmp: '=', value: false })
    expect(stripRule('area', WORLD)).toEqual({ field: 'has_gps', cmp: '=', value: true })
    expect(stripRule('area', { west: 170, south: 0, east: 190, north: 10 })).toEqual({ field: 'bbox', cmp: 'in', value: [0, 170, 10, -170] })
  })
})
