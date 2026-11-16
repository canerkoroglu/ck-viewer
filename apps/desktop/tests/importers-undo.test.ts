import { describe, expect, it } from 'vitest'
import { emptyRecord, parseRecord, serializeRecord } from '../src/core/importers/apply'

/** LIB-14: the applied-import record survives a restart (stored as JSON in import_runs.applied_json). */
describe('applied import record persistence', () => {
  it('round-trips every field, including the touched set', () => {
    const rec = emptyRecord()
    rec.prevUser.push({ id: 7, rating: 2, color_label: 'red', flag: null, title: 'T', caption: null })
    rec.addedTags.push([7, 3])
    rec.createdTags.push(3)
    rec.createdAlbums.push(9)
    rec.addedAlbumItems.push([9, 7])
    rec.createdFaces.push(11)
    rec.createdPeople.push(4)
    rec.touched.add(7).add(8)
    rec.stats.ratings = 1
    const back = parseRecord(serializeRecord(rec))
    expect(back).toEqual(rec)
    expect(back?.touched).toBeInstanceOf(Set)
  })

  it('treats a missing or unreadable record as nothing to undo', () => {
    expect(parseRecord(null)).toBeNull()
    expect(parseRecord('{"touched": [1')).toBeNull()
  })
})
