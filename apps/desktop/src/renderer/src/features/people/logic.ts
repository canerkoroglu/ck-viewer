import { t } from '@shared/i18n'

/** Pure helpers for the people feature (no DOM, no RPC): formatting, pickers, selection, review and key bindings. */

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : t('people.pct', { value: v }))

export type PickResult = { personId: number; name: string } | { name: string; personId?: undefined }

/** NamePicker options: matching people, plus "Create …" for the typed text unless a person has exactly that name. */
export function pickOptions(list: readonly { id: number; name: string }[], text: string): PickResult[] {
  const typed = text.trim()
  const exact = list.some((p) => p.name.toLowerCase() === typed.toLowerCase())
  return [...list.map((p) => ({ personId: p.id, name: p.name })), ...(typed && !exact ? [{ name: typed }] : [])]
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
 * Search-box suggestion for the last token: `person:"Ann` / `-person:Ann` complete a person filter (also the last
 * item of a comma list, `person:Ann,Bo` = Ann or Bob), plain text of 2+ characters suggests one. `null` = nothing to
 * look up.
 */
export function personToken(text: string): { query: string; insert: (name: string) => string } | null {
  // The search box replaces the last whitespace-separated part with `insert`.
  const token = text.split(/\s+/).pop() ?? ''
  const m = /^(-?)person:((?:(?:"[^"]*"|[^,"]*),)*)"?([^",]*)$/i.exec(token)
  const query = m ? m[3] : token
  if (!m && query.length < 2) return null
  const neg = token.startsWith('-') ? '-' : ''
  const prefix = m?.[2] ?? ''
  return { query, insert: (name) => `${neg}person:${prefix}"${name.replace(/"/g, '')}"` }
}

/**
 * Age at `at` (ms; local wall-clock time stored as UTC, like `taken`) for a birth date 'YYYY', 'YYYY-MM' or
 * 'YYYY-MM-DD': '7', or 'about 7' when the missing month/day could make it one less. null when unknown or before birth.
 */
export function ageText(birth: string | null | undefined, at: number | null | undefined): string | null {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(birth ?? '')
  if (!m || at === null || at === undefined) return null
  const d = new Date(at)
  const [month, day] = [d.getUTCMonth() + 1, d.getUTCDate()]
  let years = d.getUTCFullYear() - Number(m[1])
  let approx = false
  if (!m[2]) approx = true
  else if (month < Number(m[2])) years--
  else if (month === Number(m[2])) {
    if (!m[3]) approx = true
    else if (day < Number(m[3])) years--
  }
  if (years < 0 || (approx && years === 0)) return null
  return approx ? t('people.ageAbout', { years }) : String(years)
}

/** Now as local wall-clock time stored as UTC (the `taken` convention), for current ages. */
export const localNow = () => Date.now() - new Date().getTimezoneOffset() * 60_000

const photos = (count: number) => t('people.drop.photos', { count })

/** Toast for photos dropped onto a person. */
export function dropSummary(name: string, r: { assigned: number; already: number; ambiguous: number[] }): string {
  const parts: string[] = []
  if (r.assigned) parts.push(t('people.drop.assigned', { photos: photos(r.assigned), name }))
  if (r.already) parts.push(t('people.drop.already', { photos: photos(r.already), name }))
  if (r.ambiguous.length) parts.push(t(parts.length ? 'people.drop.pick' : 'people.drop.pickFirst', { photos: photos(r.ambiguous.length), name }))
  return parts.join(' · ')
}
