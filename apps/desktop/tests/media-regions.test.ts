import { describe, expect, it } from 'vitest'
import type { Tags } from 'exiftool-vendored'
import { normalise } from '../src/media/metadata'

/** ExifTool output is untyped JSON at runtime: round-trip test data so shapes outside `Tags` can be fed in. */
const tags = (raw: object): Tags => JSON.parse(JSON.stringify(raw))
const regions = (raw: object) => normalise(tags(raw), null, 'test').regions

describe('XMP face regions', () => {
  it('MWG: centre-based normalised areas become top-left boxes', () => {
    const t = {
      RegionInfo: {
        AppliedToDimensions: { W: 4000, H: 3000, Unit: 'pixel' },
        RegionList: [
          { Name: 'Ada', Type: 'Face', Area: { X: 0.5, Y: 0.5, W: 0.2, H: 0.4, Unit: 'normalized' } },
          { Name: 'Pet', Type: 'Pet', Area: { X: 0.5, Y: 0.5, W: 0.2, H: 0.2, Unit: 'normalized' } },
          { Name: 'Px', Type: 'Face', Area: { X: 10, Y: 10, W: 5, H: 5, Unit: 'pixel' } },
          { Name: 'No area', Type: 'Face' },
          { Name: 'Tiny', Area: { X: 0.5, Y: 0.5, W: 0.001, H: 0.001 } }
        ]
      }
    }
    const r = regions(t)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ name: 'Ada', source: 'mwg', appliedW: 4000, appliedH: 3000 })
    expect(r[0].x).toBeCloseTo(0.4)
    expect(r[0].y).toBeCloseTo(0.3)
    expect(r[0].w).toBeCloseTo(0.2)
    expect(r[0].h).toBeCloseTo(0.4)
  })

  it('MWG: string coordinates are accepted and boxes are clamped', () => {
    const r = regions({ RegionInfo: { RegionList: [{ Name: 'Edge', Area: { X: '0.05', Y: '0.5', W: '0.2', H: '0.2' } }] } })
    expect(r).toHaveLength(1)
    expect(r[0].x).toBe(0)
    expect(r[0].w).toBeCloseTo(0.2)
    expect(r[0]).toMatchObject({ appliedW: null, appliedH: null })
  })

  it('Microsoft Photo: "x, y, w, h" top-left rectangles', () => {
    const r = regions({ RegionInfoMP: { Regions: [{ PersonDisplayName: 'Bob', Rectangle: '0.1, 0.2, 0.3, 0.4' }, { Rectangle: '1, 2' }] } })
    expect(r).toEqual([{ name: 'Bob', x: 0.1, y: 0.2, w: 0.3, h: 0.4, source: 'mp', appliedW: null, appliedH: null }])
  })

  it('ACDSee: ALGArea, else DLYArea', () => {
    const t = {
      RegionInfoACDSee: {
        AppliedToDimensions: { W: 640, H: 480 },
        RegionList: [
          { Name: 'Cy', ALGArea: { X: 0.5, Y: 0.5, W: 0.2, H: 0.2 } },
          { Name: 'Di', DLYArea: { X: 0.25, Y: 0.25, W: 0.1, H: 0.1 } },
          { Name: 'None' }
        ]
      }
    }
    const r = regions(t)
    expect(r.map((x) => [x.name, x.source, x.appliedW])).toEqual([
      ['Cy', 'acdsee', 640],
      ['Di', 'acdsee', 640]
    ])
    expect(r[1].x).toBeCloseTo(0.2)
  })

  it('malformed structures are ignored instead of failing the whole record', () => {
    const t = {
      RegionInfo: { RegionList: 'not a list', AppliedToDimensions: 'weird' },
      RegionInfoMP: { Regions: [null, 7, { Rectangle: '0.1,0.1,0.2,0.2' }] },
      RegionInfoACDSee: 'garbage'
    }
    const rec = normalise(tags(t), null, 'test')
    expect(rec.regions).toEqual([{ name: null, x: 0.1, y: 0.1, w: 0.2, h: 0.2, source: 'mp', appliedW: null, appliedH: null }])
    expect(rec.raw.RegionInfo).toBe('(regions)')
  })

  it('sidecar regions win over embedded ones', () => {
    const embedded = { RegionInfo: { RegionList: [{ Name: 'Old', Area: { X: 0.5, Y: 0.5, W: 0.2, H: 0.2 } }] } }
    const sidecar = { RegionInfo: { RegionList: [{ Name: 'New', Area: { X: 0.5, Y: 0.5, W: 0.2, H: 0.2 } }] } }
    expect(normalise(tags(embedded), tags(sidecar), 'test').regions.map((r) => r.name)).toEqual(['New'])
  })
})
