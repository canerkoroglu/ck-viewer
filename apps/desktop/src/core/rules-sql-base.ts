import { RpcError } from '@shared/rpc'
import type { RuleLeaf } from '@shared/query'

/** Pure building blocks of the rule compiler (rules-sql.ts): value coercion and per-type comparison SQL. */

export interface Compiled {
  sql: string
  params: unknown[]
}

const NUM_CMP: Record<string, string> = { '=': '=', '!=': '<>', '>': '>', '>=': '>=', '<': '<', '<=': '<=' }

export function bad(l: RuleLeaf): never {
  throw new RpcError('VALIDATION', `Unsupported rule ${l.field} ${l.cmp}`)
}

export const asNum = (l: RuleLeaf): number => {
  const n = typeof l.value === 'number' ? l.value : Number(l.value)
  if (!Number.isFinite(n)) bad(l)
  return n
}
export const asStr = (l: RuleLeaf): string => {
  if (typeof l.value !== 'string' && typeof l.value !== 'number') bad(l)
  return String(l.value)
}
export const asBool = (l: RuleLeaf): boolean => l.value === true || l.value === 1 || l.value === 'true' || l.value === 'yes'
export const asList = (l: RuleLeaf): (string | number)[] => (Array.isArray(l.value) ? l.value : [l.value as string | number])
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export function numeric(expr: string, l: RuleLeaf): Compiled {
  if (l.cmp === 'between') {
    const [a, b] = asList(l).map(Number)
    return { sql: `(${expr} BETWEEN ? AND ?)`, params: [a, b] }
  }
  if (l.cmp === 'is_null') return { sql: `${expr} IS NULL`, params: [] }
  if (l.cmp === 'not_null') return { sql: `${expr} IS NOT NULL`, params: [] }
  const op = NUM_CMP[l.cmp]
  if (!op) bad(l)
  return { sql: `${expr} ${op} ?`, params: [asNum(l)] }
}

export function textCmp(expr: string, l: RuleLeaf): Compiled {
  const v = asStr(l)
  switch (l.cmp) {
    case '=':
      return { sql: `${expr} = ? COLLATE NOCASE`, params: [v] }
    case '!=':
      return { sql: `coalesce(${expr}, '') <> ? COLLATE NOCASE`, params: [v] }
    case 'contains':
      return { sql: `${expr} LIKE ? ESCAPE '\\'`, params: [`%${likeEscape(v)}%`] }
    case 'starts':
      return { sql: `${expr} LIKE ? ESCAPE '\\'`, params: [`${likeEscape(v)}%`] }
    case 'is_null':
      return { sql: `${expr} IS NULL`, params: [] }
    case 'not_null':
      return { sql: `${expr} IS NOT NULL`, params: [] }
    default:
      return bad(l)
  }
}

/** Date bounds in "local as UTC" milliseconds (taken_local convention). */
function dateRange(l: RuleLeaf): [number, number] | null {
  const v = String(l.value)
  if (l.cmp === 'year') {
    const y = Number(v)
    return [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)]
  }
  if (l.cmp === 'month') {
    const m = /^(\d{4})-(\d{1,2})$/.exec(v)
    if (!m) return null
    return [Date.UTC(+m[1], +m[2] - 1, 1), Date.UTC(+m[1], +m[2], 1)]
  }
  if (l.cmp === 'day') {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v)
    if (!m) return null
    const s = Date.UTC(+m[1], +m[2] - 1, +m[3])
    return [s, s + 86400000]
  }
  return null
}

export function dateField(expr: string, l: RuleLeaf, localTime: boolean): Compiled {
  const r = dateRange(l)
  if (r) return { sql: `(${expr} >= ? AND ${expr} < ?)`, params: r }
  if (l.cmp === 'within_days') {
    const now = localTime ? Date.now() - new Date().getTimezoneOffset() * 60000 : Date.now()
    return { sql: `${expr} >= ?`, params: [now - asNum(l) * 86400000] }
  }
  return numeric(expr, l)
}

let countryNames: [string, string][] | null = null
/** ISO 3166 alpha-2 codes whose English (ICU) name matches `text`. */
export function countryCodes(text: string, mode: 'equals' | 'contains' | 'starts'): string[] {
  if (!countryNames) {
    const dn = new Intl.DisplayNames(['en'], { type: 'region' })
    countryNames = []
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const cc = String.fromCharCode(a, b)
        try {
          const name = dn.of(cc)
          if (name && name !== cc) countryNames.push([cc, name.toLowerCase()])
        } catch {
          // Expected: ICU may throw RangeError for letter pairs that are not region codes; skip them.
        }
      }
  }
  const t = text.toLowerCase().trim()
  return countryNames.filter(([, n]) => (mode === 'equals' ? n === t : mode === 'starts' ? n.startsWith(t) : n.includes(t))).map(([cc]) => cc)
}

/** FTS5 query from free text: each token quoted, prefix-matched, AND-ed. */
export function ftsQuery(text: string): string | null {
  const tokens = text
    .normalize('NFC')
    .split(/[\s,;]+/)
    .map((t) => t.replace(/["*^():]/g, '').trim())
    .filter(Boolean)
  if (!tokens.length) return null
  return tokens.map((t) => `"${t}"*`).join(' AND ')
}
