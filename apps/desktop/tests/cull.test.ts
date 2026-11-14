import { describe, expect, it } from 'vitest'
import {
  EMPTY_CULL,
  cullProgress,
  cullReducer,
  firstUnreviewed,
  idsWith,
  sessionKey,
  stepIndex,
  type CullAction,
  type CullState
} from '../src/renderer/src/features/cull/logic'

/** Culling session reducer: progress, review filter navigation, undo sync through observed flags. */

const run = (actions: CullAction[], s: CullState = EMPTY_CULL) => actions.reduce(cullReducer, s)

describe('culling progress', () => {
  const ids = [10, 11, 12, 13, 14]

  it('counts picks, rejects and skips as reviewed', () => {
    const s = run([
      { type: 'flag', id: 10, flag: 'pick' },
      { type: 'flag', id: 11, flag: 'reject' },
      { type: 'skip', id: 12 },
      { type: 'skip', id: 10 }
    ])
    expect(cullProgress(ids, s.marks)).toEqual({ total: 5, reviewed: 3, picks: 1, rejects: 1, skipped: 1 })
    expect(idsWith(ids, s.marks, 'pick')).toEqual([10])
    // Marks outside the list (another query) don't count.
    expect(cullProgress([12, 13], s.marks).reviewed).toBe(1)
  })

  it('steps through all or only unreviewed photos', () => {
    const s = run([
      { type: 'flag', id: 11, flag: 'pick' },
      { type: 'skip', id: 12 }
    ])
    expect(stepIndex(ids, s.marks, 0, 1, false)).toBe(1)
    expect(stepIndex(ids, s.marks, 0, 1, true)).toBe(3)
    expect(stepIndex(ids, s.marks, 3, -1, true)).toBe(0)
    expect(stepIndex(ids, s.marks, 4, 1, false)).toBe(-1)
    expect(firstUnreviewed(ids, s.marks, 4)).toBe(4)
    expect(firstUnreviewed([11, 12], s.marks)).toBe(-1)
  })

  it('ignores stale tiles until the written flag is seen, then follows undo', () => {
    let s = run([{ type: 'flag', id: 10, flag: 'pick' }])
    s = cullReducer(s, { type: 'observe', id: 10, flag: null }) // tile from before the write
    expect(s.marks[10]).toBe('pick')
    s = cullReducer(s, { type: 'observe', id: 10, flag: 'pick' })
    expect(s.pending).toEqual({})
    s = cullReducer(s, { type: 'observe', id: 10, flag: null }) // Cmd+Z
    expect(s.marks[10]).toBeUndefined()
    expect(cullProgress(ids, s.marks).reviewed).toBe(0)
  })

  it('updates marks when the flag changes elsewhere and keeps skips on unflag', () => {
    let s = run([
      { type: 'flag', id: 11, flag: 'reject' },
      { type: 'observe', id: 11, flag: 'reject' },
      { type: 'skip', id: 12 },
      { type: 'observe', id: 12, flag: null }
    ])
    s = cullReducer(s, { type: 'observe', id: 11, flag: 'pick' })
    expect(s.marks[11]).toBe('pick')
    s = cullReducer(s, { type: 'observe', id: 12, flag: null })
    expect(s.marks[12]).toBe('skip')
    s = cullReducer(s, { type: 'observe', id: 12, flag: 'reject' })
    expect(s.marks[12]).toBe('reject')
  })

  it('unmark expects the cleared flag, reset empties the session', () => {
    let s = run([
      { type: 'flag', id: 13, flag: 'pick' },
      { type: 'observe', id: 13, flag: 'pick' },
      { type: 'unmark', id: 13 }
    ])
    expect(s.marks[13]).toBeUndefined()
    expect(s.pending[13]).toBeNull()
    s = cullReducer(s, { type: 'observe', id: 13, flag: 'pick' })
    expect(s.marks[13]).toBeUndefined()
    s = cullReducer(s, { type: 'observe', id: 13, flag: null })
    expect(s.pending).toEqual({})
    expect(cullReducer(s, { type: 'reset' })).toBe(EMPTY_CULL)
  })

  it('keys sessions by source', () => {
    expect(sessionKey({ kind: 'ids', ids: [1, 2] })).toBe(sessionKey({ kind: 'ids', ids: [1, 2] }))
    expect(sessionKey({ kind: 'ids', ids: [1, 2] })).not.toBe(sessionKey({ kind: 'ids', ids: [2, 1] }))
  })
})
