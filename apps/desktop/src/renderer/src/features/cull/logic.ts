import type { Flag } from '@shared/types'

/**
 * Pick/reject culling session state (pure). A photo is "reviewed" once picked, rejected or skipped in this
 * session. Flags written by the session are expected back from Core; flag changes observed later (Cmd+Z undo,
 * edits elsewhere) update the marks: an undone pick/reject is unreviewed again.
 */

export type Mark = 'pick' | 'reject' | 'skip'

export interface CullState {
  marks: Record<number, Mark>
  /** Flag written by this session, not yet seen back in a tile. */
  pending: Record<number, Flag | null>
  /** Last flag seen for marked photos. */
  seen: Record<number, Flag | null>
}

export type CullAction =
  | { type: 'flag'; id: number; flag: Flag }
  | { type: 'skip'; id: number }
  | { type: 'unmark'; id: number }
  /** A tile showed this flag for the photo. */
  | { type: 'observe'; id: number; flag: Flag | null }
  | { type: 'reset' }

export const EMPTY_CULL: CullState = { marks: {}, pending: {}, seen: {} }

function without<T>(r: Record<number, T>, id: number): Record<number, T> {
  if (!(id in r)) return r
  const next = { ...r }
  delete next[id]
  return next
}

export function cullReducer(s: CullState, a: CullAction): CullState {
  switch (a.type) {
    case 'reset':
      return EMPTY_CULL
    case 'flag':
      return { marks: { ...s.marks, [a.id]: a.flag }, pending: { ...s.pending, [a.id]: a.flag }, seen: s.seen }
    case 'skip':
      return s.marks[a.id] ? s : { ...s, marks: { ...s.marks, [a.id]: 'skip' } }
    case 'unmark':
      return { marks: without(s.marks, a.id), pending: s.marks[a.id] === 'skip' ? s.pending : { ...s.pending, [a.id]: null }, seen: s.seen }
    case 'observe': {
      if (a.id in s.pending) {
        // Stale tile from before our write: wait for the flag we wrote.
        if (s.pending[a.id] !== a.flag) return s
        return { ...s, pending: without(s.pending, a.id), seen: { ...s.seen, [a.id]: a.flag } }
      }
      const mark = s.marks[a.id]
      if (!mark) return s
      if (!(a.id in s.seen)) return { ...s, seen: { ...s.seen, [a.id]: a.flag } }
      if (s.seen[a.id] === a.flag) return s
      const seen = { ...s.seen, [a.id]: a.flag }
      if (a.flag === null) return mark === 'skip' ? { ...s, seen } : { ...s, marks: without(s.marks, a.id), seen }
      return { ...s, marks: { ...s.marks, [a.id]: a.flag }, seen }
    }
  }
}

export interface CullProgress {
  total: number
  reviewed: number
  picks: number
  rejects: number
  skipped: number
}

export function cullProgress(ids: readonly number[], marks: Record<number, Mark>): CullProgress {
  const p: CullProgress = { total: ids.length, reviewed: 0, picks: 0, rejects: 0, skipped: 0 }
  for (const id of ids) {
    const m = marks[id]
    if (!m) continue
    p.reviewed++
    if (m === 'pick') p.picks++
    else if (m === 'reject') p.rejects++
    else p.skipped++
  }
  return p
}

/** Next index from `from` in `dir` (skipping reviewed photos when `onlyUnreviewed`); -1 when none. */
export function stepIndex(ids: readonly number[], marks: Record<number, Mark>, from: number, dir: 1 | -1, onlyUnreviewed: boolean): number {
  for (let i = from + dir; i >= 0 && i < ids.length; i += dir) if (!onlyUnreviewed || !marks[ids[i]]) return i
  return -1
}

/** First unreviewed index at or after `from`, wrapping around; -1 when everything is reviewed. */
export function firstUnreviewed(ids: readonly number[], marks: Record<number, Mark>, from = 0): number {
  for (let k = 0; k < ids.length; k++) {
    const i = (from + k) % ids.length
    if (!marks[ids[i]]) return i
  }
  return -1
}

export function idsWith(ids: readonly number[], marks: Record<number, Mark>, mark: Mark): number[] {
  return ids.filter((id) => marks[id] === mark)
}

/** Stable short key for a session source (FNV-1a over its JSON). */
export function sessionKey(source: unknown): string {
  const s = JSON.stringify(source)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return `${s.length}:${(h >>> 0).toString(36)}`
}
