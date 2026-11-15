import { z } from 'zod'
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

/** Next photo after `from` (only unreviewed when filtered, wrapping to earlier unreviewed ones); -1 = nothing left. */
export function advanceIndex(ids: readonly number[], marks: Record<number, Mark>, from: number, onlyUnreviewed: boolean): number {
  const next = stepIndex(ids, marks, from, 1, onlyUnreviewed)
  return next < 0 && onlyUnreviewed ? firstUnreviewed(ids, marks, 0) : next
}

/** The next `n` indices after `from` in review order (pre-loaded while culling). */
export function upcomingIndices(ids: readonly number[], marks: Record<number, Mark>, from: number, onlyUnreviewed: boolean, n = 2): number[] {
  const out: number[] = []
  let i = from
  while (out.length < n) {
    i = stepIndex(ids, marks, i, 1, onlyUnreviewed)
    if (i < 0) break
    out.push(i)
  }
  return out
}

/** Command bound to a culling key; `prevent` = suppress the key's default action (U and Z keep theirs). */
export type CullCommand =
  | { kind: 'flag'; flag: Flag }
  | { kind: 'skip' }
  | { kind: 'back' }
  | { kind: 'unflag' }
  | { kind: 'rate'; rating: number }
  | { kind: 'zoom' }
  | { kind: 'first' }
  | { kind: 'last' }
  | { kind: 'open' }
  | { kind: 'escape' }

export function cullKey(key: string): { cmd: CullCommand; prevent: boolean } | null {
  const hit = (cmd: CullCommand, prevent = true) => ({ cmd, prevent })
  if (key === 'ArrowUp' || key === 'p' || key === 'P') return hit({ kind: 'flag', flag: 'pick' })
  if (key === 'ArrowDown' || key === 'x' || key === 'X') return hit({ kind: 'flag', flag: 'reject' })
  if (key === 'ArrowRight') return hit({ kind: 'skip' })
  if (key === 'ArrowLeft') return hit({ kind: 'back' })
  if (key === 'u' || key === 'U') return hit({ kind: 'unflag' }, false)
  if (/^[0-5]$/.test(key)) return hit({ kind: 'rate', rating: Number(key) })
  if (key === 'z' || key === 'Z') return hit({ kind: 'zoom' }, false)
  if (key === 'Home') return hit({ kind: 'first' })
  if (key === 'End') return hit({ kind: 'last' })
  if (key === 'Enter') return hit({ kind: 'open' })
  if (key === 'Escape') return hit({ kind: 'escape' })
  return null
}

export interface CullPrefs {
  autoAdvance: boolean
  onlyUnreviewed: boolean
}

const PrefsJson = z.object({
  autoAdvance: z.boolean().optional().catch(undefined),
  onlyUnreviewed: z.boolean().optional().catch(undefined)
})

/** Persisted culling preferences (auto-advance defaults on, only-unreviewed off); bad input → defaults. */
export function parseCullPrefs(raw: string | null): CullPrefs {
  let json: unknown = {}
  try {
    json = JSON.parse(raw ?? '{}')
  } catch {
    // Corrupt stored value: fall back to the defaults (rewritten on the next preference change).
  }
  const p = PrefsJson.safeParse(json)
  return { autoAdvance: !p.success || p.data.autoAdvance !== false, onlyUnreviewed: p.success && p.data.onlyUnreviewed === true }
}

/** Stable short key for a session source (FNV-1a over its JSON). */
export function sessionKey(source: unknown): string {
  const s = JSON.stringify(source)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return `${s.length}:${(h >>> 0).toString(36)}`
}
