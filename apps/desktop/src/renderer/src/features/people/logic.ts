/** Pure helpers for the people feature (no DOM, no RPC): formatting, pickers, selection, review and key bindings. */

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)

export type PickResult = { personId: number; name: string } | { name: string; personId?: undefined }

/** NamePicker options: matching people, plus "Create …" for the typed text unless a person has exactly that name. */
export function pickOptions(list: readonly { id: number; name: string }[], text: string): PickResult[] {
  const t = text.trim()
  const exact = list.some((p) => p.name.toLowerCase() === t.toLowerCase())
  return [...list.map((p) => ({ personId: p.id, name: p.name })), ...(t && !exact ? [{ name: t }] : [])]
}

/** Face selection after a click on index `i`: ⇧ adds the range from the anchor, otherwise toggles `i` and re-anchors. */
export function clickSelect(
  sel: ReadonlySet<number>,
  anchor: number | null,
  ids: readonly number[],
  i: number,
  shift: boolean
): { sel: Set<number>; anchor: number | null } {
  if (shift && anchor !== null) {
    const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)]
    return { sel: new Set([...sel, ...ids.slice(a, b + 1)]), anchor }
  }
  const n = new Set(sel)
  if (n.has(ids[i])) n.delete(ids[i])
  else n.add(ids[i])
  return { sel: n, anchor: i }
}

/** Drop selected ids that are no longer listed (same set back when nothing left). */
export function pruneSelection(sel: ReadonlySet<number>, ids: readonly number[]): ReadonlySet<number> {
  const listed = new Set(ids)
  const kept = [...sel].filter((id) => listed.has(id))
  return kept.length === sel.size ? sel : new Set(kept)
}

/** Person to review next: the preferred one when it is still queued, else the first. */
export function pickPerson(queue: readonly { personId: number }[], prefer: number | null): number | null {
  return (queue.find((x) => x.personId === prefer) ?? queue[0])?.personId ?? null
}

/**
 * Review step after deciding on face `idx`: removed faces leave the list (the index stays, clamped), skipped ones
 * move on. `done` = nothing left for this person, go to the next one.
 */
export function reviewStep<T>(faces: readonly T[], idx: number, removed: boolean): { faces: readonly T[]; idx: number; done: boolean } {
  if (removed) {
    const rest = faces.filter((_, i) => i !== idx)
    return { faces: rest, idx: Math.min(idx, rest.length - 1), done: !rest.length }
  }
  return idx + 1 < faces.length ? { faces, idx: idx + 1, done: false } : { faces, idx, done: true }
}

/** The parts of a key event the review / culling key maps read (no DOM types: this module is tested in node). */
export interface Keyish {
  key: string
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
}

export type ReviewKey = 'acceptAll' | 'accept' | 'reject' | 'skip' | 'next' | 'prev'

/** Review shortcuts: Y accept (⇧Y all ≥ threshold), N reject, S skip, ←/→ browse. */
export function reviewKey(e: Keyish): ReviewKey | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  const k = e.key.toLowerCase()
  if (k === 'y') return e.shiftKey ? 'acceptAll' : 'accept'
  if (k === 'n') return 'reject'
  if (k === 's') return 'skip'
  if (e.key === 'ArrowRight') return 'next'
  if (e.key === 'ArrowLeft') return 'prev'
  return null
}

/** Focus-check shortcuts: a row step (arrows ±1, Page ±5) or `'open'` (Enter / Space opens the viewer). */
export function cullingKey(e: Keyish): number | 'open' | null {
  if (e.metaKey || e.ctrlKey) return null
  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return 1
    case 'ArrowLeft':
    case 'ArrowUp':
      return -1
    case 'PageDown':
      return 5
    case 'PageUp':
      return -5
    case 'Enter':
    case ' ':
      return 'open'
    default:
      return null
  }
}

/**
 * Search-box suggestion for the last token: `person:"Ann` / `-person:Ann` complete a person filter, plain text of
 * 2+ characters suggests one. `null` = nothing to look up.
 */
export function personToken(text: string): { query: string; insert: (name: string) => string } | null {
  const token = text.split(/\s+/).pop() ?? ''
  const m = /^-?person:"?([^"]*)$/i.exec(token)
  const query = m ? m[1] : token
  if (!m && query.length < 2) return null
  const neg = token.startsWith('-') ? '-' : ''
  return { query, insert: (name) => `${neg}person:"${name.replace(/"/g, '')}"` }
}
