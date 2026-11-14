/**
 * Pure navigation models (no DOM/React): sidebar tree keyboard handling, type-ahead, viewer/Quick Look
 * "step through the selection", and Go-to bar date parsing. Unit-tested in tests/nav-*.test.ts.
 */

/** A visible treeitem in DOM order. */
export interface TreeItem {
  level: number
  /** null = leaf (no expander). */
  expanded: boolean | null
  label: string
}

export type TreeAction =
  | { type: 'focus'; index: number }
  | { type: 'expand'; index: number }
  | { type: 'collapse'; index: number }
  | { type: 'activate'; index: number }
  | { type: 'none' }

/** WAI-ARIA tree keyboard model: ↑/↓ move, → expands / enters, ← collapses / goes to parent, Home/End, Enter/Space. */
export function treeKey(items: TreeItem[], index: number, key: string): TreeAction {
  const n = items.length
  if (!n) return { type: 'none' }
  const cur = Math.max(0, Math.min(n - 1, index))
  const it = items[cur]
  switch (key) {
    case 'ArrowDown':
      return index < 0 ? { type: 'focus', index: 0 } : cur + 1 < n ? { type: 'focus', index: cur + 1 } : { type: 'none' }
    case 'ArrowUp':
      return index < 0 ? { type: 'focus', index: n - 1 } : cur > 0 ? { type: 'focus', index: cur - 1 } : { type: 'none' }
    case 'Home':
      return { type: 'focus', index: 0 }
    case 'End':
      return { type: 'focus', index: n - 1 }
    case 'ArrowRight':
      if (it.expanded === false) return { type: 'expand', index: cur }
      if (it.expanded === true && cur + 1 < n && items[cur + 1].level > it.level) return { type: 'focus', index: cur + 1 }
      return { type: 'none' }
    case 'ArrowLeft': {
      if (it.expanded === true) return { type: 'collapse', index: cur }
      for (let i = cur - 1; i >= 0; i--) if (items[i].level < it.level) return { type: 'focus', index: i }
      return { type: 'none' }
    }
    case 'Enter':
    case ' ':
      return { type: 'activate', index: cur }
  }
  return { type: 'none' }
}

/**
 * Type-ahead: next item (cyclic) whose label starts with `buffer` (folded). A single repeated letter cycles
 * through matches; a longer buffer refines from the current item.
 */
export function typeahead(labels: string[], from: number, buffer: string): number {
  const n = labels.length
  if (!n || !buffer) return -1
  const b = buffer
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
  const repeated = b.length > 1 && [...b].every((c) => c === b[0])
  const needle = repeated ? b[0] : b
  // Fresh single letter (or repeat) starts after the current item; a refining buffer may stay on it.
  const offset = needle.length === 1 ? 1 : 0
  for (let k = 0; k < n; k++) {
    const i = (Math.max(0, from) + offset + k) % n
    if (
      labels[i]
        .normalize('NFD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .startsWith(needle)
    )
      return i
  }
  return -1
}

/**
 * Step within sorted query positions of the selection. From a position inside the list, move by `delta`
 * (clamped); from outside, move to the nearest selected position in the direction of travel.
 */
export function stepIndex(positions: ArrayLike<number>, current: number, delta: number): number {
  const n = positions.length
  if (!n) return current
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (positions[mid] < current) lo = mid + 1
    else hi = mid
  }
  // lo = first position ≥ current
  const inside = lo < n && positions[lo] === current
  let k: number
  if (inside) k = lo + delta
  else if (delta > 0) k = lo + delta - 1
  else k = lo + delta
  return positions[Math.max(0, Math.min(n - 1, k))]
}

/** 1-based ordinal of `current` among selected positions (0 when not selected). */
export function stepOrdinal(positions: ArrayLike<number>, current: number): number {
  let lo = 0
  let hi = positions.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (positions[mid] < current) lo = mid + 1
    else hi = mid
  }
  return lo < positions.length && positions[lo] === current ? lo + 1 : 0
}

/** Step through the selection only when 2+ photos are selected and the user hasn't chosen "step through all". */
export const stepsSelection = (selected: number, stepAll: boolean): boolean => selected >= 2 && !stepAll

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** "2024", "2024-05", "2024/5", "may 2024", "2024 may" → year (+ month). */
export function parseYearQuery(text: string): { year: number; month?: number } | null {
  const t = text.trim().toLowerCase()
  let m = /^(\d{4})(?:[-/.](\d{1,2}))?$/.exec(t)
  if (m) {
    const year = Number(m[1])
    const month = m[2] ? Number(m[2]) : undefined
    if (year < 1826 || year > 2200 || (month !== undefined && (month < 1 || month > 12))) return null
    return month ? { year, month } : { year }
  }
  m = /^([a-z]{3,9})\.?\s+(\d{4})$/.exec(t) ?? null
  const swapped = m ? null : /^(\d{4})\s+([a-z]{3,9})$/.exec(t)
  const name = m?.[1] ?? swapped?.[2]
  const y = m?.[2] ?? swapped?.[1]
  if (!name || !y) return null
  const month = MONTHS.indexOf(name.slice(0, 3)) + 1
  const year = Number(y)
  return month > 0 && year >= 1826 && year <= 2200 ? { year, month } : null
}
